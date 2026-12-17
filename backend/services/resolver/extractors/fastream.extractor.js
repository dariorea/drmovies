import { requestText } from "../resolver-client.service.js";
import { unpack } from "../packer-unpack.service.js";
import { FASTREAM_HOSTS } from "../resolver-hosts.constants.js";

const FASTREAM_ORIGIN = "https://fastream.to/";
const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

const PAGE_TIMEOUT_MS = 8000;
const MANIFEST_TIMEOUT_MS = 8000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 192 * 1024;
const MAX_PACKED_SCRIPTS = 20;
const MAX_REDIRECTS = 3;

const MAX_EMBED_PATH_LENGTH = 512;

function createError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function isAbort(error, signal) {
    return (
        error?.code === "RESOLVER_ABORTED" ||
        signal?.aborted
    );
}

function normalizeHostname(hostname) {
    return String(hostname ?? "")
        .toLowerCase()
        .replace(/\.$/, "")
        .replace(/^www\./, "");
}

function isValidEmbedUrl(value) {
    try {
        const url = new URL(value);

        return (
            url.protocol === "https:" &&
            FASTREAM_HOSTS.has(normalizeHostname(url.hostname)) &&
            !url.username &&
            !url.password &&
            !url.port &&
            url.pathname.length > 1 &&
            url.pathname.length <= MAX_EMBED_PATH_LENGTH &&
            url.search.length <= 2048 &&
            !url.hash
        );
    } catch {
        return false;
    }
}

function normalizeParentReferer(value) {
    if (typeof value !== "string" || !value.trim()) {
        return FASTREAM_ORIGIN;
    }

    try {
        const url = new URL(value.trim());

        if (
            !["http:", "https:"].includes(url.protocol) ||
            url.username ||
            url.password
        ) {
            return FASTREAM_ORIGIN;
        }

        return url.toString();
    } catch {
        return FASTREAM_ORIGIN;
    }
}

function extractPackedScripts(html) {
    if (typeof html !== "string") return [];

    const scripts = [];
    const pattern = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;

    for (const match of html.matchAll(pattern)) {
        const script = match[1];

        if (
            /function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*d/i.test(script) &&
            /\.split\s*\(\s*['"]\|['"]\s*\)/i.test(script)
        ) {
            scripts.push(script);

            if (scripts.length >= MAX_PACKED_SCRIPTS) break;
        }
    }

    return scripts;
}

function decodeScriptValue(value) {
    return String(value ?? "")
        .trim()
        .replaceAll("\\/", "/")
        .replace(/\\u0026/gi, "&")
        .replace(/\\x26/gi, "&")
        .replace(/&amp;/gi, "&")
        .replace(/\\u003d/gi, "=")
        .replace(/\\x3d/gi, "=");
}

function isValidManifestUrl(value) {
    try {
        const url = new URL(value);

        return (
            url.protocol === "https:" &&
            !url.username &&
            !url.password &&
            !url.port &&
            !url.hash &&
            /\.m3u8$/i.test(url.pathname) &&
            url.toString().length <= 4096
        );
    } catch {
        return false;
    }
}

function extractManifestUrl(source) {
    if (typeof source !== "string") return null;

    const pattern = /\bfile\s*:\s*(["'])([\s\S]*?)\1/gi;

    for (const match of source.matchAll(pattern)) {
        const candidate = decodeScriptValue(match[2]);

        if (!/\.m3u8(?:\?|$)/i.test(candidate)) continue;
        if (!isValidManifestUrl(candidate)) continue;

        return new URL(candidate).toString();
    }

    return null;
}

function isAccessChallenge(html) {
    if (typeof html !== "string") return false;

    return (
        /<title>\s*(?:just a moment|attention required|access denied)/i.test(html) ||
        /verify you are human|checking your browser|cf-chl-/i.test(html)
    );
}

async function fetchEmbedPage(
    value,
    { signal, request, referer }
) {
    const response = await request(value, {
        timeoutMs: PAGE_TIMEOUT_MS,
        maxBytes: MAX_PAGE_BYTES,
        maxRedirects: MAX_REDIRECTS,
        redirect: "follow",
        signal,
        headers: {
            "User-Agent": USER_AGENT,
            Accept: "text/html,application/xhtml+xml",
            Referer: normalizeParentReferer(referer),
        },
    });

    if (response.statusCode === 403 || response.statusCode === 429) {
        return { error: "blocked" };
    }

    if (response.statusCode !== 200) {
        return { error: "unavailable" };
    }

    if (isAccessChallenge(response.body)) {
        return { error: "challenge_required" };
    }

    return {
        html: String(response.body ?? ""),
        url: response.url || value,
    };
}

async function verifyManifest(
    manifestUrl,
    { signal, request }
) {
    const response = await request(manifestUrl, {
        timeoutMs: MANIFEST_TIMEOUT_MS,
        maxBytes: MAX_MANIFEST_BYTES,
        maxRedirects: 2,
        redirect: "follow",
        signal,
        headers: {
            "User-Agent": USER_AGENT,
            Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, */*",
            Referer: FASTREAM_ORIGIN,
        },
    });

    if (response.statusCode === 403 || response.statusCode === 429) {
        return { valid: false, error: "blocked" };
    }

    if (response.statusCode !== 200) {
        return { valid: false, error: "unavailable" };
    }

    const body = String(response.body ?? "");

    if (!/#EXTM3U/.test(body.slice(0, 512))) {
        return { valid: false, error: "invalid_manifest" };
    }

    return {
        valid: true,
        body,
    };
}

function detectQuality(manifest) {
    const heights = [...String(manifest ?? "").matchAll(/RESOLUTION=\d+x(\d+)/gi)]
        .map(match => Number(match[1]))
        .filter(Number.isInteger);

    if (!heights.length) return "Auto";

    const height = Math.max(...heights);

    if (height >= 2000) return "2160p";
    if (height >= 1000) return "1080p";
    if (height >= 700) return "720p";
    if (height >= 450) return "480p";
    if (height >= 300) return "360p";

    return "Auto";
}

async function resolve(
    value,
    {
        signal,
        referer = null,
        request = requestText,
        unpacker = unpack,
    } = {}
) {
    if (signal?.aborted) {
        throw createError("RESOLVER_ABORTED");
    }

    if (!isValidEmbedUrl(value)) {
        return {
            streams: [],
            error: "invalid_url",
        };
    }

    try {
        const page = await fetchEmbedPage(value, {
            signal,
            request,
            referer,
        });

        if (page.error) {
            return {
                streams: [],
                error: page.error,
            };
        }

        const sourcesToInspect = [page.html];
        const packedScripts = extractPackedScripts(page.html);

        for (const script of packedScripts) {
            if (signal?.aborted) {
                throw createError("RESOLVER_ABORTED");
            }

            try {
                const unpacked = String(unpacker(script) || "");

                if (unpacked) sourcesToInspect.unshift(unpacked);
            } catch {
                // Algunos players incluyen scripts empaquetados secundarios.
            }
        }

        let manifestUrl = null;

        for (const source of sourcesToInspect) {
            manifestUrl = extractManifestUrl(source);
            if (manifestUrl) break;
        }

        if (!manifestUrl) {
            return {
                streams: [],
                error: packedScripts.length ? "unsupported_manifest" : "unsupported_player",
            };
        }

        if (signal?.aborted) {
            throw createError("RESOLVER_ABORTED");
        }

        const verification = await verifyManifest(manifestUrl, {
            signal,
            request,
        });

        if (!verification.valid) {
            return {
                streams: [],
                error: verification.error,
            };
        }

        return {
            streams: [{
                url: manifestUrl,
                kind: "hls",
                quality: detectQuality(verification.body),
                lang: "Desconocido",
                server: "Fastream",
                referer: FASTREAM_ORIGIN,
                headers: [
                    {
                        name: "User-Agent",
                        value: USER_AGENT,
                    },
                    {
                        name: "Referer",
                        value: FASTREAM_ORIGIN,
                    },
                ],
            }],
            error: null,
        };
    } catch (error) {
        if (isAbort(error, signal)) {
            throw error;
        }

        if (
            error?.code === "BLOCKED_RESOLVER_HOST" ||
            error?.code === "BLOCKED_RESOLVER_IP"
        ) {
            return {
                streams: [],
                error: "blocked",
            };
        }

        return {
            streams: [],
            error: "unavailable",
        };
    }
}

export const fastreamExtractor = {
    id: "fastream",

    match(value) {
        return (
            typeof value === "string" &&
            isValidEmbedUrl(value.trim())
        );
    },

    normalize(value) {
        return String(value || "").trim();
    },

    resolve,
};

export const fastreamInternals = {
    FASTREAM_HOSTS,
    FASTREAM_ORIGIN,
    MAX_EMBED_PATH_LENGTH,
    isValidEmbedUrl,
    extractPackedScripts,
    extractManifestUrl,
    isAccessChallenge,
    verifyManifest,
    detectQuality,
    resolve,
};

export { resolve as resolveFastream };
