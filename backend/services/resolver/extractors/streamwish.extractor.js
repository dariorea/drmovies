
import {
    requestText,
} from "../resolver-client.service.js";

import {
    unpack,
} from "../packer-unpack.service.js";

import {
    resolveVsembedPage,
} from "../vsembed-tracking.service.js";

const UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";




const WISH_MIRRORS = [
    "vibuxer.com",
    "iplayerhls.com",
    "playerwish.com",
    "embedwish.com",
];

const VIDHIDE_MIRRORS = [
    "callistanise.com",
    "morencius.com",
    "smoothpre.com",
];

const MIRROR_HOSTS = new Set([
    ...WISH_MIRRORS,
    ...VIDHIDE_MIRRORS,
]);

const WISH_HOSTS = new Set([
    "streamwish.to",
    ...WISH_MIRRORS,
]);

const VIDHIDE_HOSTS = new Set([
    "vidhide.com",
    ...VIDHIDE_MIRRORS,
]);

const SUPPORTED_HOSTS = new Set([
    ...WISH_HOSTS,
    ...VIDHIDE_HOSTS,
]);

const MAX_TRIES = 4;
const PAGE_MS = 5000;
const PROBE_MS = 4000;
const MAX_REDIRECTS = 3;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_PLAYLIST_BYTES = 128 * 1024;

const GATE =
    /Page is loading, please wait|<title>Loading\.\.\.<\/title>|captcha|verify you are human|checking your browser/i;

    const DEAD =
    /Not Found|File was deleted|is no longer available/i;

const REDIRECT_CODES = new Set([
    301,
    302,
    303,
    307,
    308,
]);

const REFUSED = "refused";
const FAILING = "failing";

function hostname(value) {
    try {
        return new URL(value).hostname
            .toLowerCase()
            .replace(/^www\./, "");
    } catch {
        return "";
    }
}
function isSupportedHost(value) {
    return SUPPORTED_HOSTS.has(hostname(value));
}

function isVidHideHost(value) {
    return VIDHIDE_HOSTS.has(hostname(value));
}
function inFamily(value, originalHost = null) {
    const host = hostname(value);

    if (!host) return false;

    return (
        host === originalHost ||
        MIRROR_HOSTS.has(host)
    );
}

function isValidHttpUrl(value) {
    try {
        const url = new URL(value);

        return (
            ["http:", "https:"].includes(url.protocol) &&
            !url.username &&
            !url.password &&
            !url.port
        );
    } catch {
        return false;
    }
}

function idOf(value) {
    try {
        const segments = new URL(value).pathname
            .split("/")
            .filter(Boolean);

        const last = segments.pop() || "";

        return last.replace(/\.html?$/i, "") || null;
    } catch {
        return null;
    }
}

function candidates(value) {
    const id = idOf(value);

    if (!id) return [value];

    const isVidHide = isVidHideHost(value);
    const mirrors = isVidHide
        ? VIDHIDE_MIRRORS
        : WISH_MIRRORS;

    const own = hostname(value);

    const alternatives = mirrors
        .filter((host) => host !== own)
        .map((host) =>
            `https://${host}/${isVidHide ? "v" : "e"}/${encodeURIComponent(id)}`
        );

    const result =
        isVidHide && !mirrors.includes(own)
            ? [...alternatives, value]
            : [value, ...alternatives];

    return result.slice(0, MAX_TRIES);
}

function extractPackedScript(html) {
    if (typeof html !== "string") return null;

    const match = html.match(
        /<script\b[^>]*>([\s\S]*?p,a,c,k,e,d[\s\S]*?)<\/script>/i
    );

    return match?.[1] || null;
}


function playerLinks(unpacked, pageUrl = "https://streamwish.to/") {
    const result = [];

    function add(raw) {
        if (!raw) return;

        try {
            const normalized = String(raw)
                .replaceAll("\\/", "/")
                .replace(/&amp;/g, "&");

            const url = new URL(normalized, pageUrl);

            if (
                url.protocol !== "https:" ||
                !url.hostname ||
                result.includes(url.href)
            ) {
                return;
            }

            result.push(url.href);
        } catch {
            // Ignoramos URLs malformadas.
        }
    }

    // Extraemos hls4, hls3 y hls2, con o sin comillas en las claves.
    const hlsPattern =
        /["']?\b(?:hls4|hls3|hls2)\b["']?\s*:\s*["']([^"']+)["']/gi;

    for (const match of unpacked.matchAll(hlsPattern)) {
        add(match[1]);
    }

    // También soportamos la propiedad file cuando contiene un M3U8.
    const filePattern =
        /["']?\bfile\b["']?\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i;

    const fileMatch = unpacked.match(filePattern);

    if (fileMatch) {
        add(fileMatch[1]);
    }

    return result;
}


async function fetchPage(value, referer, signal, request = requestText) {
    let currentUrl = value;
    const originalHost = hostname(value);

    for (
        let redirectCount = 0;
        redirectCount <= MAX_REDIRECTS;
        redirectCount++
    ) {
        if (signal?.aborted) {
            const error = new Error("Resolución cancelada");
            error.code = "RESOLVER_ABORTED";
            throw error;
        }

        const response = await request(currentUrl, {
            timeoutMs: PAGE_MS,
            maxBytes: MAX_PAGE_BYTES,
            redirect: "manual",
            signal,
            headers: {
                "User-Agent": UA,
                ...(referer ? { Referer: referer } : {}),
            },
        });

        if (!REDIRECT_CODES.has(response.statusCode)) {
            return {
                ...response,
                url: currentUrl,
            };
        }

        const location = response.headers.location;

        if (!location || redirectCount === MAX_REDIRECTS) {
            return null;
        }

        let nextUrl;

        try {
            nextUrl = new URL(location, currentUrl).toString();
        } catch {
            return null;
        }

        // Solo aceptamos el dominio original o mirrors explícitos.
        if (!inFamily(nextUrl, originalHost)) {
            return {
                moved: true,
                redirectUrl: nextUrl,
                statusCode: response.statusCode,
            };
        }

        currentUrl = nextUrl;
    }

    return null;
}

function isImageResourceUrl(rawUrl, baseUrl) {
    try {
        const url = new URL(rawUrl, baseUrl);
        const hostname = url.hostname.toLowerCase();
        const pathname = url.pathname.toLowerCase();

        // TikTok CDN utilizado por las playlists publicitarias detectadas.
        if (
            /(^|\.)tiktokcdn\.com$/.test(hostname) &&
            (
                pathname.includes("/ad-site-") ||
                pathname.includes(".image")
            )
        ) {
            return true;
        }

        // Otros recursos que claramente son imágenes.
        return /\.(?:avif|gif|jpe?g|png|webp|bmp)(?:$|\/)/i.test(pathname);
    } catch {
        return true;
    }
}

function hasPlayableHlsContent(body, playlistUrl) {
    if (typeof body !== "string") return false;

    const lines = body
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    if (!lines.length || lines[0] !== "#EXTM3U") {
        return false;
    }

    let expectsVariant = false;
    let expectsSegment = false;

    for (const line of lines) {
        if (line.startsWith("#EXT-X-STREAM-INF:")) {
            expectsVariant = true;
            continue;
        }

        if (line.startsWith("#EXTINF:")) {
            expectsSegment = true;
            continue;
        }

        if (line.startsWith("#")) {
            continue;
        }

        // Una URI solo cuenta si corresponde a una variante
        // o a un segmento y no es una imagen publicitaria.
        if (expectsVariant || expectsSegment) {
            if (!isImageResourceUrl(line, playlistUrl)) {
                return true;
            }

            expectsVariant = false;
            expectsSegment = false;
        }
    }

    return false;
}

async function askPlaylist(value, referer, signal, request = requestText) {
    try {
        const response = await request(value, {
            timeoutMs: PROBE_MS,
            maxBytes: MAX_PLAYLIST_BYTES,
            signal,
            headers: {
                "User-Agent": UA,
                Referer: referer,
            },
        });

        if (response.statusCode >= 500) return FAILING;
        if (response.statusCode >= 400) return REFUSED;

        if (response.statusCode < 200 || response.statusCode >= 300) {
            return false;
        }

        return hasPlayableHlsContent(response.body, value);
    } catch (error) {
        if (error?.code === "RESOLVER_ABORTED" || signal?.aborted) {
            throw error;
        }

        return false;
    }
}

async function probeMasters(urls, referer, signal, request = requestText) {
    const results = await Promise.all(
        urls.map((url) =>
            askPlaylist(url, referer, signal, request).catch((error) => {
                if (
                    error?.code === "RESOLVER_ABORTED" ||
                    signal?.aborted
                ) {
                    throw error;
                }

                return false;
            })
        )
    );

    const firstWorking = results.findIndex(
        (result) => result === true
    );

    const ordered = urls
        .map((url, index) => ({
            url,
            index,
            result: results[index],
        }))
        .sort((a, b) => {
            const score = (item) => {
                if (item.result === true) return 0;
                if (item.result === false) return 2;
                return 3;
            };

            return score(a) - score(b) || a.index - b.index;
        })
        .map((item) => item.url);

        const allRefused = results.every(
            (result) => result === REFUSED || result === FAILING
        );
        
        const failing = results.some(
            (result) => result === FAILING
        );

    return {
        urls: ordered,
        hasWorking: firstWorking !== -1,
        refused: allRefused,
        failing,
    };
}

async function tryPage(value, signal, request = requestText, unpacker = unpack,) {
    try {
        const response = await fetchPage(value, undefined, signal, request);
        if (!response) return null;
        if (response.moved) {
            const vsembed = await resolveVsembedPage(response.redirectUrl, {
                signal,
                request,
            });
            return vsembed?.streams?.length ? vsembed : "moved";
        }

        const html = response.body;
        const pageUrl = response.url;

        if (response.statusCode === 403 || response.statusCode === 429) {
            return "blocked";
        }

        if (response.statusCode >= 500) {
            return "failing";
        }

        if (response.statusCode !== 200) {
            return null;
        }

        if (GATE.test(html)) return "blocked";

        if (DEAD.test(html) && !/p,a,c,k,e,d/i.test(html)) {
            return "dead";
        }

        const packed = extractPackedScript(html);

        if (!packed) return null;

        let unpacked;

        try {
            unpacked = String(unpacker(packed) || "");
        } catch {
            return null;
        }

        const found = playerLinks(unpacked, pageUrl);

        if (!found.length) return null;

        const probe = await probeMasters(found, pageUrl, signal, request);

        if (probe.refused) {
            return probe.failing ? "failing" : "broken";
        }

        if (!probe.hasWorking) {
            return null;
        }

        const server = isVidHideHost(value)
        ? "vidhide"
        : "streamwish";

        return {
            streams: probe.urls.map((url) => ({
                url,
                kind: "hls",
                quality: "Desconocida",
                lang: "Desconocido",
                server,
                referer: pageUrl,
            })),
        };
    } catch (error) {
        if (
            error?.code === "RESOLVER_ABORTED" ||
            signal?.aborted
        ) {
            throw error;
        }

        if (
            error?.code === "BLOCKED_RESOLVER_HOST" ||
            error?.code === "BLOCKED_RESOLVER_IP"
        ) {
            return "blocked";
        }

        if (error?.code === "RESOLVER_TIMEOUT") {
            return "failing";
        }

        return null;
    }
}

async function resolve(
    value,
    {
        signal,
        request = requestText,
        unpacker = unpack,
    } = {},
) {
    if (signal?.aborted) {
        const error = new Error("Resolución cancelada");
        error.code = "RESOLVER_ABORTED";
        throw error;
    }

    if (
        typeof value !== "string" ||
        !isValidHttpUrl(value) ||
        !isSupportedHost(value) ||
        !idOf(value)
    ) {
        return {
            streams: [],
            error: "invalid_url",
        };
    }

    let dead = 0;
    let moved = false;
    let blocked = false;
    let broken = false;
    let failing = false;
    let unknown = false;

    for (const page of candidates(value)) {
        if (signal?.aborted) {
            const error = new Error("Resolución cancelada");
            error.code = "RESOLVER_ABORTED";
            throw error;
        }

        if (
            moved &&
            /^(?:vibuxer|playerwish|embedwish)\.com$/i.test(hostname(page))
        ) {
            continue;
        }

        const result = await tryPage(
            page,
            signal,
            request,
            unpacker,
        );

        if (result === "moved") {
            moved = true;
            continue;
        }

        if (result === "dead") {
            dead++;
            continue;
        }

        if (result === "blocked") {
            blocked = true;
            continue;
        }

        if (result === "broken") {
            broken = true;
            continue;
        }

        if (result === "failing") {
            failing = true;
            continue;
        }

        if (result?.streams?.length) {
            return result;
        }

        unknown = true;
    }

    if (failing || broken || unknown || moved) {
        return {
            streams: [],
            error: "unavailable",
        };
    }

    if (blocked) {
        return {
            streams: [],
            error: "needs_browser",
        };
    }

    return {
        streams: [],
        error: dead > 0 ? "dead" : "unavailable",
    };
}

export const streamwishExtractor = {
    id: "streamwish",

    match(value) {
        return (
            typeof value === "string" &&
            isValidHttpUrl(value) &&
            isSupportedHost(value) &&
            Boolean(idOf(value))
        );
    },
    normalize(value) {
        return String(value || "").trim();
    },

    resolve,
};

export const streamwishInternals = {
    idOf,
    candidates,
    extractPackedScript,
    playerLinks,
    inFamily,
    probeMasters,
    tryPage,
    resolve,
};

