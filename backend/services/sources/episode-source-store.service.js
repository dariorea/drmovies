import { randomUUID } from "node:crypto";

const DEFAULT_SOURCE_TTL_MS = 10 * 60 * 1000;

function createError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

export function normalizeEpisodeIdentity({ tmdbId, season, episode } = {}) {
    const normalizedTmdbId = String(tmdbId ?? "").trim();

    if (!/^\d+$/.test(normalizedTmdbId)) {
        throw createError("INVALID_TMDB_ID", "El ID de TMDB no es válido");
    }

    const seasonInput = typeof season === "string" ? season.trim() : season;
    const episodeInput = typeof episode === "string" ? episode.trim() : episode;
    const normalizedSeason = Number(seasonInput);
    const normalizedEpisode = Number(episodeInput);

    if (
        seasonInput === "" ||
        !Number.isSafeInteger(normalizedSeason) ||
        normalizedSeason < 0
    ) {
        throw createError("INVALID_SEASON", "La temporada no es válida");
    }

    if (
        episodeInput === "" ||
        !Number.isSafeInteger(normalizedEpisode) ||
        normalizedEpisode < 1
    ) {
        throw createError("INVALID_EPISODE", "El episodio no es válido");
    }

    return {
        tmdbId: normalizedTmdbId,
        season: normalizedSeason,
        episode: normalizedEpisode,
    };
}

function normalizeIdentityValue(value) {
    return String(value ?? "").trim().toLowerCase();
}

function getHeadersSignature(headers = {}) {
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) {
        return "{}";
    }

    return JSON.stringify(
        Object.entries(headers).sort(([a], [b]) => a.localeCompare(b))
    );
}

function getProviderExpiresAt(source, now) {
    if (
        Number.isFinite(source.providerExpiresAt) &&
        source.providerExpiresAt > 0
    ) {
        return source.providerExpiresAt;
    }

    return Number.isInteger(source.providerTtl) && source.providerTtl > 0
        ? now + source.providerTtl * 1000
        : null;
}

function getExpiresAt(source, now, ttlMs) {
    const providerExpiresAt = getProviderExpiresAt(source, now);
    return providerExpiresAt
        ? Math.min(now + ttlMs, providerExpiresAt)
        : now + ttlMs;
}

function isSameEpisodeSource(stored, source) {
    return (
        stored.tmdbId === source.tmdbId &&
        stored.season === source.season &&
        stored.episode === source.episode &&
        stored.pluginId === source.pluginId &&
        stored.url === source.url &&
        normalizeIdentityValue(stored.server) === normalizeIdentityValue(source.server) &&
        normalizeIdentityValue(stored.quality) === normalizeIdentityValue(source.quality) &&
        normalizeIdentityValue(stored.language) === normalizeIdentityValue(source.language) &&
        normalizeIdentityValue(stored.format) === normalizeIdentityValue(source.format) &&
        normalizeIdentityValue(stored.deliveryType) === normalizeIdentityValue(source.deliveryType) &&
        normalizeIdentityValue(stored.resolverId) === normalizeIdentityValue(source.resolverId) &&
        getHeadersSignature(stored.headers) === getHeadersSignature(source.headers)
    );
}

export function createEpisodeSourceStore({
    ttlMs = DEFAULT_SOURCE_TTL_MS,
    now = Date.now,
    makeId = randomUUID,
} = {}) {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
        throw new TypeError("ttlMs debe ser un número positivo");
    }

    const sources = new Map();

    function cleanExpiredSources() {
        const currentTime = now();
        for (const [id, source] of sources.entries()) {
            if (source.expiresAt <= currentTime) {
                sources.delete(id);
            }
        }
    }

    function prepareSource(source) {
        if (!source || typeof source !== "object" || Array.isArray(source)) {
            throw new TypeError("La fuente del episodio debe ser un objeto");
        }

        const identity = normalizeEpisodeIdentity(source);
        const pluginId = String(source.pluginId ?? "").trim();
        const url = String(source.url ?? "").trim();

        if (!pluginId) {
            throw createError("INVALID_PLUGIN_ID", "La fuente no tiene pluginId");
        }

        if (!url) {
            throw createError("INVALID_SOURCE_URL", "La fuente no tiene URL");
        }

        return {
            ...source,
            ...identity,
            pluginId,
            url,
            contentType: "episode",
        };
    }

    function storeWithExpiry(source, currentTime) {
        const providerExpiresAt = getProviderExpiresAt(source, currentTime);
        return {
            ...source,
            providerExpiresAt,
            expiresAt: getExpiresAt(source, currentTime, ttlMs),
        };
    }

    function getOrCreateEpisodeSource(source) {
        cleanExpiredSources();

        const normalized = prepareSource(source);
        const currentTime = now();

        for (const [id, stored] of sources.entries()) {
            if (!isSameEpisodeSource(stored, normalized)) continue;

            const updated = {
                ...stored,
                ...normalized,
                status: normalized.requiresProxy === true
                    ? "proxy_required"
                    : stored.requiresProxy === true
                        ? normalized.status ?? "unverified"
                        : stored.status ?? normalized.status,
            };

            const refreshed = storeWithExpiry(updated, currentTime);
            sources.set(id, refreshed);

            return { id, source: refreshed, reused: true };
        }

        const id = makeId();
        const stored = storeWithExpiry(normalized, currentTime);
        sources.set(id, stored);

        return { id, source: stored, reused: false };
    }

    function getStoredEpisodeSource(id) {
        cleanExpiredSources();
        return sources.get(String(id)) ?? null;
    }

    function updateStoredEpisodeSource(id, updates) {
        cleanExpiredSources();

        const current = sources.get(String(id));
        if (!current) return null;

        const updated = {
            ...current,
            ...updates,
            tmdbId: current.tmdbId,
            season: current.season,
            episode: current.episode,
            contentType: "episode",
        };

        const currentTime = now();
        const providerExpiresAt = getProviderExpiresAt(updated, currentTime);
        updated.providerExpiresAt = providerExpiresAt;

        if (providerExpiresAt) {
            updated.expiresAt = Math.min(updated.expiresAt, providerExpiresAt);
        }

        sources.set(String(id), updated);
        return updated;
    }

    function extendStoredEpisodeSourceTTL(id, requestedTtlMs) {
        if (!Number.isFinite(requestedTtlMs) || requestedTtlMs <= 0) {
            throw new TypeError("requestedTtlMs debe ser un número positivo");
        }

        cleanExpiredSources();
        const current = sources.get(String(id));
        if (!current) return null;

        const currentTime = now();
        const requestedExpiry = currentTime + requestedTtlMs;
        const expiresAt = current.providerExpiresAt
            ? Math.min(requestedExpiry, current.providerExpiresAt)
            : requestedExpiry;

        const updated = { ...current, expiresAt };
        sources.set(String(id), updated);
        return updated;
    }

    return {
        getOrCreateEpisodeSource,
        getStoredEpisodeSource,
        updateStoredEpisodeSource,
        extendStoredEpisodeSourceTTL,
        cleanExpiredSources,
        get size() {
            cleanExpiredSources();
            return sources.size;
        },
    };
}

const defaultStore = createEpisodeSourceStore();

export const getOrCreateEpisodeSource = defaultStore.getOrCreateEpisodeSource;
export const getStoredEpisodeSource = defaultStore.getStoredEpisodeSource;
export const updateStoredEpisodeSource = defaultStore.updateStoredEpisodeSource;
export const extendStoredEpisodeSourceTTL = defaultStore.extendStoredEpisodeSourceTTL;
