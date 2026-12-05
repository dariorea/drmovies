
import { requestBuffer } from "../../services/resolver/resolver-client.service.js";
import { getMovieExternalIds } from "../../services/tmdb.service.js";

const HOST = "hd.plavio.site";

const SOURCES = [
    "HDHub",
    "MovieBox",
    "9xflix",
    "Vidy",
    "Cinezo",
    "Vidzee",
    "VixSrc",
    "LiveTV",
];

const CONFIG = {
    sources: SOURCES,
    q: ["2160p", "1080p", "720p", "480p"],
    lang: [
        "English", "Hindi", "Urdu", "Tamil", "Telugu",
        "Arabic", "Punjabi", "Malayalam", "Kannada",
        "Bengali", "Marathi", "Spanish", "French",
    ],
    cat: [
        "Hollywood", "Bollywood", "Anime", "South Indian",
        "Punjabi", "Pakistani", "Korean", "Chinese", "Turkish",
    ],
    tvregion: ["US", "UK", "CA", "AU", "NZ"],
    sort: "desc",
};

const REQUEST_HEADERS = {
    "User-Agent": "Mozilla/5.0",
    Referer: "https://hd.plavio.site/",
    Accept: "application/json",
};

function getBaseUrl() {
    const encoded = Buffer
        .from(JSON.stringify(CONFIG))
        .toString("base64url");

    return `https://${HOST}/c/${encoded}`;
}

function getLanguage(title = "") {
    const value = title.toLowerCase();

    const languages = [
        ["Spanish", /\bspanish\b|\bespañol\b/],
        ["Latino", /\blatino\b|\blatam\b/],
        ["English", /\benglish\b/],
        ["Hindi", /\bhindi\b/],
        ["Portuguese", /\bportuguese\b|\bptbr\b|\bbrazilian\b/],
        ["French", /\bfrench\b/],
        ["Arabic", /\barabic\b/],
        ["Russian", /\brussian\b/],
        ["Turkish", /\bturkish\b/],
        ["Korean", /\bkorean\b/],
        ["Chinese", /\bchinese\b/],
        ["Japanese", /\bjapanese\b/],
        ["Tamil", /\btamil\b/],
        ["Telugu", /\btelugu\b/],
        ["Urdu", /\burdu\b/],
        ["Punjabi", /\bpunjabi\b/],
        ["Malayalam", /\bmalayalam\b/],
        ["Kannada", /\bkannada\b/],
        ["Bengali", /\bbengali\b/],
        ["Marathi", /\bmarathi\b/],
        ["Kurdish", /\bkurdish\b/],
    ];

    return languages.find(([, pattern]) => pattern.test(value))?.[0]
        ?? "Desconocido";
}

function getQuality(name = "", title = "") {
    const value = `${name} ${title}`;

    const matches = value.match(/\b(2160|1440|1080|720|480|360)p?\b/gi);

    if (!matches?.length) {
        return "Desconocida";
    }

    const quality = matches
        .map(item => Number.parseInt(item, 10))
        .filter(Number.isFinite)
        .sort((a, b) => b - a)[0];

    return quality ? `${quality}p` : "Desconocida";
}

function getProvider(name = "") {
    const match = SOURCES.find(source =>
        name.toLowerCase().includes(source.toLowerCase())
    );

    return match ?? "PlavioHD";
}

function getProviderTtl(url) {
    const parsed = new URL(url);
    const expires = parsed.searchParams.get("Expires");

    if (!expires || !/^\d+$/.test(expires)) {
        return 300;
    }

    const remaining = Number(expires) - Math.floor(Date.now() / 1000) - 30;

    if (remaining <= 0) {
        return 0;
    }

    return Math.min(remaining, 86400);
}

async function getImdbId(tmdbId, signal) {
    const normalizedId = String(tmdbId);

    if (/^tt\d+$/.test(normalizedId)) {
        return normalizedId;
    }

    if (!/^\d+$/.test(normalizedId)) {
        throw new Error("INVALID_TMDB_ID");
    }

    if (signal?.aborted) {
        throw new Error("Búsqueda cancelada");
    }

    const externalIds = await getMovieExternalIds(normalizedId);

    if (signal?.aborted) {
        throw new Error("Búsqueda cancelada");
    }

    if (
        typeof externalIds?.imdb_id !== "string" ||
        !/^tt\d+$/.test(externalIds.imdb_id)
    ) {
        throw new Error("PLAVIOHD_IMDB_ID_NOT_FOUND");
    }

    return externalIds.imdb_id;
}

async function fetchStreams(imdbId, signal) {
    const url =
        `${getBaseUrl()}/stream/movie/${encodeURIComponent(imdbId)}.json`;

    const response = await requestBuffer(url, {
        headers: REQUEST_HEADERS,
        timeoutMs: 20000,
        maxBytes: 5 * 1024 * 1024,
        signal,
    });

    if (response.statusCode !== 200) {
        throw new Error(`PLAVIOHD_HTTP_${response.statusCode}`);
    }

    let data;

    try {
        data = JSON.parse(response.body.toString("utf8"));
    } catch {
        throw new Error("PLAVIOHD_INVALID_JSON");
    }

    return Array.isArray(data.streams) ? data.streams : [];
}

async function resolveExtractor(extractorUrl, signal) {
    const response = await requestBuffer(extractorUrl, {
        headers: {
            "User-Agent": "Mozilla/5.0",
            Referer: "https://hd.plavio.site/",
            Accept: "*/*",
        },
        timeoutMs: 15000,
        maxBytes: 1024 * 1024,
        maxRedirects: 3,
        redirect: "manual",
        signal,
    });

    if (![301, 302, 303, 307, 308].includes(response.statusCode)) {
        return null;
    }

    const location = response.headers.location;

    if (typeof location !== "string" || !location.trim()) {
        return null;
    }

    let finalUrl;

    try {
        finalUrl = new URL(location, response.url);
    } catch {
        return null;
    }

    if (
        finalUrl.protocol !== "https:" ||
        finalUrl.username ||
        finalUrl.password ||
        finalUrl.port ||
        !/\.mp4$/i.test(finalUrl.pathname)
    ) {
        return null;
    }

    const providerTtl = getProviderTtl(finalUrl.toString());

    if (providerTtl <= 0) {
        return null;
    }

    return {
        url: finalUrl.toString(),
        providerTtl,
    };
}

export const plaviohdPlugin = {
    id: "plaviohd",
    name: "PlavioHD",
    version: "1.0.0",
    enabled: true,
    timeoutMs: 25000,

    async searchMovie({ tmdbId, signal }) {
        if (signal?.aborted) {
            throw new Error("Búsqueda cancelada");
        }

        const imdbId = await getImdbId(tmdbId, signal);
        const streams = await fetchStreams(imdbId, signal);

        const sources = [];

        for (const stream of streams) {
            if (signal?.aborted) {
                throw new Error("Búsqueda cancelada");
            }

            if (
                !stream ||
                typeof stream.url !== "string" ||
                stream.behaviorHints?.notWebReady === true
            ) {
                continue;
            }

            let extractor;

            try {
                extractor = await resolveExtractor(stream.url, signal);
            } catch (error) {
                if (signal?.aborted) {
                    throw error;
                }

                console.warn("[PLAVIOHD] Error resolviendo extractor:", {
                    name: stream.name,
                    error: error.message,
                });

                continue;
            }

            if (!extractor) {
                continue;
            }

            sources.push({
                url: extractor.url,
                quality: getQuality(stream.name, stream.title),
                language: getLanguage(stream.title),
                format: "mp4",
                provider: getProvider(stream.name),
                server: getProvider(stream.name),
                headers: {},
                requiresProxy: false,
                deliveryType: "file",
                providerTtl: extractor.providerTtl,
            });
        }

        console.log("[PLAVIOHD] Fuentes resueltas:", sources.length);

        return sources;
    },
};
