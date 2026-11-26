
import {
    createPlaybackSession,
    getPlaybackSession,
    resolvePlaybackSession,
} from "../services/sources/playback-session.service.js";

import {
    prepareMoviePlayback,
} from "../services/sources/playback-manager.service.js";

export async function createSession(req, res) {
    try {
        const { tmdbId, sourceId } = req.body;

        if (
            typeof tmdbId !== "string" ||
            !/^\d+$/.test(tmdbId)
        ) {
            return res.status(400).json({
                error: "Debés proporcionar un TMDB ID válido",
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

        const result = await prepareMoviePlayback({
            tmdbId,
            sourceId: sourceId ?? null,
        });

        return res.status(201).json(result);

    } catch (error) {
        if (error.message === "NO_SOURCES_FOUND") {
            return res.status(404).json({
                error: "No se encontraron servidores para esta película",
            });
        }

        if (error.message === "SOURCE_NOT_FOUND") {
            return res.status(404).json({
                error: "La fuente seleccionada no existe o expiró",
            });
        }

        if (error.message === "NO_PLAYABLE_SOURCE") {
            return res.status(503).json({
                error: "No hay servidores disponibles para reproducir esta película",
            });
        }

        if (error.message === "SOURCE_REQUIRES_PROXY") {
            return res.status(409).json({
                error: "La fuente requiere un mecanismo de proxy autorizado",
            });
        }

        console.error(
            "Error preparando reproducción:",
            error.message
        );

        return res.status(500).json({
            error: "No se pudo preparar la reproducción",
        });
    }
}

export function resolveSession(req, res) {
    try {
        const { session, source } = resolvePlaybackSession(req.params.id);

        return res.json({
            resolved: true,
            session: {
                id: session.id,
                tmdbId: session.tmdbId,
                pluginId: session.pluginId,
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
            tmdbId: session.tmdbId,
            sourceId: session.sourceId,
            pluginId: session.pluginId,
            status: session.status,
            expiresAt: session.expiresAt,
        },
    });
}
