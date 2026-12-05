import {
    getMovieSources,
} from "../services/sources/source-discovery.service.js";

import {
    checkSourceHealth,
} from "../services/sources/source-health.service.js";

export async function discoverMovieSourcesController(
    req,
    res
) {
    try {
        const tmdbId = String(req.params.tmdbId);

        if (!/^\d+$/.test(tmdbId)) {
            return res.status(400).json({
                error: "El ID de TMDB no es válido",
            });
        }

        const forceRefresh = req.query.refresh === "1";

        const result = await getMovieSources(tmdbId, {
            forceRefresh,
        });
        return res.json(result);

    } catch (error) {
        console.error(
            "Error descubriendo fuentes de películas:",
            error.message
        );

        return res.status(500).json({
            error: "No se pudieron consultar los servidores",
        });
    }
}

export async function checkMovieSourceController(req, res) {
    try {
        const sourceId = req.params.sourceId;

        const result = await checkSourceHealth(sourceId);

        return res.json(result);

    } catch (error) {
        if (error.message === "SOURCE_NOT_FOUND") {
            return res.status(404).json({
                error: "La fuente no existe o expiró",
            });
        }

        console.error(
            "Error comprobando fuente:",
            error.message
        );

        return res.status(500).json({
            error: "No se pudo comprobar la fuente",
        });
    }
}