import { authenticatedFetch } from "@/app/utils/authHelper";
import { parseJsonStrict } from "./safeJson";

interface CacheEntry {
    data: any;
    timestamp: number;
}

export type ApiCacheEvent =
    | { type: 'update'; url: string; data: any }
    | { type: 'invalidate'; pattern?: string };

type ApiCacheListener = (event: ApiCacheEvent) => void;

const cache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<any>>();
const subscribers = new Set<{ pattern?: string; listener: ApiCacheListener }>();
let cacheEpoch = 0;

function matchesPattern(target: string | undefined, pattern: string | undefined): boolean {
    if (!pattern || !target) return true;
    return target.includes(pattern) || pattern.includes(target);
}

function notifySubscribers(event: ApiCacheEvent) {
    if (subscribers.size === 0) return;
    queueMicrotask(() => {
        for (const sub of subscribers) {
            if (event.type === 'update') {
                if (!sub.pattern || event.url.includes(sub.pattern)) {
                    try { sub.listener(event); } catch {}
                }
            } else if (matchesPattern(event.pattern, sub.pattern)) {
                try { sub.listener(event); } catch {}
            }
        }
    });
}

function writeCacheEntry(url: string, data: any) {
    const entry = { data, timestamp: Date.now() };
    cache.set(url, entry);
    if (typeof window !== 'undefined' && window.sessionStorage) {
        try {
            sessionStorage.setItem(`api_cache_${url}`, JSON.stringify(entry));
        } catch (e) {}
    }
    notifySubscribers({ type: 'update', url, data });
}

export const subscribeApiCache = (urlPattern: string | undefined, listener: ApiCacheListener): (() => void) => {
    const entry = { pattern: urlPattern, listener };
    subscribers.add(entry);
    return () => {
        subscribers.delete(entry);
    };
};

// Standard cache duration: 30 seconds for list data, 120s for static dropdown metadata
function getCacheDuration(url: string): number {
    if (
        url.includes('/api/company') ||
        url.includes('/api/department') ||
        url.includes('/api/designation') ||
        url.includes('/api/department-subcategory') ||
        url.includes('/api/employment-status') ||
        url.includes('/api/bank-type')
    ) {
        return 120 * 1000; // 120 seconds for dropdown options
    }
    return 30 * 1000; // 30 seconds for employee lists
}

/**
 * Synchronously retrieve cached data if available (from in-memory or sessionStorage).
 * Used for instant, 0ms initial render without wait state.
 */
export const getCachedData = (url: string): any => {
    if (!url) return null;
    const mem = cache.get(url);
    if (mem && mem.data) return mem.data;

    if (typeof window !== 'undefined' && window.sessionStorage) {
        try {
            const raw = sessionStorage.getItem(`api_cache_${url}`);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.data) {
                    cache.set(url, parsed);
                    return parsed.data;
                }
            }
        } catch (e) {}
    }
    return null;
};

/**
 * Fetch with intelligent caching & Stale-While-Revalidate (SWR):
 * If cached data exists, it returns immediately to eliminate loading lag,
 * while refreshing in the background if the cache has expired.
 */
export const fetchWithCache = async (url: string, forceRefresh = false): Promise<any> => {
    const ttl = getCacheDuration(url);
    const cached = cache.get(url) || (typeof window !== 'undefined' ? (() => {
        try {
            const raw = sessionStorage.getItem(`api_cache_${url}`);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.data) {
                    cache.set(url, parsed);
                    return parsed;
                }
            }
        } catch (e) {}
        return null;
    })() : null);

    // If we have cached data and not forcing refresh:
    if (!forceRefresh && cached && cached.data) {
        const isFresh = (Date.now() - cached.timestamp < ttl);
        if (isFresh) {
            return cached.data;
        }

        // Stale-While-Revalidate: Return cached immediately, trigger background refresh
        if (!inFlightRequests.has(url)) {
            const startEpoch = cacheEpoch;
            const bgPromise = (async () => {
                try {
                    const response = await authenticatedFetch(url, { cache: 'no-store' });
                    const data = await parseJsonStrict(response, url);
                    if (data && (data.success || Array.isArray(data)) && startEpoch === cacheEpoch) {
                        writeCacheEntry(url, data);
                    }
                    return data;
                } catch (err) {
                    console.warn(`[apiCache] Background revalidation failed for ${url}:`, err);
                    return cached.data;
                } finally {
                    inFlightRequests.delete(url);
                }
            })();
            inFlightRequests.set(url, bgPromise);
        }
        return cached.data;
    }

    // Deduplicate simultaneous in-flight requests to the exact same URL
    if (inFlightRequests.has(url)) {
        return inFlightRequests.get(url);
    }

    const startEpoch = cacheEpoch;
    const requestPromise = (async () => {
        try {
            const response = await authenticatedFetch(url, { cache: 'no-store' });
            const data = await parseJsonStrict(response, url);

            if (data && (data.success || Array.isArray(data)) && startEpoch === cacheEpoch) {
                writeCacheEntry(url, data);
            }

            return data;
        } catch (error) {
            console.error(`Error fetching ${url}:`, error);
            // Fallback to cached data gracefully if network fails
            if (cached && cached.data) return cached.data;
            throw error;
        } finally {
            inFlightRequests.delete(url);
        }
    })();

    inFlightRequests.set(url, requestPromise);
    return requestPromise;
};

/**
 * Best-effort background prefetch (e.g. on row hover).
 * Never throws or logs console errors if the endpoint fails or returns non-JSON.
 */
export const prefetchWithCache = (url: string): void => {
    if (!url || inFlightRequests.has(url)) return;

    const ttl = getCacheDuration(url);
    const cached = getCachedData(url);
    const mem = cache.get(url);
    if (cached && mem && (Date.now() - mem.timestamp < ttl)) {
        return;
    }

    const startEpoch = cacheEpoch;
    const prefetchPromise = (async () => {
        try {
            const response = await authenticatedFetch(url, { cache: 'no-store' });
            if (!response.ok) return null;
            const text = await response.text();
            const trimmed = text.trim();
            if (!trimmed || trimmed.startsWith('<')) return null;
            const data = JSON.parse(trimmed);
            if (data && (data.success || Array.isArray(data)) && startEpoch === cacheEpoch) {
                writeCacheEntry(url, data);
            }
            return data;
        } catch {
            return null;
        } finally {
            inFlightRequests.delete(url);
        }
    })();

    inFlightRequests.set(url, prefetchPromise);
};

const CACHE_CHANNEL_NAME = 'payplus_api_cache_sync';
const CACHE_STORAGE_SIGNAL_KEY = 'payplus_api_cache_invalidation';

function purgeLocalCache(urlPattern?: string) {
    cacheEpoch += 1;
    if (urlPattern) {
        for (const key of cache.keys()) {
            if (key.includes(urlPattern)) {
                cache.delete(key);
            }
        }
        for (const key of inFlightRequests.keys()) {
            if (key.includes(urlPattern)) {
                inFlightRequests.delete(key);
            }
        }
        if (typeof window !== 'undefined' && window.sessionStorage) {
            try {
                for (let i = sessionStorage.length - 1; i >= 0; i--) {
                    const k = sessionStorage.key(i);
                    if (k && k.startsWith('api_cache_') && k.includes(urlPattern)) {
                        sessionStorage.removeItem(k);
                    }
                }
            } catch {}
        }
    } else {
        cache.clear();
        inFlightRequests.clear();
        if (typeof window !== 'undefined' && window.sessionStorage) {
            try {
                for (let i = sessionStorage.length - 1; i >= 0; i--) {
                    const k = sessionStorage.key(i);
                    if (k && k.startsWith('api_cache_')) {
                        sessionStorage.removeItem(k);
                    }
                }
            } catch {}
        }
    }
    notifySubscribers({ type: 'invalidate', pattern: urlPattern });
}

let cacheSyncChannel: BroadcastChannel | null = null;
if (typeof window !== 'undefined') {
    if (typeof BroadcastChannel !== 'undefined') {
        try {
            cacheSyncChannel = new BroadcastChannel(CACHE_CHANNEL_NAME);
            cacheSyncChannel.onmessage = (event: MessageEvent) => {
                const pattern = event.data?.pattern;
                purgeLocalCache(typeof pattern === 'string' && pattern.length > 0 ? pattern : undefined);
            };
        } catch {
            cacheSyncChannel = null;
        }
    }
    window.addEventListener('storage', (event: StorageEvent) => {
        if (event.key !== CACHE_STORAGE_SIGNAL_KEY || !event.newValue) return;
        try {
            const parsed = JSON.parse(event.newValue);
            const pattern = parsed?.pattern;
            purgeLocalCache(typeof pattern === 'string' && pattern.length > 0 ? pattern : undefined);
        } catch {}
    });
}

export const clearApiCache = (urlPattern?: string) => {
    purgeLocalCache(urlPattern);
    if (typeof window !== 'undefined') {
        const payload = { pattern: urlPattern ?? null, ts: Date.now(), nonce: Math.random() };
        try {
            cacheSyncChannel?.postMessage(payload);
        } catch {}
        try {
            window.localStorage?.setItem(CACHE_STORAGE_SIGNAL_KEY, JSON.stringify(payload));
        } catch {}
    }
};
