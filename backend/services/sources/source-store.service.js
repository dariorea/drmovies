
import { randomUUID } from "node:crypto";

const sources = new Map();

const SOURCE_TTL = 10 * 60 * 1000;

function cleanExpiredSources() {
    const now = Date.now();

    for (const [id, source] of sources.entries()) {
        if (source.expiresAt <= now) {
            sources.delete(id);
        }
    }
}

function normalizeIdentityValue(value) {
    return String(value || "").trim().toLowerCase();
}

function getHeadersSignature(headers = {}) {
    return JSON.stringify(
        Object.entries(headers).sort(([a], [b]) =>
            a.localeCompare(b)
        )
    );
}
function getProviderExpiresAt(source, now = Date.now()) {
    if (
        Number.isFinite(source.providerExpiresAt) &&
        source.providerExpiresAt > 0
    ) {
        return source.providerExpiresAt;
    }

    return Number.isInteger(source.providerTtl) &&
        source.providerTtl > 0
        ? now + source.providerTtl * 1000
        : null;
}

function getExpiresAt(source, now = Date.now(), ttl = SOURCE_TTL) {
    const providerExpiresAt = getProviderExpiresAt(source, now);

    return providerExpiresAt
        ? Math.min(now + ttl, providerExpiresAt)
        : now + ttl;
}

function isSameSource(storedSource, source) {
    return (
        storedSource.tmdbId === source.tmdbId &&
        storedSource.pluginId === source.pluginId &&
        storedSource.url === source.url &&
        normalizeIdentityValue(storedSource.server) ===
            normalizeIdentityValue(source.server) &&
        normalizeIdentityValue(storedSource.quality) ===
            normalizeIdentityValue(source.quality) &&
        normalizeIdentityValue(storedSource.language) ===
            normalizeIdentityValue(source.language) &&
        normalizeIdentityValue(storedSource.format) ===
            normalizeIdentityValue(source.format) &&
        getHeadersSignature(storedSource.headers) ===
            getHeadersSignature(source.headers)
    );
}

export function saveSource(source) {
    cleanExpiredSources();

    const id = randomUUID();
    const now = Date.now();

    sources.set(id, {
        ...source,
        providerExpiresAt: getProviderExpiresAt(source, now),
        expiresAt: getExpiresAt(source, now),
    });

    return id;
}

export function getStoredSource(id) {
    cleanExpiredSources();

    return sources.get(id) ?? null;
}

export function updateStoredSource(id, updates) {
    cleanExpiredSources();

    const source = sources.get(id);

    if (!source) return null;

    const updatedSource = {
        ...source,
        ...updates,
    };

    const now = Date.now();

    updatedSource.providerExpiresAt =
        getProviderExpiresAt(updatedSource, now);

    // No permitimos que una actualización prolongue una fuente
    // más allá del vencimiento informado por el proveedor.
    if (updatedSource.providerExpiresAt) {
        updatedSource.expiresAt = Math.min(
            updatedSource.expiresAt,
            updatedSource.providerExpiresAt
        );
    }

    sources.set(id, updatedSource);

    return updatedSource;
}

export function getOrCreateSource(source) {
    cleanExpiredSources();

    const now = Date.now();

    for (const [id, storedSource] of sources.entries()) {
        if (!isSameSource(storedSource, source)) {
            continue;
        }

        const updatedSource = {
            ...storedSource,
            ...source,

            status: source.requiresProxy === true
                ? "proxy_required"
                : storedSource.requiresProxy === true
                    ? source.status ?? "unverified"
                    : storedSource.status ?? source.status,
        };

        updatedSource.providerExpiresAt =
            getProviderExpiresAt(updatedSource, now);

        updatedSource.expiresAt = getExpiresAt(
            updatedSource,
            now
        );

        sources.set(id, updatedSource);

        return {
            id,
            source: updatedSource,
            reused: true,
        };
    }

    const id = randomUUID();

    const storedSource = {
        ...source,
        providerExpiresAt: getProviderExpiresAt(source, now),
        expiresAt: getExpiresAt(source, now),
    };

    sources.set(id, storedSource);

    return {
        id,
        source: storedSource,
        reused: false,
    };
}

export function extendStoredSourceTTL(id, ttlMs) {
    cleanExpiredSources();

    const source = sources.get(id);

    if (!source) return null;

    const now = Date.now();
    const requestedExpiry = now + ttlMs;

    const expiresAt = source.providerExpiresAt
        ? Math.min(requestedExpiry, source.providerExpiresAt)
        : requestedExpiry;

    const updatedSource = {
        ...source,
        expiresAt,
    };

    sources.set(id, updatedSource);

    return updatedSource;
}
