// ZKTeco/eSSL device "Comm Key" authentication (protocol command CMD_AUTH = 1102),
// plus a TCP reply reader that actually buffers fragmented packets.
//
// node-zklib only sends CMD_CONNECT (which most devices ACK regardless of comm
// key) and never sends CMD_AUTH, so devices with comm-key protection enabled
// silently reject every data command (getInfo/getUsers/getAttendances) after
// connect — socket shows "Connected" but no data ever comes back.
//
// Separately, node-zklib's zklibTcp.writeMessage() (used for CMD_CONNECT and
// CMD_AUTH) resolves on the very FIRST 'data' event from the socket, with no
// buffering. On low-latency loopback/LAN testing a reply usually arrives in
// one TCP segment so this goes unnoticed, but over a real network path a
// reply commonly splits into 2+ segments — reading only the first fragment
// produces a garbage command code and a garbage session id, and every later
// command (auth, getInfo, getUsers, getAttendances) then uses that wrong
// session id, which the device silently rejects or ignores. sendZKCommand()
// below buffers until the full length-prefixed packet has arrived before
// treating it as the reply.

const CMD_CONNECT = 1000;
const CMD_AUTH = 1102;
const CMD_ACK_OK = 2000;
const CMD_ACK_ERROR = 6001;
const CMD_ACK_UNAUTH = 2005;

const TCP_MAGIC = Buffer.from([0x50, 0x50, 0x82, 0x7d]);

// ZKTeco "MakeKey" ticket algorithm (from commpro.c), same one eSSL/ZKTeco's own
// SDKs use to scramble the comm key + session id before sending it to the device.
function makeCommKeyTicket(commKey: number, sessionId: number, ticks = 50): Buffer {
  const key = commKey >>> 0;
  let k = 0;
  for (let i = 0; i < 32; i++) {
    k = key & (1 << i) ? (((k << 1) | 1) >>> 0) : (k << 1) >>> 0;
  }
  k = (k + (sessionId >>> 0)) >>> 0;

  const step1 = Buffer.alloc(4);
  step1.writeUInt32LE(k, 0);

  const step2 = Buffer.from([
    step1[0] ^ 0x5a, // 'Z'
    step1[1] ^ 0x4b, // 'K'
    step1[2] ^ 0x53, // 'S'
    step1[3] ^ 0x4f, // 'O'
  ]);

  const step3 = Buffer.alloc(4);
  step3.writeUInt16LE(step2.readUInt16LE(2), 0);
  step3.writeUInt16LE(step2.readUInt16LE(0), 2);

  const tick = ticks & 0xff;
  return Buffer.from([step3[0] ^ tick, step3[1] ^ tick, tick, step3[3] ^ tick]);
}

function readReplyCode(reply: Buffer | null | undefined): number | null {
  return reply && reply.length >= 2 ? reply.readUInt16LE(0) : null;
}

// node-zklib rejects with its own ZKError class, which does NOT extend Error
// and has no .message — the real message lives at err.err.message. Anything
// stringified with `String(e)`/`e.message` directly comes out as "[object Object]".
export function describeZKError(e: any): string {
  if (!e) return 'unknown error';
  if (e?.err?.message) return e.err.message;
  if (typeof e?.message === 'string') return e.message;
  if (typeof e?.toast === 'function') {
    try {
      return e.toast();
    } catch {
      /* fall through */
    }
  }
  return String(e);
}

// Raw hex of the first bytes of a reply — for comparing this device's actual
// packet framing against the classic ZKTeco layout node-zklib assumes.
function hexDump(buf: Buffer | null | undefined, max = 64): string | null {
  if (!buf) return null;
  return buf.subarray(0, max).toString('hex');
}

function createAbortError(message = 'Biometric operation was cancelled.'): Error {
  const err = new Error(message);
  err.name = 'SyncCancelledError';
  return err;
}

export function isZKAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      ((err as { name?: string }).name === 'SyncCancelledError' ||
        (err as { name?: string }).name === 'AbortError')
  );
}

/**
 * Safely tears down any active TCP/UDP socket on a node-zklib instance.
 */
export function destroyZKSocket(zkInstance: any): void {
  try {
    const tcpSock = zkInstance?.zklibTcp?.socket;
    if (tcpSock && !tcpSock.destroyed) {
      tcpSock.destroy();
    }
  } catch {
    /* ignore */
  }
  try {
    if (zkInstance?.zklibTcp) {
      zkInstance.zklibTcp.socket = null;
    }
  } catch {
    /* ignore */
  }
  try {
    const udpSock = zkInstance?.zklibUdp?.socket;
    if (udpSock) {
      udpSock.close();
    }
  } catch {
    /* ignore */
  }
  try {
    if (zkInstance?.zklibUdp) {
      zkInstance.zklibUdp.socket = null;
    }
  } catch {
    /* ignore */
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal, onAbortCleanup?: () => void): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    onAbortCleanup?.();
    return Promise.reject(createAbortError());
  }
  promise.catch(() => {});
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      onAbortCleanup?.();
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

// Buffers incoming TCP chunks until a complete length-prefixed ZK packet has
// arrived (the outer wrapper's declared length is honored), instead of
// resolving on whatever happened to be in the first 'data' event.
function readFramedReply(socket: any, timeoutMs: number, signal?: AbortSignal): Promise<Buffer> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('close', onClose);
      socket.removeListener('error', onError);
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error(`TIMEOUT_ON_RECEIVING_REPLY (got ${buf.length} byte(s): ${buf.toString('hex')})`));
    }, timeoutMs);

    const onClose = () => {
      fail(new Error('Socket closed while awaiting ZK command reply'));
    };

    const onError = (err: Error) => {
      fail(err);
    };

    const onAbort = () => {
      try {
        if (socket && !socket.destroyed) socket.destroy();
      } catch {
        /* ignore */
      }
      fail(createAbortError());
    };

    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 8) return; // wait for the full outer wrapper

      const hasMagic = buf.compare(TCP_MAGIC, 0, 4, 0, 4) === 0;
      if (!hasMagic) {
        // Not the length-prefixed framing we expect — treat what's here as complete.
        settled = true;
        cleanup();
        resolve(buf);
        return;
      }

      const declaredLen = buf.readUInt16LE(4);
      const total = 8 + declaredLen;
      if (buf.length >= total) {
        settled = true;
        cleanup();
        resolve(buf.subarray(0, total));
      }
      // else: still waiting on a later 'data' event for the rest
    };

    socket.on('data', onData);
    socket.once('close', onClose);
    socket.once('error', onError);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export interface ZKConnectOptions {
  connectTimeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Connects zkInstance.zklibTcp.createSocket() with a bounded TCP SYN timeout
 * (avoiding Windows' ~21s OS SYN timeout) and AbortSignal socket destruction.
 */
export async function connectTCPSocketWithTimeout(
  zkInstance: any,
  connectTimeoutMs = 10000,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    destroyZKSocket(zkInstance);
    throw createAbortError();
  }

  const tcp = zkInstance?.zklibTcp;
  if (!tcp || typeof tcp.createSocket !== 'function') {
    throw new Error('ZKLib TCP transport is unavailable.');
  }

  const createPromise: Promise<any> = tcp.createSocket();
  createPromise.catch(() => {});
  const sock = tcp.socket;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (sock) {
        sock.removeListener('timeout', onSocketTimeout);
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        if (sock && !sock.destroyed) {
          sock.destroy(err);
        }
      } catch {
        /* ignore */
      }
      reject(err);
    };

    const onSocketTimeout = () => {
      const err: any = new Error(`TCP connection timed out after ${connectTimeoutMs}ms`);
      err.code = 'ETIMEDOUT';
      fail(err);
    };

    const onAbort = () => {
      destroyZKSocket(zkInstance);
      fail(createAbortError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (sock && connectTimeoutMs > 0) {
      sock.setTimeout(connectTimeoutMs);
      sock.once('timeout', onSocketTimeout);
      timer = setTimeout(onSocketTimeout, connectTimeoutMs);
    }

    createPromise.then(
      () => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          if (sock && !sock.destroyed) {
            sock.setTimeout(tcp.timeout || 0);
          }
        } catch {
          /* ignore */
        }
        resolve();
      },
      (err: any) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }
    );
  });
}

/**
 * Wraps zkInstance.createSocket() with a bounded TCP SYN timeout during the
 * handshake (while preserving node-zklib's ECONNREFUSED -> UDP fallback) and
 * AbortSignal socket destruction.
 */
export async function createZKLibSocketWithTimeout(
  zkInstance: any,
  options?: ZKConnectOptions
): Promise<void> {
  const connectTimeoutMs = options?.connectTimeoutMs ?? 10000;
  const signal = options?.signal;
  if (signal?.aborted) {
    destroyZKSocket(zkInstance);
    throw createAbortError();
  }

  const createPromise: Promise<void> = zkInstance.createSocket();
  createPromise.catch(() => {});
  const tcpSock = zkInstance?.zklibTcp?.socket;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let tcpConnectPhaseDone = false;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;

    const clearConnectGuard = () => {
      tcpConnectPhaseDone = true;
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (tcpSock) {
        tcpSock.removeListener('connect', onTcpConnect);
        tcpSock.removeListener('timeout', onTcpTimeout);
        tcpSock.removeListener('error', clearConnectGuard);
        tcpSock.removeListener('close', clearConnectGuard);
      }
    };

    const cleanupAll = () => {
      clearConnectGuard();
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onTcpConnect = () => {
      clearConnectGuard();
      try {
        if (tcpSock && !tcpSock.destroyed) {
          tcpSock.setTimeout(zkInstance?.zklibTcp?.timeout || 0);
        }
      } catch {
        /* ignore */
      }
    };

    const onTcpTimeout = () => {
      if (tcpConnectPhaseDone || settled) return;
      const err: any = new Error(`TCP connection timed out after ${connectTimeoutMs}ms`);
      err.code = 'ETIMEDOUT';
      try {
        if (tcpSock && !tcpSock.destroyed) {
          tcpSock.destroy(err);
        }
      } catch {
        /* ignore */
      }
      settled = true;
      cleanupAll();
      reject(err);
    };

    const onAbort = () => {
      destroyZKSocket(zkInstance);
      if (settled) return;
      settled = true;
      cleanupAll();
      reject(createAbortError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (tcpSock && connectTimeoutMs > 0) {
      tcpSock.setTimeout(connectTimeoutMs);
      tcpSock.once('connect', onTcpConnect);
      tcpSock.once('timeout', onTcpTimeout);
      tcpSock.once('error', clearConnectGuard);
      tcpSock.once('close', clearConnectGuard);
      connectTimer = setTimeout(onTcpTimeout, connectTimeoutMs);
    }

    createPromise.then(
      () => {
        if (settled) return;
        settled = true;
        cleanupAll();
        resolve();
      },
      (err: any) => {
        if (settled) return;
        settled = true;
        cleanupAll();
        reject(err);
      }
    );
  });
}

/**
 * Sends a command over the socket and waits for the reply.
 * Delegates to zkInstance.executeCmd for UDP, or uses length-prefixed TCP buffering for TCP.
 */
export async function sendZKCommand(
  zkInstance: any,
  command: number,
  data: string | Buffer = '',
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<Buffer> {
  const signal = options?.signal;
  if (signal?.aborted) {
    destroyZKSocket(zkInstance);
    throw createAbortError();
  }

  if (zkInstance.connectionType === 'udp') {
    return await raceWithAbort(zkInstance.executeCmd(command, data), signal, () => destroyZKSocket(zkInstance));
  }

  const tcp = zkInstance.zklibTcp;
  const { createTCPHeader, removeTcpHeader } = await import('node-zklib/utils');

  if (command === CMD_CONNECT) {
    tcp.sessionId = 0;
    tcp.replyId = 0;
  } else {
    tcp.replyId++;
  }

  const packet = createTCPHeader(command, tcp.sessionId, tcp.replyId, data);
  const replyPromise = readFramedReply(tcp.socket, options?.timeoutMs || tcp.timeout || 5000, signal);
  tcp.socket.write(packet);
  const raw = await replyPromise;
  const stripped = removeTcpHeader(raw);

  if (command === CMD_CONNECT && stripped.length >= 6) {
    tcp.sessionId = stripped.readUInt16LE(4);
  }

  return stripped;
}

export interface ZKAuthDiagnostics {
  connectCode: number | null;
  authRequired: boolean;
  authAttempted: boolean;
  authOk: boolean | null;
  sessionId: number | null;
  connectReplyHex: string | null;
}

/**
 * Opens the device socket and authenticates in one pass, replacing
 * zkInstance.createSocket(). Uses sendZKCommand() (see above) instead of
 * node-zklib's own executeCmd()/writeMessage() for CMD_CONNECT/CMD_AUTH so a
 * fragmented reply doesn't get misread into a garbage session id.
 * Always sends CMD_AUTH with ticket generated from commKey (falling back to key 0 if needed).
 */
export async function connectAndAuthenticateZKDevice(
  zkInstance: any,
  commKey: number,
  options?: ZKConnectOptions
): Promise<ZKAuthDiagnostics> {
  const connectTimeoutMs = options?.connectTimeoutMs ?? 10000;
  const signal = options?.signal;
  let connectReply: Buffer;

  if (signal?.aborted) {
    destroyZKSocket(zkInstance);
    throw createAbortError();
  }

  // 1. Connect over TCP (or UDP if TCP connection refused)
  try {
    await connectTCPSocketWithTimeout(zkInstance, connectTimeoutMs, signal);
    zkInstance.connectionType = 'tcp';
    connectReply = await sendZKCommand(zkInstance, CMD_CONNECT, '', { signal });
  } catch (err: any) {
    if (signal?.aborted || isZKAbortError(err)) {
      destroyZKSocket(zkInstance);
      throw err;
    }
    if (err?.code !== 'ECONNREFUSED') throw err;
    await raceWithAbort(zkInstance.zklibUdp.createSocket(), signal, () => destroyZKSocket(zkInstance));
    zkInstance.connectionType = 'udp';
    connectReply = await raceWithAbort(zkInstance.executeCmd(CMD_CONNECT, ''), signal, () => destroyZKSocket(zkInstance));
  }

  const connectCode = readReplyCode(connectReply);
  const connectReplyHex = hexDump(connectReply);

  const lowLevel = zkInstance.connectionType === 'udp' ? zkInstance.zklibUdp : zkInstance.zklibTcp;
  const sessionId = lowLevel?.sessionId ?? null;

  if (sessionId === null) {
    throw new Error(`Device connected but returned no session ID (connectCode=${connectCode}).`);
  }

  const validKey = (commKey !== undefined && commKey !== null && !isNaN(commKey)) ? Number(commKey) : 0;
  let authAttempted = false;
  let authOk: boolean | null = null;

  // 2. Always send CMD_AUTH to unlock the session (devices requiring auth return 6001 or 2005 until authenticated)
  try {
    authAttempted = true;
    const ticket = makeCommKeyTicket(validKey, sessionId);
    const authReply = zkInstance.connectionType === 'udp'
      ? await raceWithAbort<Buffer>(zkInstance.executeCmd(CMD_AUTH, ticket), signal, () => destroyZKSocket(zkInstance))
      : await sendZKCommand(zkInstance, CMD_AUTH, ticket, { signal });
    const authCode = readReplyCode(authReply);
    authOk = (authCode === CMD_ACK_OK);
  } catch (e: any) {
    if (signal?.aborted || isZKAbortError(e)) {
      destroyZKSocket(zkInstance);
      throw e;
    }
    authOk = false;
  }

  // 3. Fallback to key 0 if specified key failed and wasn't 0
  if (!authOk && validKey !== 0) {
    try {
      const ticket0 = makeCommKeyTicket(0, sessionId);
      const authReply0 = zkInstance.connectionType === 'udp'
        ? await raceWithAbort<Buffer>(zkInstance.executeCmd(CMD_AUTH, ticket0), signal, () => destroyZKSocket(zkInstance))
        : await sendZKCommand(zkInstance, CMD_AUTH, ticket0, { signal });
      const authCode0 = readReplyCode(authReply0);
      if (authCode0 === CMD_ACK_OK) {
        authOk = true;
      }
    } catch (e: any) {
      if (signal?.aborted || isZKAbortError(e)) {
        destroyZKSocket(zkInstance);
        throw e;
      }
    }
  }

  return {
    connectCode,
    authRequired: true,
    authAttempted,
    authOk,
    sessionId,
    connectReplyHex,
  };
}
