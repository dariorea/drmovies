import {
    getStoredSource,
    saveSource,
} from "./source-store.service.js";

import {
    getMovieSources,
} from "./source-discovery.service.js";

import {
    checkSourceHealth,
} from "./source-health.service.js";

import {
    createPlaybackSession,
} from "./playback-session.service.js";

import {
    resolveEmbed,
} from "../resolver/resolver-dispatcher.service.js";

import {
    normalizeSource,
} from "./source-validator.service.js";

const ALLOWED_RESOLVERS = new Set([
    "vimeos",
    "streamwish",
    "filelions",
    "streamtape",
    "fastream",
]);

function canUseInternalProxy(source) {
    return (
        source &&
        typeof source.url === "string" &&
        source.url.trim().length > 0 &&
        ["file", "hls"].includes(source.deliveryType)
    );
}

function createPlaybackResult(
    session,
    source,
    index,
    originalSourceId,
    attemptedSourceIds
) {
    return {
        session: {
            id: session.id,
            tmdbId: session.tmdbId,
            sourceId: session.sourceId,
            originalSourceId: session.originalSourceId,
            pluginId: session.pluginId,
            status: session.status,
            expiresAt: session.expiresAt,
        },
        source: {
            sourceId: originalSourceId,
            provider: source.provider,
            quality: source.quality,
            language: source.language,
            format: source.format,
        },
        fallback: {
            used: index > 0,
            attempted: index + 1,
            attemptedSourceIds: [...attemptedSourceIds],
        },
    };
}

export async function prepareMoviePlayback({
    tmdbId,
    sourceId = null,
    excludeSourceIds = [],
}) {
    const id = String(tmdbId);

    const discovery = await getMovieSources(id);
    const sources = discovery.sources ?? [];

    if (!sources.length) {
        throw new Error("NO_SOURCES_FOUND");
    }

    const excluded = new Set(
        Array.isArray(excludeSourceIds)
            ? excludeSourceIds.filter(value => typeof value === "string")
            : []
    );

    let candidates = sources.filter(
        source => !excluded.has(source.id)
    );

    if (sourceId) {
        const selectedSource = candidates.find(
            source => source.id === sourceId
        );

        if (!selectedSource) {
            if (sources.some(source => source.id === sourceId)) {
                throw new Error("SOURCE_ALREADY_EXCLUDED");
            }

            throw new Error("SOURCE_NOT_FOUND");
        }

        candidates = [
            selectedSource,
            ...candidates.filter(source => source.id !== sourceId),
        ];
    }

    if (!candidates.length) {
        throw new Error("NO_PLAYABLE_SOURCE");
    }

    let proxyRequiredCount = 0;
    const attemptedSourceIds = [];

    for (let index = 0; index < candidates.length; index++) {
        const publicCandidate = candidates[index];
        attemptedSourceIds.push(publicCandidate.id);

        const storedSource = getStoredSource(publicCandidate.id);

        if (!storedSource) {
            continue;
        }

        const candidate = {
            ...publicCandidate,
            ...storedSource,
            id: publicCandidate.id,
        };

        console.log("[PLAYBACK MANAGER] Fuente candidata:", {
            id: candidate.id,
            provider: candidate.provider,
            server: candidate.server,
            status: candidate.status,
            requiresProxy: candidate.requiresProxy,
            deliveryType: candidate.deliveryType,
            format: candidate.format,
            resolverId: candidate.resolverId ?? null,
            hasUrl: typeof candidate.url === "string",
        });

        // Fuentes que necesitan resolución externa.
        if (candidate.deliveryType === "resolver") {
            if (
                candidate.format !== "resolver" ||
                !ALLOWED_RESOLVERS.has(candidate.resolverId) ||
                candidate.requiresProxy !== true
            ) {
                console.warn(
                    "[PLAYBACK MANAGER] Resolver no autorizado:",
                    candidate.resolverId
                );
                continue;
            }

            if (candidate.status === "unavailable") {
                continue;
            }

            try {
                console.log("[PLAYBACK MANAGER] Resolviendo fuente:", {
                    provider: candidate.provider,
                    resolverId: candidate.resolverId,
                    server: candidate.server,
                });

                const resolved = await resolveEmbed(
                    candidate.url,
                    {
                        provider:
                            candidate.resolverProvider || candidate.provider,
                        resolverId: candidate.resolverId,
                        // El extractor Fastream necesita el Referer de la
                        // página que contiene el iframe. Los demás extractores
                        // simplemente ignoran esta opción.
                        referer:
                            candidate.headers?.Referer ??
                            candidate.headers?.referer ??
                            null,
                    }
                );

                const playableStream = resolved.streams.find(
                    stream =>
                        stream.requiresProxy === true &&
                        (
                            (
                                stream.format === "hls" &&
                                stream.deliveryType === "hls"
                            ) ||
                            (
                                stream.format === "mp4" &&
                                stream.deliveryType === "file"
                            )
                        )
                );

                if (!playableStream) {
                    console.warn(
                        "[PLAYBACK MANAGER] El resolver no devolvió un stream compatible:",
                        {
                            provider: candidate.provider,
                            resolverId: candidate.resolverId,
                            extractorId: resolved.extractorId,
                            error: resolved.error || "no_streams",
                        }
                    );
                    continue;
                }

                const normalizedSource = await normalizeSource({
                    ...playableStream,
                    tmdbId: id,
                    pluginId: candidate.pluginId,
                    provider: candidate.provider,
                    server:
                        candidate.server || playableStream.server,
                    quality:
                        candidate.quality &&
                        candidate.quality !== "Desconocida"
                            ? candidate.quality
                            : playableStream.quality,
                    language:
                        candidate.language &&
                        candidate.language !== "Desconocido"
                            ? candidate.language
                            : playableStream.language,
                    format: playableStream.format,
                    deliveryType: playableStream.deliveryType,
                    providerTtl: playableStream.providerTtl,
                    requiresProxy: true,
                    status: "proxy_required",
                });

                if (!normalizedSource) {
                    console.warn(
                        "[PLAYBACK MANAGER] El stream derivado no superó la validación:",
                        {
                            format: playableStream.format,
                            deliveryType: playableStream.deliveryType,
                        }
                    );
                    continue;
                }

                const derivedSourceId = saveSource({
                    ...normalizedSource,
                    tmdbId: id,
                    pluginId: candidate.pluginId,
                    status: "proxy_required",
                });

                console.log("[PLAYBACK MANAGER] Stream derivado guardado:", {
                    sourceId: derivedSourceId,
                    originalSourceId: candidate.id,
                    provider: candidate.provider,
                    format: normalizedSource.format,
                    deliveryType: normalizedSource.deliveryType,
                    quality: normalizedSource.quality,
                    language: normalizedSource.language,
                });

                const session = createPlaybackSession(
                    derivedSourceId,
                    candidate.id
                );

                return createPlaybackResult(
                    session,
                    normalizedSource,
                    index,
                    candidate.id,
                    attemptedSourceIds
                );

            } catch (error) {
                console.warn(
                    "[PLAYBACK MANAGER] Falló la resolución; probando fallback:",
                    error.message
                );
                continue;
            }
        }

        const requiresInternalProxy =
            candidate.requiresProxy === true ||
            candidate.status === "proxy_required";

        if (requiresInternalProxy) {
            if (!canUseInternalProxy(candidate)) {
                proxyRequiredCount++;
                continue;
            }

            if (candidate.status === "unavailable") {
                continue;
            }

            try {
                const session = createPlaybackSession(
                    candidate.id,
                    candidate.id
                );

                return createPlaybackResult(
                    session,
                    candidate,
                    index,
                    candidate.id,
                    attemptedSourceIds
                );

            } catch (error) {
                if (
                    [
                        "SOURCE_NOT_FOUND",
                        "SOURCE_EXPIRED",
                        "SOURCE_NOT_AVAILABLE",
                    ].includes(error.message)
                ) {
                    continue;
                }

                if (
                    [
                        "SOURCE_REQUIRES_PROXY",
                        "SOURCE_REQUIRES_UNSUPPORTED_PROXY",
                    ].includes(error.message)
                ) {
                    proxyRequiredCount++;
                    continue;
                }

                throw error;
            }
        }

        if (candidate.status === "unavailable") {
            continue;
        }

        try {
            let healthStatus = candidate.status;

            if (healthStatus !== "available") {
                const health = await checkSourceHealth(candidate.id);
                healthStatus = health.status;
            }

            if (healthStatus === "proxy_required") {
                if (!canUseInternalProxy(candidate)) {
                    proxyRequiredCount++;
                    continue;
                }

                const session = createPlaybackSession(
                    candidate.id,
                    candidate.id
                );

                return createPlaybackResult(
                    session,
                    candidate,
                    index,
                    candidate.id,
                    attemptedSourceIds
                );
            }

            if (healthStatus !== "available") {
                continue;
            }

            const session = createPlaybackSession(
                candidate.id,
                candidate.id
            );

            return createPlaybackResult(
                session,
                candidate,
                index,
                candidate.id,
                attemptedSourceIds
            );

        } catch (error) {
            if (
                [
                    "SOURCE_NOT_FOUND",
                    "SOURCE_EXPIRED",
                    "SOURCE_NOT_AVAILABLE",
                ].includes(error.message)
            ) {
                continue;
            }

            if (
                [
                    "SOURCE_REQUIRES_PROXY",
                    "SOURCE_REQUIRES_UNSUPPORTED_PROXY",
                ].includes(error.message)
            ) {
                proxyRequiredCount++;
                continue;
            }

            throw error;
        }
    }

    if (proxyRequiredCount > 0) {
        throw new Error("SOURCE_REQUIRES_PROXY");
    }

    throw new Error("NO_PLAYABLE_SOURCE");
}
