
import { requestText } from "../../services/resolver/resolver-client.service.js";
import { getMovieDetails } from "../../services/tmdb.service.js";

const SITE = "https://wv3.cuevana3.eu";

const TIMEOUT_MS = 10000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;

const ALLOWED_EMBEDS = {
    streamwish: new Set([
        "streamwish.to",
        "vibuxer.com",
        "iplayerhls.com",
        "playerwish.com",
        "embedwish.com",
    ]),
    vidhide: new Set([
        "vidhide.com",
        "callistanise.com",
        "morencius.com",
        "smoothpre.com",
    ]),
};

function createError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function checkAbort(signal) {
    if (signal?.aborted) {
        throw createError("CUEVANAPRO_ABORTED");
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

function normalizeLanguage(value) {
    const language = normalizeText(value).replace(/\s/g, "");

    if (["latino", "lat", "latam", "es419"].includes(language)) {
        return "Latino";
    }

    if ([
        "spanish",
        "castellano",
        "espanol",
        "esp",
        "es",
    ].includes(language)) {
        return "Español";
    }

    if (["english", "ingles", "en"].includes(language)) {
        return "Inglés";
    }

    if (["japanese", "japones", "ja"].includes(language)) {
        return "Japonés";
    }

    return "Desconocido";
}

function getMatchScore(card, movie) {
    const cardTitle = normalizeText(card?.title);

    const titles = [
        movie?.title,
        movie?.original_title,
    ]
        .map(normalizeText)
        .filter(Boolean);

    if (!cardTitle || !titles.length) return 0;

    const matches = titles.some(title =>
        cardTitle === title ||
        cardTitle.startsWith(`${title} `)
    );

    if (!matches) return 0;

    const movieYear = getYear(movie?.release_date);
    const cardYear = Number(card?.year) || null;

    if (movieYear && cardYear && movieYear !== cardYear) {
        return 0;
    }

    return movieYear && cardYear ? 100 : 80;
}

function decodeHtml(value) {
    return String(value ?? "")
        .replace(/&amp;/g, "&")
        .replace(/&#0?39;|&#x27;/gi, "'")
        .replace(/&quot;|&#0?34;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#(\d{1,7});/g, (_, n) => {
            const code = Number(n);
            return code > 0 && code <= 0x10ffff
                ? String.fromCodePoint(code)
                : _;
        });
}


function parseCards(html) {
    const page = parseNextData(html);
    const movies = page?.movies;

    if (Array.isArray(movies)) {
        const cards = [];
        const seen = new Set();

        for (const movie of movies) {
            const tmdbId = String(movie?.TMDbId ?? "");
            const slug =
                movie?.slug?.name ||
                String(movie?.url?.slug ?? "").split("/").pop();

            if (!/^\d+$/.test(tmdbId) || !slug || seen.has(slug)) {
                continue;
            }

            seen.add(slug);

            cards.push({
                tmdbId,
                slug,
                title: String(movie?.titles?.name ?? ""),
                year: getYear(movie?.release_date),
            });
        }

        if (cards.length) return cards;
    }

    // Alternativa: tarjetas HTML tradicionales.
    const cards = [];
    const seen = new Set();

    for (const chunk of String(html ?? "").split('<li class="TPostMv"').slice(1)) {
        const href = /href="\/ver-(pelicula|serie)\/([^"\/?#]+)"/i.exec(chunk);
        const title = /<span class="Title block">([\s\S]*?)<\/span>/i.exec(chunk);

        if (!href || !title || href[1] !== "pelicula") {
            continue;
        }

        const slug = href[2];

        if (seen.has(slug)) continue;
        seen.add(slug);

        const yearMatch =
            /<span class="Year">\s*(\d{4})/i.exec(chunk) ||
            /class="Date[^"]*">\s*(\d{4})/i.exec(chunk);

        cards.push({
            tmdbId: null,
            slug,
            title: decodeHtml(title[1].replace(/<[^>]+>/g, " "))
                .replace(/\s+/g, " ")
                .trim(),
            year: yearMatch ? Number(yearMatch[1]) : null,
        });
    }

    return cards;
}


function parseNextData(html) {
    const match = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(
        String(html ?? "")
    );

    if (!match) return null;

    try {
        return JSON.parse(match[1])?.props?.pageProps ?? null;
    } catch {
        return null;
    }
}

function parseServers(html) {
    const page = parseNextData(html);
    const videos = page?.thisMovie?.videos;

    if (!videos || typeof videos !== "object") {
        return [];
    }

    const servers = [];

    for (const [language, entries] of Object.entries(videos)) {
        if (!Array.isArray(entries)) continue;

        for (const entry of entries) {
            if (!entry || typeof entry.result !== "string") continue;

            servers.push({
                language,
                host: String(entry.cyberlocker ?? ""),
                playerUrl: entry.result,
                quality: String(entry.quality ?? "Desconocida"),
            });
        }
    }

    return servers;
}

function parsePlayer(html) {
    const match = /var\s+url\s*=\s*(['"])(.*?)\1/i.exec(
        String(html ?? "")
    );

    if (!match) return null;

    return decodeHtml(match[2]).trim();
}

function normalizeEmbed(value) {
    try {
        const url = new URL(value);

        if (
            url.protocol !== "https:" ||
            url.username ||
            url.password ||
            url.port ||
            url.search ||
            url.hash
        ) {
            return null;
        }

        const host = url.hostname.toLowerCase();

        if (
            ALLOWED_EMBEDS.streamwish.has(host) &&
            /^\/e\/[a-zA-Z0-9_-]+\/?$/i.test(url.pathname)
        ) {
            return {
                url: url.href,
                resolverId: "streamwish",
                server: "StreamWish",
            };
        }

        if (
            ALLOWED_EMBEDS.vidhide.has(host) &&
            /^\/v\/[a-zA-Z0-9_-]+\/?$/i.test(url.pathname)
        ) {
            return {
                url: url.href,
                resolverId: "streamwish",
                server: "VidHide",
            };
        }

        return null;
    } catch {
        return null;
    }
}

async function requestPage(url, signal, request, referer = `${SITE}/`) {
    const response = await request(url, {
        timeoutMs: TIMEOUT_MS,
        maxBytes: MAX_PAGE_BYTES,
        maxRedirects: 0,
        redirect: "manual",
        signal,
        headers: {
            Accept: "text/html,application/xhtml+xml",
            "Accept-Language": "es-MX,es;q=0.9",
            Referer: referer,
        },
    });

    if (response.statusCode !== 200) {
        return null;
    }

    return response.body;
}

async function searchCuevana(title, signal, request) {
    const url = new URL("/search", SITE);
    url.searchParams.set("q", title);

    const html = await requestPage(
        url.toString(),
        signal,
        request
    );

    return html ? parseCards(html) : [];
}

export function createCuevanaProPlugin({
    getDetails = getMovieDetails,
    request = requestText,
} = {}) {
    return {
        id: "cuevanapro",
        name: "Cuevana Pro",
        version: "1.0.0",
        enabled: true,
        timeoutMs: 30000,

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

            const titles = [
                ...new Set([
                    movie.title,
                    movie.original_title,
                ].filter(Boolean).map(title => title.trim())),
            ];

            const cardsBySlug = new Map();

            for (const title of titles) {
                checkAbort(signal);

                const cards = await searchCuevana(
                    title,
                    signal,
                    request
                );

                for (const card of cards) {
                    cardsBySlug.set(card.slug, card);
                }
            }

            const allCards = [...cardsBySlug.values()];

const exactMatches = allCards.filter(
    card => card.tmdbId === normalizedId
);

const candidates = exactMatches.length
    ? exactMatches.map(card => ({
        card,
        score: 1000,
    }))
    : allCards
        .map(card => ({
            card,
            score: getMatchScore(card, movie),
        }))
        .filter(item => item.score >= 80)
        .sort((a, b) => b.score - a.score);

            if (!candidates.length) return [];

            const bestScore = candidates[0].score;
            const best = candidates.filter(
                item => item.score === bestScore
            );

            if (best.length !== 1) return [];

            checkAbort(signal);

            const movieUrl = new URL(
                `/ver-pelicula/${best[0].card.slug}`,
                SITE
            ).toString();

            const movieHtml = await requestPage(
                movieUrl,
                signal,
                request
            );

            if (!movieHtml) return [];

            checkAbort(signal);

            const servers = parseServers(movieHtml);
            console.log("[CUEVANA SERVERS DETECTED]", servers);
            const sources = [];
            const seen = new Set();

            for (const server of servers) {
                checkAbort(signal);

                const language = normalizeLanguage(server.language);

                if (!["Latino", "Español"].includes(language)) {
                    continue;
                }

                let playerUrl;

                try {
                    playerUrl = new URL(server.playerUrl, SITE);

                    if (
                        playerUrl.protocol !== "https:" ||
                        playerUrl.hostname !== "player.cuevana3.eu" ||
                        playerUrl.username ||
                        playerUrl.password ||
                        playerUrl.port
                    ) {
                        continue;
                    }
                } catch {
                    continue;
                }

                const playerHtml = await requestPage(
                    playerUrl.href,
                    signal,
                    request,
                    movieUrl
                );

                if (!playerHtml) continue;

                checkAbort(signal);

                const rawEmbed = parsePlayer(playerHtml);
                console.log("[CUEVANA PLAYER EMBED]", {
                    language,
                    quality: server.quality,
                    host: server.host,
                    playerUrl: playerUrl.href,
                    rawEmbed,
                });
                if (!rawEmbed) continue;

                const embed = normalizeEmbed(rawEmbed);
                if (!embed || seen.has(embed.url)) continue;

                seen.add(embed.url);

                sources.push({
                    url: embed.url,
                    provider: "Cuevana Pro",
                    server: embed.server,
                    quality: server.quality,
                    language,
                    format: "resolver",
                    deliveryType: "resolver",
                    requiresProxy: true,
                    resolverId: embed.resolverId,
                    resolverProvider: "Cuevana Pro",
                });
            }

            return sources;
        },
    };
}

export const cuevanaProPlugin = createCuevanaProPlugin();

