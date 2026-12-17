import {
    getEpisodeSources as getEpisodeSourcesDefault,
} from "../services/sources/series-source-discovery.service.js";

function parseUnsignedInteger(value, { min = 0 } = {}) {
    const text = String(value ?? "");

    if (!/^\d+$/.test(text)) return null;

    const number = Number(text);
    return Number.isSafeInteger(number) && number >= min
        ? number
        : null;
}

export function createEpisodeSourcesController({
    getEpisodeSources = getEpisodeSourcesDefault,
} = {}) {
    return async function getEpisodeSourcesController(req, res) {
        const tmdbId = String(req.params.id ?? "").trim();
        const season = parseUnsignedInteger(req.params.season, { min: 0 });
        const episode = parseUnsignedInteger(req.params.episode, { min: 1 });

        if (!/^\d+$/.test(tmdbId)) {
            return res.status(400).json({
                error: "El TMDB ID no es válido",
                code: "INVALID_TMDB_ID",
            });
        }

        if (season === null) {
            return res.status(400).json({
                error: "La temporada no es válida",
                code: "INVALID_SEASON",
            });
        }

        if (episode === null) {
            return res.status(400).json({
                error: "El episodio no es válido",
                code: "INVALID_EPISODE",
            });
        }

        const refreshValue = String(req.query.refresh ?? "").toLowerCase();
        const forceRefresh = refreshValue === "1" || refreshValue === "true";

        try {
            const result = await getEpisodeSources(
                { tmdbId, season, episode },
                { forceRefresh }
            );

            return res.json(result);
        } catch (error) {
            if ([
                "INVALID_TMDB_ID",
                "INVALID_SEASON",
                "INVALID_EPISODE",
            ].includes(error.code)) {
                return res.status(400).json({
                    error: error.message,
                    code: error.code,
                });
            }

            console.error("[EPISODE SOURCES CONTROLLER]", {
                code: error.code ?? null,
                message: error.message,
            });

            return res.status(500).json({
                error: "No se pudieron consultar las fuentes del episodio",
                code: "EPISODE_SOURCE_DISCOVERY_FAILED",
            });
        }
    };
}

export const getEpisodeSourcesController = createEpisodeSourcesController();
