
import axios from "axios";

const TMDB_API = "https://api.themoviedb.org/3";
const DEEPFLIX_API = "https://mg.homelabx.qzz.io";

const REQUEST_TIMEOUT = 25000;

function isDeepFlixResolveUrl(rawUrl) {
    try {
        const url = new URL(rawUrl);

        return (
            url.protocol === "https:" &&
            url.hostname === "mg.homelabx.qzz.io" &&
            !url.username &&
            !url.password &&
            !url.port &&
            url.pathname.startsWith("/resolve/")
        );
    } catch {
        return false;
    }
}

async function getImdbId(tmdbId, signal) {
    const response = await axios.get(
        `${TMDB_API}/movie/${encodeURIComponent(tmdbId)}/external_ids`,
        {
            params: {
                api_key: process.env.TMDB_API_KEY,
            },
            signal,
            timeout: 10000,
        }
    );

    const imdbId = response.data?.imdb_id;

    if (
        typeof imdbId !== "string" ||
        !/^tt\d+$/.test(imdbId)
    ) {
        return null;
    }

    return imdbId;
}

export const deepflixPlugin = {
    id: "deepflix",
    name: "DeepFlix",
    version: "1.0.0",
    enabled: true,
    timeoutMs: 28000,

    async searchMovie({ tmdbId, signal }) {
        if (signal?.aborted) {
            throw new Error("Búsqueda cancelada");
        }

        const normalizedId = String(tmdbId);

        if (!/^\d+$/.test(normalizedId)) {
            throw new Error("INVALID_TMDB_ID");
        }

        if (!process.env.TMDB_API_KEY) {
            throw new Error("TMDB_API_KEY_MISSING");
        }

        // 1. Convertimos TMDB ID a IMDb ID.
        const imdbId = await getImdbId(normalizedId, signal);

        if (!imdbId) {
            return [];
        }

        if (signal?.aborted) {
            throw new Error("Búsqueda cancelada");
        }

        // 2. Consultamos DeepFlix.
        const response = await axios.get(
            `${DEEPFLIX_API}/stream/movie/${imdbId}.json`,
            {
                signal,
                timeout: REQUEST_TIMEOUT,
                headers: {
                    Accept: "application/json",
                },
            }
        );

        const streams = response.data?.streams;

        if (!Array.isArray(streams)) {
            return [];
        }

        // 3. Adaptamos las fuentes al formato de DRMovies.
        const sources = [];
        const seen = new Set();

        for (const stream of streams) {
            const url = stream?.url;

            if (
                typeof url !== "string" ||
                !isDeepFlixResolveUrl(url) ||
                seen.has(url)
            ) {
                continue;
            }

            seen.add(url);

            const description = String(
                stream.description ?? ""
            );

            const qualityMatch = /(\d{3,4})p/i.exec(description);

            sources.push({
                url,
                quality: qualityMatch
                    ? `${qualityMatch[1]}p`
                    : "Desconocida",

                language: "Latino",
                format: "mp4",
                provider: "DeepFlix",

                headers: {
                    Referer: `${DEEPFLIX_API}/`,
                },

                requiresProxy: true,
                deliveryType: "file",
            });
        }

        return sources;
    },
};
