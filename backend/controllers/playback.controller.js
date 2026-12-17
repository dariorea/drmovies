import {
    getPlaybackSession,
    resolvePlaybackSession,
    deletePlaybackSession,
} from "../services/sources/playback-session.service.js";

import {
    prepareMoviePlayback,
} from "../services/sources/playback-manager.service.js";

import {
    prepareEpisodePlayback,
} from "../services/sources/episode-playback-manager.service.js";

import {
    stopCuevanaHlsNormalized,
} from "../services/sources/cuevana-hls-normalizer.service.js";

import {
    stopSeriesMetroFastreamHlsRemuxed,
} from "../services/sources/seriesmetro-fastream-hls-remuxer.service.js";

export async function createSession(req, res) {
    try {
        const {
            contentType = "movie",
            tmdbId,
            sourceId,
            season,
            episode,
            excludeSourceIds = [],
        } = req.body;

        if (!["movie", "episode"].includes(contentType)) {
            return res.status(400).json({
                error: "El tipo de contenido no es válido",
                code: "INVALID_CONTENT_TYPE",
            });
        }

        if (
            typeof tmdbId !== "string" ||
            !/^\d+$/.test(tmdbId)
        ) {
            return res.status(400).json({
                error: "Debés proporcionar un TMDB ID válido",
            });
        }

        if (contentType === "episode") {
            if (
                typeof sourceId !== "string" ||
                !sourceId.trim() ||
                sourceId.length > 128
            ) {
                return res.status(400).json({
                    error: "Debés proporcionar un sourceId válido para el episodio",
                    code: "INVALID_SOURCE_ID",
                });
            }

            const normalizedSeason = Number(season);
            const normalizedEpisode = Number(episode);
            const validSeason =
                season !== undefined &&
                season !== null &&
                String(season).trim() !== "" &&
                Number.isSafeInteger(normalizedSeason) &&
                normalizedSeason >= 0;
            const validEpisode =
                episode !== undefined &&
                episode !== null &&
                String(episode).trim() !== "" &&
                Number.isSafeInteger(normalizedEpisode) &&
                normalizedEpisode >= 1;

            if (!validSeason) {
                return res.status(400).json({
                    error: "La temporada no es válida",
                    code: "INVALID_SEASON",
                });
            }

            if (!validEpisode) {
                return res.status(400).json({
                    error: "El episodio no es válido",
                    code: "INVALID_EPISODE",
                });
            }

            const { session, source: episodeSource } =
                await prepareEpisodePlayback({
                    sourceId,
                    tmdbId,
                    season: normalizedSeason,
                    episode: normalizedEpisode,
                });

            return res.status(201).json({
                session: {
                    id: session.id,
                    contentType: session.contentType,
                    tmdbId: session.tmdbId,
                    season: session.season,
                    episode: session.episode,
                    sourceId: session.sourceId,
                    originalSourceId: session.originalSourceId,
                    pluginId: session.pluginId,
                    status: session.status,
                    expiresAt: session.expiresAt,
                },
                source: {
                    sourceId: session.originalSourceId,
                    contentType: "episode",
                    provider: episodeSource?.provider ?? null,
                    quality: episodeSource?.quality ?? "Desconocida",
                    language: episodeSource?.language ?? "Desconocido",
                    format: episodeSource?.format ?? null,
                },
            });
        }

        if (
            sourceId !== undefined &&
            (
                typeof sourceId !== "string" ||
                !sourceId.trim()
            )
        ) {
            return res.status(400).json({
                error: "El sourceId no es válido",
            });
        }

        if (
            !Array.isArray(excludeSourceIds) ||
            excludeSourceIds.length > 100 ||
            excludeSourceIds.some(
                value =>
                    typeof value !== "string" ||
                    !value.trim() ||
                    value.length > 128
            )
        ) {
            return res.status(400).json({
                error: "La lista de fuentes excluidas no es válida",
            });
        }

        const result = await prepareMoviePlayback({
            tmdbId,
            sourceId: sourceId ?? null,
            excludeSourceIds: [...new Set(excludeSourceIds)],
        });

        return res.status(201).json(result);

    } catch (error) {
        if (error.message === "EPISODE_PLAYBACK_NOT_APPROVED") {
            return res.status(403).json({
                error: "El proveedor del episodio no está habilitado para reproducción",
                code: error.message,
            });
        }

        if (
            error.message === "SOURCE_EPISODE_MISMATCH" ||
            error.message === "SOURCE_SESSION_MISMATCH"
        ) {
            return res.status(409).json({
                error: "La fuente no pertenece al episodio solicitado",
                code: error.message,
            });
        }

        if (["INVALID_SEASON", "INVALID_EPISODE", "INVALID_TMDB_ID"].includes(error.message)) {
            return res.status(400).json({
                error: "La identidad del episodio no es válida",
                code: error.message,
            });
        }

        if (
            error.message === "NO_SOURCES_FOUND" ||
            error.message === "SOURCE_NOT_FOUND" ||
            error.message === "SOURCE_ALREADY_EXCLUDED"
        ) {
            return res.status(404).json({
                error: error.message === "NO_SOURCES_FOUND"
                    ? "No se encontraron servidores para esta película"
                    : "La fuente seleccionada no existe, ya fue excluida o expiró",
                code: error.message,
            });
        }

        if (error.message === "NO_PLAYABLE_SOURCE") {
            return res.status(503).json({
                error: "No quedan servidores disponibles para reproducir esta película",
                code: "NO_PLAYABLE_SOURCE",
            });
        }

        if (error.message === "EPISODE_RESOLUTION_FAILED") {
            console.warn("[EPISODE PLAYBACK] No se pudo resolver la fuente:", {
                details: error.details ?? null,
            });

            return res.status(502).json({
                error: "No se pudo obtener un stream reproducible del proveedor",
                code: error.message,
                resolverError: error.details?.resolverError ?? null,
            });
        }

        if (
            error.message === "SOURCE_REQUIRES_PROXY" ||
            error.message === "SOURCE_REQUIRES_UNSUPPORTED_PROXY" ||
            error.message === "SOURCE_NOT_AVAILABLE" ||
            error.message === "EPISODE_DERIVED_SOURCE_REJECTED"
        ) {
            return res.status(409).json({
                error: "La fuente no está preparada para reproducirse",
                code: error.message,
            });
        }

        console.error(
            "Error preparando reproducción:",
            error.message,
            error.code ?? null
        );

        return res.status(500).json({
            error: "No se pudo preparar la reproducción",
        });
    }
}

export async function closeSession(req, res) {
    const sessionId = String(req.params.id ?? "").trim();

    if (!sessionId) {
        return res.status(400).json({
            error: "El identificador de sesión no es válido",
        });
    }

    try {
        // Primero impedimos nuevas solicitudes sobre esta sesión.
        deletePlaybackSession(sessionId);

        // Detenemos los normalizadores y limpiamos sus archivos temporales.
        await Promise.all([
            stopCuevanaHlsNormalized(sessionId),
            stopSeriesMetroFastreamHlsRemuxed(sessionId),
        ]);

        console.log("[PLAYBACK SESSION CLOSED]", {
            sessionId,
        });

        return res.status(204).end();

    } catch (error) {
        console.error("[PLAYBACK SESSION CLOSE ERROR]", {
            sessionId,
            message: error.message,
        });

        return res.status(500).json({
            error: "No se pudo cerrar la sesión de reproducción",
        });
    }
}

export function resolveSession(req, res) {
    try {
        const { session, source } = resolvePlaybackSession(
            req.params.id
        );

        return res.json({
            resolved: true,
            session: {
                id: session.id,
                contentType: session.contentType ?? "movie",
                tmdbId: session.tmdbId,
                ...(session.contentType === "episode"
                    ? { season: session.season, episode: session.episode }
                    : {}),
                pluginId: session.pluginId,
                originalSourceId: session.originalSourceId,
                status: session.status,
            },
            source: {
                provider: source.provider,
                quality: source.quality,
                language: source.language,
                format: source.format,
            },
        });

    } catch (error) {
        if (
            error.message === "SESSION_NOT_FOUND" ||
            error.message === "SOURCE_EXPIRED"
        ) {
            return res.status(404).json({
                error: error.message,
            });
        }

        if (error.message === "SOURCE_NOT_AVAILABLE") {
            return res.status(409).json({
                error: "La fuente ya no está disponible",
            });
        }

        if (
            error.message === "SOURCE_SESSION_MISMATCH" ||
            error.message === "SOURCE_EPISODE_MISMATCH"
        ) {
            return res.status(409).json({
                error: "La sesión no coincide con la fuente de reproducción",
                code: error.message,
            });
        }

        if (error.message === "EPISODE_PLAYBACK_NOT_APPROVED") {
            return res.status(403).json({
                error: "El proveedor del episodio no está habilitado para reproducción",
                code: error.message,
            });
        }

        console.error("Error resolviendo sesión:", error.message);

        return res.status(500).json({
            error: "No se pudo resolver la fuente",
        });
    }
}

export function getSession(req, res) {
    const session = getPlaybackSession(req.params.id);

    if (!session) {
        return res.status(404).json({
            error: "Sesión inexistente o expirada",
        });
    }

    return res.json({
        session: {
            id: session.id,
            contentType: session.contentType ?? "movie",
            tmdbId: session.tmdbId,
            ...(session.contentType === "episode"
                ? { season: session.season, episode: session.episode }
                : {}),
            sourceId: session.sourceId,
            originalSourceId: session.originalSourceId,
            pluginId: session.pluginId,
            status: session.status,
            expiresAt: session.expiresAt,
        },
    });
}
