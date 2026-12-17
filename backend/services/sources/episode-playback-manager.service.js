import {
    getStoredEpisodeSource,
    getOrCreateEpisodeSource,
    normalizeEpisodeIdentity,
} from "./episode-source-store.service.js";

import {
    createEpisodePlaybackSession,
    playbackSessionInternals,
} from "./playback-session.service.js";

import {
    resolveEmbed,
} from "../resolver/resolver-dispatcher.service.js";

import {
    normalizeSource,
} from "./source-validator.service.js";

const ALLOWED_EPISODE_RESOLVERS = new Set([
    "fastream",
    "vimeos",
    "streamwish",
    "filelions",
    "streamtape",
]);

function createError(code, details = null) {
    const error = new Error(code);
    error.code = code;

    if (details) error.details = details;
    return error;
}

function isResolverSource(source) {
    return (
        source?.format === "resolver" ||
        source?.deliveryType === "resolver"
    );
}

function assertEpisodeSourceIdentity(source, identity) {
    if (
        String(source?.tmdbId) !== identity.tmdbId ||
        Number(source?.season) !== identity.season ||
        Number(source?.episode) !== identity.episode ||
        source?.contentType !== "episode"
    ) {
        throw createError("SOURCE_EPISODE_MISMATCH");
    }
}

function getParentReferer(source) {
    const headers = source?.headers;

    if (!headers || typeof headers !== "object" || Array.isArray(headers)) {
        return null;
    }

    return headers.Referer ?? headers.referer ?? null;
}

function getPlayableStream(streams) {
    if (!Array.isArray(streams)) return null;

    return streams.find(stream =>
        stream?.requiresProxy === true &&
        (
            (stream.format === "hls" && stream.deliveryType === "hls") ||
            (stream.format === "mp4" && stream.deliveryType === "file")
        )
    ) ?? null;
}

export function createEpisodePlaybackManager({
    getStoredSource = getStoredEpisodeSource,
    getOrCreateSource = getOrCreateEpisodeSource,
    createSession = createEpisodePlaybackSession,
    resolve = resolveEmbed,
    normalize = normalizeSource,
    assertPluginApproved = playbackSessionInternals.assertEpisodePluginApproved,
} = {}) {
    async function prepareEpisodePlayback({
        sourceId,
        tmdbId,
        season,
        episode,
    } = {}) {
        const identity = normalizeEpisodeIdentity({
            tmdbId,
            season,
            episode,
        });

        if (typeof sourceId !== "string" || !sourceId.trim()) {
            throw createError("SOURCE_NOT_FOUND");
        }

        const candidate = getStoredSource(sourceId);

        if (!candidate) {
            throw createError("SOURCE_NOT_FOUND");
        }

        assertEpisodeSourceIdentity(candidate, identity);

        // La aprobación se comprueba antes de cualquier petición al proveedor.
        assertPluginApproved(candidate);

        if (candidate.status === "unavailable") {
            throw createError("SOURCE_NOT_AVAILABLE");
        }

        if (!isResolverSource(candidate)) {
            const session = createSession({
                sourceId,
                originalSourceId: sourceId,
                ...identity,
            });

            return {
                session,
                source: getStoredSource(session.sourceId),
            };
        }

        if (
            candidate.format !== "resolver" ||
            candidate.deliveryType !== "resolver" ||
            candidate.requiresProxy !== true ||
            !ALLOWED_EPISODE_RESOLVERS.has(candidate.resolverId)
        ) {
            throw createError("SOURCE_REQUIRES_UNSUPPORTED_PROXY");
        }

        let resolved;

        try {
            resolved = await resolve(candidate.url, {
                provider: candidate.resolverProvider || candidate.provider,
                resolverId: candidate.resolverId,
                referer: getParentReferer(candidate),
            });
        } catch (error) {
            if (error?.code === "RESOLVER_ABORTED") throw error;

            throw createError("EPISODE_RESOLUTION_FAILED", {
                resolverId: candidate.resolverId,
                resolverError: error?.code || "resolver_exception",
            });
        }

        const playableStream = getPlayableStream(resolved?.streams);

        if (!playableStream) {
            throw createError("EPISODE_RESOLUTION_FAILED", {
                resolverId: candidate.resolverId,
                resolverError: resolved?.error ?? "no_playable_stream",
            });
        }

        let normalizedSource;

        try {
            normalizedSource = await normalize({
                url: playableStream.url,
                tmdbId: identity.tmdbId,
                pluginId: candidate.pluginId,
                provider: candidate.provider,
                server: candidate.server || playableStream.server,
                quality:
                    candidate.quality && candidate.quality !== "Desconocida"
                        ? candidate.quality
                        : playableStream.quality,
                language:
                    candidate.language && candidate.language !== "Desconocido"
                        ? candidate.language
                        : playableStream.language,
                format: playableStream.format,
                deliveryType: playableStream.deliveryType,
                headers: playableStream.headers,
                providerTtl: candidate.providerTtl ?? playableStream.providerTtl,
                requiresProxy: true,
                status: "proxy_required",
            });
        } catch {
            normalizedSource = null;
        }

        if (!normalizedSource) {
            throw createError("EPISODE_DERIVED_SOURCE_REJECTED");
        }

        const stored = getOrCreateSource({
            ...normalizedSource,
            ...identity,
            pluginId: candidate.pluginId,
            pluginName: candidate.pluginName,
            contentType: "episode",
            status: "proxy_required",
        });

        const session = createSession({
            sourceId: stored.id,
            originalSourceId: sourceId,
            ...identity,
        });

        return {
            session,
            source: stored.source,
        };
    }

    return { prepareEpisodePlayback };
}

const defaultManager = createEpisodePlaybackManager();

export const prepareEpisodePlayback =
    defaultManager.prepareEpisodePlayback;

export const episodePlaybackManagerInternals = {
    ALLOWED_EPISODE_RESOLVERS,
    assertEpisodeSourceIdentity,
    getParentReferer,
    getPlayableStream,
};
