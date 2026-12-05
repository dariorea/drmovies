
import {
    getMovieExternalIds,
} from "../../services/tmdb.service.js";

const EMBED69_URL = "https://embed69.org/f/";

function createError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function checkAbort(signal) {
    if (signal?.aborted) {
        throw createError("EMBED69_ABORTED");
    }
}

export function createEmbed69Plugin({
    getExternalIds = getMovieExternalIds,
} = {}) {
    return {
        id: "embed69",
        name: "Embed69",
        version: "1.0.0",
        enabled: true,
        timeoutMs: 25000,

        async searchMovie({ tmdbId, signal }) {
            checkAbort(signal);

            const normalizedId = String(tmdbId ?? "");

            if (!/^\d+$/.test(normalizedId)) {
                throw createError("INVALID_TMDB_ID");
            }

            // Obtener el IMDb ID desde TMDB.
            const externalIds = await getExternalIds(normalizedId);

            checkAbort(signal);

            const imdbId = externalIds?.imdb_id;

            if (
                typeof imdbId !== "string" ||
                !/^tt\d+$/.test(imdbId)
            ) {
                throw createError("EMBED69_IMDB_ID_NOT_FOUND");
            }

            // Devolver el reproductor oficial de Embed69.
            return [
                {
                    url: `${EMBED69_URL}${imdbId}`,
                    provider: "Embed69",
                    server: "Embed69",
                    quality: "Reproductor oficial",
                    language: "Varios idiomas",
                    format: "iframe",
                    deliveryType: "iframe",
                    requiresProxy: false,
                },
            ];
        },
    };
}

export const embed69Plugin = createEmbed69Plugin();
