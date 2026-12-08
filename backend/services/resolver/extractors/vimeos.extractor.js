import { requestText } from "../resolver-client.service.js";
import { unpack } from "../packer-unpack.service.js";

const HOST = "vimeos.net";
const CDN_HOSTS = new Set([
    "p2.vimeos.zip",
    "p3.vimeos.zip",
]);
const UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

const PAGE_TIMEOUT = 8000;
const MANIFEST_TIMEOUT = 8000;

const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 128 * 1024;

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

function isValidEmbed(value) {
    try {
        const url = new URL(value);

        return (
            url.protocol === "https:" &&
            url.hostname === HOST &&
            !url.username &&
            !url.password &&
            !url.port &&
            /^\/embed-[a-zA-Z0-9]+\.html$/i.test(url.pathname)
        );
    } catch {
        return false;
    }
}
function isAccessChallenge(html) {
    if (typeof html !== "string") return false;

    return (
        /<form\b[^>]*id=["']playback["']/i.test(html) &&
        /name=["']pg_challenge["']/i.test(html) &&
        /name=["']pg_credential["']/i.test(html) &&
        /name=["']pg_context["']/i.test(html)
    );
}

function extractPackedScripts(html) {
    if (typeof html !== "string") return [];

    const scripts = [];
    const regex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;

    for (const match of html.matchAll(regex)) {
        const script = match[1];

        if (
            /function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*d/i.test(script) &&
            /\.split\s*\(\s*['"]\|['"]\s*\)/i.test(script)
        ) {
            scripts.push(script);
        }
    }

    return scripts;
}

function extractManifestUrl(source) {
    if (typeof source !== "string") return null;

    const normalized = source
        .replaceAll("\\/", "/")
        .replaceAll("&amp;", "&");

    const matches = [
        ...normalized.matchAll(
            /\bfile\s*:\s*["']([^"']+\.m3u8(?:\?[^"']*)?)["']/gi
        ),
    ];

    for (const match of matches) {
        try {
            const url = new URL(match[1]);

            if (
                url.protocol !== "https:" ||
                !CDN_HOSTS.has(url.hostname) ||
                url.username ||
                url.password ||
                url.port ||
                !/^\/hls2\/[a-z0-9_-]+\/[a-z0-9_-]+\/.+\/master\.m3u8$/i.test(
                    url.pathname
                )
            ) {
                continue;
            }

            // Los enlaces HLS de Vimeos son firmados.
            // No aceptamos manifiestos sin sus parámetros de autorización.
            const requiredParams = ["t", "s", "e", "v", "srv"];

            if (
                requiredParams.some(
                    (name) => !url.searchParams.get(name)
                )
            ) {
                continue;
            }

            return url.toString();
        } catch {
            // Ignoramos URLs malformadas.
        }
    }

    return null;
}

async function fetchEmbed(value, signal, request) {
    const response = await request(value, {
        timeoutMs: PAGE_TIMEOUT,
        maxBytes: MAX_PAGE_BYTES,
        maxRedirects: 0,
        redirect: "manual",
        signal,
        headers: {
            "User-Agent": UA,
            Accept: "text/html",
        },
    });

    if (response.statusCode === 403 || response.statusCode === 429) {
        return {
            error: "blocked",
        };
    }

    if (response.statusCode !== 200) {
        return {
            error: "unavailable",
        };
    }

    if (isAccessChallenge(response.body)) {
        return {
            error: "challenge_required",
        };
    }

    return {
        html: response.body,
        url: response.url || value,
    };}

async function verifyManifest(
    manifestUrl,
    embedUrl,
    signal,
    request
) {
    const response = await request(manifestUrl, {
        timeoutMs: MANIFEST_TIMEOUT,
        maxBytes: MAX_MANIFEST_BYTES,
        maxRedirects: 0,
        redirect: "manual",
        signal,
        headers: {
            "User-Agent": UA,
            Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, */*",
            Referer: embedUrl,
            Origin: `https://${HOST}`,
        },
    });

    if (response.statusCode === 403 || response.statusCode === 429) {
        return {
            error: "blocked",
        };
    }

    if (response.statusCode !== 200) {
        return {
            error: "unavailable",
        };
    }

    if (
        typeof response.body !== "string" ||
        !/#EXTM3U/.test(response.body.slice(0, 512))
    ) {
        return {
            error: "invalid_manifest",
        };
    }

    return {
        valid: true,
    };
}

async function resolve(
    value,
    {
        signal,
        request = requestText,
        unpacker = unpack,
    } = {}
) {
    if (signal?.aborted) {
        throw createError("RESOLVER_ABORTED");
    }

    if (!isValidEmbed(value)) {
        return {
            streams: [],
            error: "invalid_url",
        };
    }

    try {
        const page = await fetchEmbed(value, signal, request);

        if (page.error) {
            return {
                streams: [],
                error: page.error,
            };
        }

        const scripts = extractPackedScripts(page.html);

        if (!scripts.length) {
            return {
                streams: [],
                error: "unavailable",
            };
        }

        let manifestUrl = null;

        for (const script of scripts) {
            if (signal?.aborted) {
                throw createError("RESOLVER_ABORTED");
            }

            try {
                const unpacked = String(unpacker(script) || "");

                manifestUrl = extractManifestUrl(unpacked);

                if (manifestUrl) break;
            } catch {
                // Puede haber otros scripts empaquetados.
            }
        }

        if (!manifestUrl) {
            return {
                streams: [],
                error: "unsupported_manifest",
            };
        }

        const verification = await verifyManifest(
            manifestUrl,
            page.url,
            signal,
            request
        );

        if (!verification.valid) {
            return {
                streams: [],
                error: verification.error,
            };
        }

        return {
            streams: [
                {
                    url: manifestUrl,
                    kind: "hls",
                    quality: "Auto",
                    lang: "Desconocido",
                    server: "vimeos",
                    referer: page.url,
                    headers: [
                        {
                            name: "Origin",
                            value: `https://${HOST}`,
                        },
                    ],
                },
            ],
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

        if (error?.code === "RESOLVER_TIMEOUT") {
            return {
                streams: [],
                error: "unavailable",
            };
        }

        return {
            streams: [],
            error: "unavailable",
        };
    }
}

export const vimeosExtractor = {
    id: "vimeos",

    match(value) {
        return (
            typeof value === "string" &&
            isValidEmbed(value)
        );
    },

    normalize(value) {
        return String(value || "").trim();
    },

    resolve,
};

export const vimeosInternals = {
    isValidEmbed,
    extractPackedScripts,
    extractManifestUrl,
    fetchEmbed,
    verifyManifest,
    resolve,
    isAccessChallenge,
};

