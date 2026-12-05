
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
]);

function canUseInternalProxy(source) {
    return (
        source &&
        typeof source.url === "string" &&
        source.url.trim().length > 0 &&
        ["file", "hls"].includes(source.deliveryType)
    );
}


function createPlaybackResult(session, source, index) {
    return {
        session: {
            id: session.id,
            tmdbId: session.tmdbId,
            sourceId: session.sourceId,
            pluginId: session.pluginId,
            status: session.status,
            expiresAt: session.expiresAt,
        },
        source: {
            provider: source.provider,
            quality: source.quality,
            language: source.language,
            format: source.format,
        },
        fallback: {
            used: index > 0,
            attempted: index + 1,
        },
    };
}


export async function prepareMoviePlayback({
    tmdbId,
    sourceId = null,
}) {
    const id = String(tmdbId);

    // 1. Obtenemos las fuentes disponibles.
    const discovery = await getMovieSources(id);
    const sources = discovery.sources ?? [];

    if (!sources.length) {
        throw new Error("NO_SOURCES_FOUND");
    }

    // 2. Priorizamos el servidor seleccionado.
    let candidates = sources;

    if (sourceId) {
        const selectedSource = sources.find(
            source => source.id === sourceId
        );

        if (!selectedSource) {
            throw new Error("SOURCE_NOT_FOUND");
        }

        candidates = [
            selectedSource,
            ...sources.filter(source => source.id !== sourceId),
        ];
    }

    let proxyRequiredCount = 0;

    // 3. Intentamos preparar las fuentes.
    for (
        let index = 0;
        index < candidates.length;
        index++
    ) {
        const publicCandidate = candidates[index];

        const storedSource = getStoredSource(
            publicCandidate.id
        );

        if (!storedSource) {
            continue;
        }

        // Recuperamos los datos internos, incluida la URL.
        // La URL nunca se agrega a la respuesta pública.
        const candidate = {
            ...publicCandidate,
            ...storedSource,
            id: publicCandidate.id,
        };

        console.log(
            "[PLAYBACK MANAGER] Fuente candidata:",
            {
                id: candidate.id,
                provider: candidate.provider,
                status: candidate.status,
                requiresProxy: candidate.requiresProxy,
                deliveryType: candidate.deliveryType,
                format: candidate.format,
                hasUrl: typeof candidate.url === "string",
            }
        );

        // 4. Fuentes que necesitan resolución externa.
        // Se resuelven en cada intento de reproducción.
        if (candidate.deliveryType === "resolver") {
            if (
                candidate.format !== "resolver" ||
                candidate.deliveryType !== "resolver" ||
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
                console.log(
                    "[PLAYBACK MANAGER] Resolviendo fuente:",
                    {
                        provider: candidate.provider,
                        resolverId: candidate.resolverId,
                        server: candidate.server,
                    }
                );

                const resolved = await resolveEmbed(
                    candidate.url,
                    {
                        provider:
                            candidate.resolverProvider ||
                            candidate.provider,
                    }
                );

                // Para esta integración exigimos HLS.
                const hlsStream = resolved.streams.find(
                    stream =>
                        stream.format === "hls" &&
                        stream.deliveryType === "hls" &&
                        stream.requiresProxy === true
                );

                if (!hlsStream) {
                    console.warn(
                        "[PLAYBACK MANAGER] El resolver no devolvió HLS válido:",
                        {
                            provider: candidate.provider,
                            resolverId: candidate.resolverId,
                            error: resolved.error || "no_streams",
                        }
                    );
                
                    continue;
                }

                // Validamos nuevamente la URL y sus cabeceras.
                // Conservamos calidad e idioma declarados por LaMovie.
                const normalizedSource = await normalizeSource({
                    ...hlsStream,

                    tmdbId: id,
                    pluginId: candidate.pluginId,

                    provider: candidate.provider,

                    server:
                        candidate.server ||
                        hlsStream.server,

                    quality:
                        candidate.quality &&
                        candidate.quality !== "Desconocida"
                            ? candidate.quality
                            : hlsStream.quality,

                    language:
                        candidate.language &&
                        candidate.language !== "Desconocido"
                            ? candidate.language
                            : hlsStream.language,

                    format: "hls",
                    deliveryType: "hls",
                    requiresProxy: true,
                    status: "proxy_required",
                });

                if (!normalizedSource) {
                    console.warn(
                        "[PLAYBACK MANAGER] El HLS derivado no superó la validación"
                    );

                    continue;
                }

                // Guardamos la fuente HLS derivada con un ID nuevo.
                const derivedSourceId = saveSource({
                    ...normalizedSource,
                    tmdbId: id,
                    pluginId: candidate.pluginId,
                    status: "proxy_required",
                });

                console.log(
                    "[PLAYBACK MANAGER] HLS derivado guardado:",
                    {
                        sourceId: derivedSourceId,
                        provider: candidate.provider,
                        quality: normalizedSource.quality,
                        language: normalizedSource.language,
                    }
                );

                // La sesión se crea sobre el HLS, nunca sobre el embed.
                const session = createPlaybackSession(
                    derivedSourceId
                );

                return createPlaybackResult(
                    session,
                    normalizedSource,
                    index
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

        // 5. Fuentes que requieren nuestro proxy interno.
        if (requiresInternalProxy) {
            console.log(
                "[PLAYBACK MANAGER] Validando proxy interno:",
                {
                    canUseInternalProxy:
                        canUseInternalProxy(candidate),
                    deliveryType: candidate.deliveryType,
                    requiresProxy: candidate.requiresProxy,
                    status: candidate.status,
                }
            );

            if (!canUseInternalProxy(candidate)) {
                proxyRequiredCount++;
                continue;
            }

            if (candidate.status === "unavailable") {
                continue;
            }

            try {
                const session = createPlaybackSession(
                    candidate.id
                );

                return createPlaybackResult(
                    session,
                    candidate,
                    index
                );

            } catch (error) {
                if (
                    error.message === "SOURCE_NOT_FOUND" ||
                    error.message === "SOURCE_EXPIRED" ||
                    error.message === "SOURCE_NOT_AVAILABLE"
                ) {
                    continue;
                }

                if (
                    error.message === "SOURCE_REQUIRES_PROXY" ||
                    error.message === "SOURCE_REQUIRES_UNSUPPORTED_PROXY"
                ) {
                    proxyRequiredCount++;
                    continue;
                }

                throw error;
            }
        }

        // 6. Fuentes que pueden reproducirse directamente.
        if (candidate.status === "unavailable") {
            continue;
        }

        try {
            let healthStatus = candidate.status;

            if (healthStatus !== "available") {
                const health = await checkSourceHealth(
                    candidate.id
                );

                healthStatus = health.status;
            }

            if (healthStatus === "proxy_required") {
                if (!canUseInternalProxy(candidate)) {
                    proxyRequiredCount++;
                    continue;
                }

                const session = createPlaybackSession(
                    candidate.id
                );

                return createPlaybackResult(
                    session,
                    candidate,
                    index
                );
            }

            if (healthStatus !== "available") {
                continue;
            }

            const session = createPlaybackSession(
                candidate.id
            );

            return createPlaybackResult(
                session,
                candidate,
                index
            );

        } catch (error) {
            if (
                error.message === "SOURCE_NOT_FOUND" ||
                error.message === "SOURCE_EXPIRED" ||
                error.message === "SOURCE_NOT_AVAILABLE"
            ) {
                continue;
            }

            if (
                error.message === "SOURCE_REQUIRES_PROXY" ||
                error.message === "SOURCE_REQUIRES_UNSUPPORTED_PROXY"
            ) {
                proxyRequiredCount++;
                continue;
            }

            throw error;
        }
    }

    // 7. Diferenciamos las fuentes que necesitan proxy.
    if (proxyRequiredCount > 0) {
        throw new Error("SOURCE_REQUIRES_PROXY");
    }

    throw new Error("NO_PLAYABLE_SOURCE");
}
