import { getStoredSource } from "./source-store.service.js";
import { getMovieSources } from "./source-discovery.service.js";
import { checkSourceHealth } from "./source-health.service.js";
import { createPlaybackSession } from "./playback-session.service.js";

function canUseInternalProxy(source) {
    return (
        source &&
        typeof source.url === "string" &&
        source.url.trim().length > 0 &&
        ["file", "hls"].includes(source.deliveryType)
    );
}

export async function prepareMoviePlayback({ tmdbId, sourceId = null }) {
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
    for (let index = 0; index < candidates.length; index++) {
        const publicCandidate = candidates[index];

        const storedSource = getStoredSource(publicCandidate.id);
        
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
        console.log("[PLAYBACK MANAGER] Fuente candidata:", {
            id: candidate.id,
            provider: candidate.provider,
            status: candidate.status,
            requiresProxy: candidate.requiresProxy,
            deliveryType: candidate.deliveryType,
            format: candidate.format,
            hasUrl: typeof candidate.url === "string",
        });

        const requiresInternalProxy =
            candidate.requiresProxy === true ||
            candidate.status === "proxy_required";

        // 4. Fuentes que requieren nuestro proxy interno.
        if (requiresInternalProxy) {
            console.log("[PLAYBACK MANAGER] Validando proxy interno:", {
                canUseInternalProxy: canUseInternalProxy(candidate),
                deliveryType: candidate.deliveryType,
                requiresProxy: candidate.requiresProxy,
                status: candidate.status,
            });
            if (!canUseInternalProxy(candidate)) {
                proxyRequiredCount++;
                continue;
            }

            if (candidate.status === "unavailable") {
                continue;
            }

            try {
                const session = createPlaybackSession(candidate.id);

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
                        provider: candidate.provider,
                        quality: candidate.quality,
                        language: candidate.language,
                        format: candidate.format,
                    },
                    fallback: {
                        used: index > 0,
                        attempted: index + 1,
                    },
                };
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

        // 5. Fuentes que pueden reproducirse directamente.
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

                const session = createPlaybackSession(candidate.id);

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
                        provider: candidate.provider,
                        quality: candidate.quality,
                        language: candidate.language,
                        format: candidate.format,
                    },
                    fallback: {
                        used: index > 0,
                        attempted: index + 1,
                    },
                };
            }

            if (healthStatus !== "available") {
                continue;
            }

            const session = createPlaybackSession(candidate.id);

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
                    provider: candidate.provider,
                    quality: candidate.quality,
                    language: candidate.language,
                    format: candidate.format,
                },
                fallback: {
                    used: index > 0,
                    attempted: index + 1,
                },
            };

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

    // 6. Diferenciamos las fuentes que necesitan proxy.
    if (proxyRequiredCount > 0) {
        throw new Error("SOURCE_REQUIRES_PROXY");
    }

    throw new Error("NO_PLAYABLE_SOURCE");
}
