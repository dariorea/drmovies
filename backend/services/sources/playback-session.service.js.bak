
import { randomUUID } from "node:crypto";

import {
    getStoredSource,
    extendStoredSourceTTL,
} from "./source-store.service.js";

const sessions = new Map();

const SESSION_TTL = 30 * 60 * 1000;

function cleanExpiredSessions() {
    const now = Date.now();

    for (const [id, session] of sessions.entries()) {
        if (session.expiresAt <= now) {
            sessions.delete(id);
        }
    }
}

function assertSourcePlayable(source) {
    if (!source) {
        throw new Error("SOURCE_NOT_FOUND");
    }

    const requiresInternalProxy =
        source.requiresProxy === true ||
        source.status === "proxy_required";

    if (requiresInternalProxy) {
        if (
            typeof source.url !== "string" ||
            !["file", "hls"].includes(source.deliveryType)
        ) {
            throw new Error("SOURCE_REQUIRES_UNSUPPORTED_PROXY");
        }

        return;
    }

    if (source.status !== "available") {
        throw new Error("SOURCE_NOT_AVAILABLE");
    }
}

export function createPlaybackSession(sourceId) {
    cleanExpiredSessions();

    const source = getStoredSource(sourceId);

    if (!source) {
        throw new Error("SOURCE_NOT_FOUND");
    }

    assertSourcePlayable(source);

    const extendedSource = extendStoredSourceTTL(
        sourceId,
        SESSION_TTL
    );

    if (!extendedSource) {
        throw new Error("SOURCE_NOT_FOUND");
    }

    const now = Date.now();
    const sessionId = randomUUID();

    const requiresInternalProxy =
        extendedSource.requiresProxy === true ||
        extendedSource.status === "proxy_required";

    const session = {
        id: sessionId,
        tmdbId: extendedSource.tmdbId,
        sourceId,
        pluginId: extendedSource.pluginId,
        status: "created",
        playbackMode: requiresInternalProxy
            ? "internal_proxy"
            : "direct",
        createdAt: now,
        expiresAt: extendedSource.expiresAt,
    };

    sessions.set(sessionId, session);

    return session;
}

export function getPlaybackSession(sessionId) {
    cleanExpiredSessions();

    return sessions.get(sessionId) ?? null;
}

export function resolvePlaybackSession(sessionId) {
    const session = getPlaybackSession(sessionId);

    if (!session) {
        throw new Error("SESSION_NOT_FOUND");
    }

    const source = getStoredSource(session.sourceId);

    if (!source) {
        sessions.delete(sessionId);
        throw new Error("SOURCE_EXPIRED");
    }

    if (
        source.tmdbId !== session.tmdbId ||
        source.pluginId !== session.pluginId
    ) {
        throw new Error("SOURCE_SESSION_MISMATCH");
    }

    assertSourcePlayable(source);

    // Renovamos también la fuente almacenada.
    // Esto evita que el TTL del source-store venza
    // mientras la sesión continúa activa.
    const extendedSource = extendStoredSourceTTL(
        session.sourceId,
        SESSION_TTL
    );

    if (!extendedSource) {
        sessions.delete(sessionId);
        throw new Error("SOURCE_EXPIRED");
    }

    // Los 30 minutos pasan a representar inactividad.
    const renewedSession = {
        ...session,
        expiresAt: extendedSource.expiresAt,
    };

    sessions.set(sessionId, renewedSession);

    return {
        session: renewedSession,
        source: extendedSource,
    };
}
