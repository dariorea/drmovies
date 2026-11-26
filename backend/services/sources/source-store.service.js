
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

function getHeadersSignature(headers = {}) {
    return JSON.stringify(
        Object.entries(headers).sort(([a], [b]) =>
            a.localeCompare(b)
        )
    );
}

function isSameSource(storedSource, source) {
    return (
        storedSource.tmdbId === source.tmdbId &&
        storedSource.pluginId === source.pluginId &&
        storedSource.url === source.url &&
        getHeadersSignature(storedSource.headers) ===
            getHeadersSignature(source.headers)
    );
}

export function saveSource(source) {
    cleanExpiredSources();

    const id = randomUUID();

    sources.set(id, {
        ...source,
        expiresAt: Date.now() + SOURCE_TTL,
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

    sources.set(id, updatedSource);

    return updatedSource;
}

export function getOrCreateSource(source) {
    cleanExpiredSources();

    for (const [id, storedSource] of sources.entries()) {
        if (!isSameSource(storedSource, source)) {
            continue;
        }

        const updatedSource = {
            ...storedSource,
            ...source,

            // No reiniciamos el estado de salud al reutilizar
            // una fuente que ya fue comprobada.
            status: source.requiresProxy === true
            ? "proxy_required"
            : storedSource.requiresProxy === true
            ? source.status ?? "unverified"
            : storedSource.status ?? source.status,
            };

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
        expiresAt: Date.now() + SOURCE_TTL,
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

    const updatedSource = {
        ...source,
        expiresAt: Date.now() + ttlMs,
    };

    sources.set(id, updatedSource);

    return updatedSource;
}
