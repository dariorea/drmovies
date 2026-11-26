
const discoveryCache = new Map();

const DISCOVERY_CACHE_TTL = 5 * 60 * 1000;

function cleanExpiredCache() {
    const now = Date.now();

    for (const [key, entry] of discoveryCache.entries()) {
        if (entry.expiresAt <= now) {
            discoveryCache.delete(key);
        }
    }
}

export function getDiscoveryCache(tmdbId) {
    cleanExpiredCache();

    const entry = discoveryCache.get(String(tmdbId));

    return entry ?? null;
}

export function setDiscoveryCache(tmdbId, data) {
    cleanExpiredCache();

    discoveryCache.set(String(tmdbId), {
        ...data,
        expiresAt: Date.now() + DISCOVERY_CACHE_TTL,
    });
}

export function deleteDiscoveryCache(tmdbId) {
    discoveryCache.delete(String(tmdbId));
}
