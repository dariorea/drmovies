import { randomUUID } from "node:crypto";

import {
    getStoredSource,
    extendStoredSourceTTL,
} from "./source-store.service.js";

import {
    getStoredEpisodeSource,
    extendStoredEpisodeSourceTTL,
    normalizeEpisodeIdentity,
} from "./episode-source-store.service.js";

const sessions = new Map();

const SESSION_TTL = 30 * 60 * 1000;
const APPROVED_EPISODE_PLUGINS_ENV =
    "DRMOVIES_APPROVED_EPISODE_PLAYBACK_PLUGINS";

function cleanExpiredSessions() {
    const now = Date.now();

    for (const [id, session] of sessions.entries()) {
        if (session.expiresAt <= now) {
            sessions.delete(id);
        }
    }
}

function createError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function assertSourcePlayable(source) {
    if (!source) {
        throw createError("SOURCE_NOT_FOUND");
    }

    const requiresInternalProxy =
        source.requiresProxy === true ||
        source.status === "proxy_required";

    if (requiresInternalProxy) {
        if (
            typeof source.url !== "string" ||
            !["file", "hls"].includes(source.deliveryType)
        ) {
            throw createError("SOURCE_REQUIRES_UNSUPPORTED_PROXY");
        }

        return;
    }

    if (source.status !== "available") {
        throw createError("SOURCE_NOT_AVAILABLE");
    }
}

function getApprovedEpisodePluginIds() {
    return new Set(
        String(process.env[APPROVED_EPISODE_PLUGINS_ENV] ?? "")
            .split(",")
            .map(value => value.trim())
            .filter(Boolean)
    );
}

function assertEpisodePluginApproved(source) {
    const approvedPluginIds = getApprovedEpisodePluginIds();

    if (!source?.pluginId || !approvedPluginIds.has(source.pluginId)) {
        throw createError("EPISODE_PLAYBACK_NOT_APPROVED");
    }
}

function assertEpisodeIdentityMatches(source, identity) {
    if (
        String(source.tmdbId) !== identity.tmdbId ||
        Number(source.season) !== identity.season ||
        Number(source.episode) !== identity.episode ||
        source.contentType !== "episode"
    ) {
        throw createError("SOURCE_EPISODE_MISMATCH");
    }
}

function getSessionSource(session) {
    if (session.contentType === "episode") {
        return getStoredEpisodeSource(session.sourceId);
    }

    return getStoredSource(session.sourceId);
}

function extendSessionSourceTTL(session) {
    if (session.contentType === "episode") {
        return extendStoredEpisodeSourceTTL(
            session.sourceId,
            SESSION_TTL
        );
    }

    return extendStoredSourceTTL(session.sourceId, SESSION_TTL);
}

// originalSourceId identifica el servidor elegido en el catálogo público.
// sourceId puede ser un ID derivado (por ejemplo, un HLS procesado).
export function createPlaybackSession(
    sourceId,
    originalSourceId = sourceId
) {
    cleanExpiredSessions();

    if (
        typeof sourceId !== "string" ||
        !sourceId.trim() ||
        typeof originalSourceId !== "string" ||
        !originalSourceId.trim()
    ) {
        throw createError("SOURCE_NOT_FOUND");
    }

    const source = getStoredSource(sourceId);

    if (!source) {
        throw createError("SOURCE_NOT_FOUND");
    }

    assertSourcePlayable(source);

    const extendedSource = extendStoredSourceTTL(
        sourceId,
        SESSION_TTL
    );

    if (!extendedSource) {
        throw createError("SOURCE_NOT_FOUND");
    }

    const now = Date.now();
    const sessionId = randomUUID();

    const requiresInternalProxy =
        extendedSource.requiresProxy === true ||
        extendedSource.status === "proxy_required";

    const session = {
        id: sessionId,
        contentType: "movie",
        tmdbId: extendedSource.tmdbId,
        sourceId,
        originalSourceId,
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

/**
 * Creates a playback session for an already-discovered episode source.
 * Episode playback is denied by default. The source plugin must be explicitly
 * listed in DRMOVIES_APPROVED_EPISODE_PLAYBACK_PLUGINS after its distribution
 * rights and playback authorization have been verified by the operator.
 */
export function createEpisodePlaybackSession({
    sourceId,
    tmdbId,
    season,
    episode,
    originalSourceId = sourceId,
} = {}) {
    cleanExpiredSessions();

    const identity = normalizeEpisodeIdentity({
        tmdbId,
        season,
        episode,
    });

    if (
        typeof sourceId !== "string" ||
        !sourceId.trim() ||
        typeof originalSourceId !== "string" ||
        !originalSourceId.trim()
    ) {
        throw createError("SOURCE_NOT_FOUND");
    }

    const source = getStoredEpisodeSource(sourceId);

    if (!source) {
        throw createError("SOURCE_NOT_FOUND");
    }

    assertEpisodeIdentityMatches(source, identity);
    assertEpisodePluginApproved(source);
    assertSourcePlayable(source);

    const extendedSource = extendStoredEpisodeSourceTTL(
        sourceId,
        SESSION_TTL
    );

    if (!extendedSource) {
        throw createError("SOURCE_NOT_FOUND");
    }

    const now = Date.now();
    const sessionId = randomUUID();
    const requiresInternalProxy =
        extendedSource.requiresProxy === true ||
        extendedSource.status === "proxy_required";

    const session = {
        id: sessionId,
        contentType: "episode",
        tmdbId: identity.tmdbId,
        season: identity.season,
        episode: identity.episode,
        sourceId,
        originalSourceId,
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

// Elimina una sesión inmediatamente. Es seguro llamarla más de una vez.
export function deletePlaybackSession(sessionId) {
    return sessions.delete(String(sessionId));
}

export function resolvePlaybackSession(sessionId) {
    const session = getPlaybackSession(sessionId);

    if (!session) {
        throw createError("SESSION_NOT_FOUND");
    }

    const source = getSessionSource(session);

    if (!source) {
        sessions.delete(sessionId);
        throw createError("SOURCE_EXPIRED");
    }

    if (
        String(source.tmdbId) !== String(session.tmdbId) ||
        source.pluginId !== session.pluginId
    ) {
        throw createError("SOURCE_SESSION_MISMATCH");
    }

    if (session.contentType === "episode") {
        assertEpisodeIdentityMatches(source, session);
        assertEpisodePluginApproved(source);
    }

    assertSourcePlayable(source);

    const extendedSource = extendSessionSourceTTL(session);

    if (!extendedSource) {
        sessions.delete(sessionId);
        throw createError("SOURCE_EXPIRED");
    }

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

export const playbackSessionInternals = {
    getApprovedEpisodePluginIds,
    assertEpisodePluginApproved,
};
