
import { requestText } from "../../services/resolver/resolver-client.service.js";
import { getMovieDetails } from "../../services/tmdb.service.js";

const API_BASE = "https://lamovie.org";
const SEARCH_URL = `${API_BASE}/wp-api/v1/search`;
const PLAYER_URL = `${API_BASE}/wp-api/v1/player`;

const VIMEOS_HOST = "vimeos.net";

const TIMEOUT_MS = 8000;
const MAX_SEARCH_BYTES = 512 * 1024;
const MAX_PLAYER_BYTES = 512 * 1024;

function createError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function checkAbort(signal) {
    if (signal?.aborted) {
        throw createError("LAMOVIE_ABORTED");
    }
}

function normalizeText(value) {
    return String(value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .replace(/\s+/g, " ");
}

function getYear(value) {
    const match = String(value ?? "").match(/\b(19|20)\d{2}\b/);
    return match ? Number(match[0]) : null;
}

function isValidVimeosEmbed(value) {
    try {
        const url = new URL(value);

        return (
            url.protocol === "https:" &&
            url.hostname === VIMEOS_HOST &&
            !url.username &&
            !url.password &&
            !url.port &&
            /^\/embed-[a-zA-Z0-9]+\.html$/i.test(url.pathname) &&
            !url.search &&
            !url.hash
        );
    } catch {
        return false;
    }
}

function normalizeLanguage(embed) {
    const values = [
        embed?.language,
        embed?.legacyLanguageLabel,
        embed?.lang,
    ];

    for (const value of values) {
        const language = String(value ?? "")
            .trim()
            .toLowerCase()
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]/g, "");

        if (!language) continue;

        if ([
            "lat",
            "latino",
            "latam",
            "es419",
        ].includes(language)) {
            return "Latino";
        }

        if ([
            "esp",
            "castellano",
            "cast",
            "eses",
            "espanol",
            "spanish",
            "es",
        ].includes(language)) {
            return "Español";
        }

        if ([
            "sub",
            "subtitulado",
            "subtitled",
            "vose",
        ].includes(language)) {
            return "Subtitulado";
        }
    }

    return "Desconocido";
}

function normalizeQuality(embed) {
    const value = String(
        embed?.qualityLabel ??
        embed?.quality ??
        embed?.resolution ??
        ""
    ).trim();

    if (/2160|4k|uhd/i.test(value)) return "2160p";
    if (/1080|full[\s-]?hd|fhd/i.test(value)) return "1080p";
    if (/720|hd/i.test(value)) return "720p";
    if (/480/i.test(value)) return "480p";
    if (/360/i.test(value)) return "360p";

    return value || "Desconocida";
}

function getMatchScore(result, movie) {
    const resultTitle = normalizeText(result?.title);
    const titles = [
        movie?.title,
        movie?.original_title,
    ]
        .map(normalizeText)
        .filter(Boolean);

    if (!resultTitle || !titles.length) return 0;

    const titleMatch = titles.some(title =>
        resultTitle === title ||
        resultTitle.startsWith(`${title} `)
    );

    if (!titleMatch) return 0;

    const movieYear = getYear(movie?.release_date);
    const resultYear = getYear(result?.release_date);

    if (movieYear && resultYear && movieYear !== resultYear) {
        return 0;
    }

    return movieYear && resultYear ? 100 : 80;
}

async function searchLaMovie(title, signal, request) {
    const url = new URL(SEARCH_URL);

    url.searchParams.set("postType", "any");
    url.searchParams.set("q", title);
    url.searchParams.set("postsPerPage", "20");

    const response = await request(url.toString(), {
        timeoutMs: TIMEOUT_MS,
        maxBytes: MAX_SEARCH_BYTES,
        maxRedirects: 0,
        redirect: "manual",
        signal,
        headers: {
            Accept: "application/json",
        },
    });

    if (response.statusCode !== 200) {
        return [];
    }

    try {
        const data = JSON.parse(response.body);
        return Array.isArray(data?.data?.posts) ? data.data.posts : [];
    } catch {
        return [];
    }
}

async function getPlayerEmbeds(postId, signal, request) {
    const url = new URL(PLAYER_URL);

    url.searchParams.set("postId", String(postId));
    url.searchParams.set("demo", "0");

    const response = await request(url.toString(), {
        timeoutMs: TIMEOUT_MS,
        maxBytes: MAX_PLAYER_BYTES,
        maxRedirects: 0,
        redirect: "manual",
        signal,
        headers: {
            Accept: "application/json",
        },
    });

    if (response.statusCode !== 200) {
        return [];
    }

    let data;

    try {
        data = JSON.parse(response.body);
    } catch {
        return [];
    }

    const embeds = data?.data?.embeds;

    return Array.isArray(embeds) ? embeds : [];
}

export function createLaMoviePlugin({
    getDetails = getMovieDetails,
    request = requestText,
} = {}) {
    return {
        id: "lamovie",
        name: "LaMovie",
        version: "1.0.0",
        enabled: true,
        timeoutMs: 25000,

        async searchMovie({ tmdbId, signal }) {
            checkAbort(signal);

            const normalizedId = String(tmdbId ?? "");

            if (!/^\d+$/.test(normalizedId)) {
                throw createError("INVALID_TMDB_ID");
            }

            const movie = await getDetails(normalizedId);

            checkAbort(signal);

            if (!movie?.title || !movie?.release_date) {
                return [];
            }

            const searchTitles = [
                movie.title,
                movie.original_title,
            ].filter(Boolean);

            const uniqueTitles = [
                ...new Set(searchTitles.map(title => title.trim())),
            ];

            const resultsById = new Map();

            for (const title of uniqueTitles) {
                checkAbort(signal);

                const results = await searchLaMovie(
                    title,
                    signal,
                    request
                );

                for (const result of results) {
                    if (result?._id) {
                        resultsById.set(String(result._id), result);
                    }
                }
            }

            const candidates = [...resultsById.values()]
                .map(result => ({
                    result,
                    score: getMatchScore(result, movie),
                }))
                .filter(candidate => candidate.score >= 80)
                .sort((a, b) => b.score - a.score);

            if (!candidates.length) {
                return [];
            }

            const bestScore = candidates[0].score;

            const bestCandidates = candidates.filter(
                candidate => candidate.score === bestScore
            );

            // No elegimos arbitrariamente entre varias películas
            // con el mismo nivel de coincidencia.
            if (bestCandidates.length !== 1) {
                return [];
            }

            checkAbort(signal);

            const embeds = await getPlayerEmbeds(
                bestCandidates[0].result._id,
                signal,
                request
            );
            console.log("[LAMOVIE] Embeds originales:", embeds);

            checkAbort(signal);

            const sources = [];
            const seen = new Set();

            for (const embed of embeds) {
                const embedUrl = String(embed?.url ?? "").trim();

                if (!isValidVimeosEmbed(embedUrl)) {
                    continue;
                }

                const language = normalizeLanguage(embed);

                // LaMovie solo debe ofrecer audio en español.
                if (!["Latino", "Castellano"].includes(language)) {
                    continue;
                }

                if (seen.has(embedUrl)) {
                    continue;
                }

                seen.add(embedUrl);

                sources.push({
                    url: embedUrl,
                    provider: "LaMovie",
                    server: "Vimeos",
                    quality: normalizeQuality(embed),
                    language,
                    format: "resolver",
                    deliveryType: "resolver",
                    requiresProxy: true,
                    resolverId: "vimeos",
                    resolverProvider: "LaMovie",
                });
            }

            return sources;
        },
    };
}

export const laMoviePlugin = createLaMoviePlugin();
