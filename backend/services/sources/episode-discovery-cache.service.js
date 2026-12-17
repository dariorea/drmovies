import { normalizeEpisodeIdentity } from "./episode-source-store.service.js";

const DEFAULT_DISCOVERY_CACHE_TTL_MS = 5 * 60 * 1000;

export function getEpisodeDiscoveryKey(identity) {
    const normalized = normalizeEpisodeIdentity(identity);
    return `${normalized.tmdbId}:${normalized.season}:${normalized.episode}`;
}

export function createEpisodeDiscoveryCache({
    ttlMs = DEFAULT_DISCOVERY_CACHE_TTL_MS,
    now = Date.now,
} = {}) {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
        throw new TypeError("ttlMs debe ser un número positivo");
    }

    const cache = new Map();

    function cleanExpiredCache() {
        const currentTime = now();
        for (const [key, entry] of cache.entries()) {
            if (entry.expiresAt <= currentTime) {
                cache.delete(key);
            }
        }
    }

    function get(identity) {
        cleanExpiredCache();
        const key = getEpisodeDiscoveryKey(identity);
        return cache.get(key) ?? null;
    }

    function set(identity, data) {
        if (!data || typeof data !== "object" || Array.isArray(data)) {
            throw new TypeError("Los datos de caché deben ser un objeto");
        }

        cleanExpiredCache();
        const key = getEpisodeDiscoveryKey(identity);
        const normalized = normalizeEpisodeIdentity(identity);

        cache.set(key, {
            ...data,
            ...normalized,
            contentType: "episode",
            expiresAt: now() + ttlMs,
        });

        return cache.get(key);
    }

    function remove(identity) {
        return cache.delete(getEpisodeDiscoveryKey(identity));
    }

    function clear() {
        cache.clear();
    }

    return {
        get,
        set,
        delete: remove,
        clear,
        cleanExpiredCache,
        get size() {
            cleanExpiredCache();
            return cache.size;
        },
    };
}

const defaultCache = createEpisodeDiscoveryCache();

export const getEpisodeDiscoveryCache = defaultCache.get;
export const setEpisodeDiscoveryCache = defaultCache.set;
export const deleteEpisodeDiscoveryCache = defaultCache.delete;
