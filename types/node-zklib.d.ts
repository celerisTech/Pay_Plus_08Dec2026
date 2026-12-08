declare module 'node-zklib' {
  export default class ZKLib {
    constructor(ip: string, port: number, timeout?: number, inport?: number);
    connectionType: 'tcp' | 'udp' | null;
    createSocket(): Promise<void>;
    executeCmd(command: number, data?: string | Buffer): Promise<Buffer>;
    getInfo(): Promise<any>;
    getUsers(): Promise<{ data: any[] }>;
    getAttendances(): Promise<{ data: any[] }>;
    disconnect(): Promise<void>;
    clearAttendanceLog(): Promise<void>;
  }
}

declare module 'node-zklib/utils' {
  export function createTCPHeader(command: number, sessionId: number, replyId: number, data: string | Buffer): Buffer;
  export function removeTcpHeader(buf: Buffer): Buffer;
}

