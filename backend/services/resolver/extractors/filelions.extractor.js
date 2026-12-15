
import { requestText } from "../resolver-client.service.js";
import { unpack } from "../packer-unpack.service.js";

const USER_AGENT =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

const PAGE_TIMEOUT_MS = 7000;
const PLAYLIST_TIMEOUT_MS = 5000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_PLAYLIST_BYTES = 384 * 1024;
const MAX_REDIRECTS = 3;
const MAX_VARIANTS_TO_PROBE = 6;
const MAX_PLAYLIST_DEPTH = 2;

export const FILELIONS_HOSTS = new Set([
    "filelions.com",
    "filelions.to",
    "ajmidyadfihayh.sbs",
    "alhayabambi.sbs",
    "vidhideplus.com",
    "moflix-stream.click",
    "azipcdn.com",
    "mlions.pro",
    "alions.pro",
    "dlions.pro",
    "filelions.live",
    "motvy55.store",
    "filelions.xyz",
    "lumiawatch.top",
    "filelions.online",
    "javplaya.com",
    "fviplions.com",
    "egsyxutd.sbs",
    "filelions.site",
    "filelions.co",
    "vidhide.com",
    "vidhidepro.com",
    "vidhidevip.com",
    "javlion.xyz",
    "fdewsdc.sbs",
    "techradar.ink",
    "anime7u.com",
    "coolciima.online",
    "gsfomqu.sbs",
    "vidhidepre.com",
    "katomen.online",
    "vidhide.fun",
    "vidhidehub.com",
    "dhtpre.com",
    "6sfkrspw4u.sbs",
    "streamvid.su",
    "movearnpre.com",
    "bingezove.com",
    "dingtezuni.com",
    "dinisglows.com",
    "ryderjet.com",
    "e4xb5c2xnz.sbs",
    "smoothpre.com",
    "videoland.sbs",
    "taylorplayer.com",
    "mivalyo.com",
    "vidhidefast.com",
    "peytonepre.com",
    "dintezuvio.com",
    "callistanise.com",
    "minochinos.com",
    "earnvids.xyz",
    "lookmovie2.skin",
    "morencius.com",
    "kinoger.be",
    "filelions.top",
    "nikaplayerr.com",
    "milocdn.com",
    "acek-cdn.com",
    "nikaplayer.com",
    "earnvids.com",
]);

const LEGACY_ALIASES = new Set([
    "filelions.com",
    "filelions.to",
    "ajmidyadfihayh.sbs",
    "alhayabambi.sbs",
    "vidhideplus.com",
    "azipcdn.com",
    "mlions.pro",
    "alions.pro",
    "dlions.pro",
    "mivalyo.com",
    "vidhidefast.com",
    "filelions.live",
    "motvy55.store",
    "filelions.xyz",
    "lumiawatch.top",
    "filelions.online",
    "fviplions.com",
    "egsyxutd.sbs",
    "filelions.site",
    "filelions.co",
    "vidhidepre.com",
    "vidhidepro.com",
    "vidhidevip.com",
    "e4xb5c2xnz.sbs",
    "taylorplayer.com",
    "ryderjet.com",
    "techradar.ink",
    "anime7u.com",
    "coolciima.online",
    "gsfomqu.sbs",
    "bingezove.com",
    "katomen.online",
    "vidhide.fun",
    "6sfkrspw4u.sbs",
    "dingtezuni.com",
    "dinisglows.com",
    "dintezuvio.com",
    "dhtpre.com",
    "nikaplayerr.com",
    "milocdn.com",
    "acek-cdn.com",
    "nikaplayer.com",
    "earnvids.com",
]);

const EMBED_PATH =
    /^\/(?:s|v|f|d|e|embed|file|download)\/[a-zA-Z0-9$_.:-]+(?:\/[a-zA-Z0-9$_.:-]+)*\/?$/i;

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const IMAGE_EXTENSIONS = /\.(?:avif|gif|jpe?g|png|webp|bmp)(?:$|\/)/i;

function diagnostic(event, details = {}) {
    console.warn("[FILELIONS DIAGNOSTIC]", {
        event,
        ...details,
    });
}

function getSafeHost(value) {
    try {
        return new URL(value).hostname.toLowerCase();
    } catch {
        return "unknown";
    }
}

function getResponseBytes(response) {
    if (Buffer.isBuffer(response?.body)) {
        return response.body.length;
    }

    if (typeof response?.body === "string") {
        return Buffer.byteLength(response.body);
    }

    return 0;
}

function getErrorCode(error) {
    const code = error?.code;

    if (
        typeof code === "string" &&
        /^[A-Z0-9_]{2,64}$/.test(code)
    ) {
        return code;
    }

    return error?.name === "Error" ? "UNKNOWN_ERROR" : "REQUEST_ERROR";
}

function createAbortError() {
    const error = new Error("Resolución cancelada");
    error.code = "RESOLVER_ABORTED";
    return error;
}

function checkAbort(signal) {
    if (signal?.aborted) {
        throw createAbortError();
    }
}

function getHostname(value) {
    try {
        return new URL(value).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
        return "";
    }
}

function isValidEmbedUrl(value) {
    try {
        const url = new URL(value);
        const host = url.hostname.toLowerCase().replace(/^www\./, "");

        return (
            url.protocol === "https:" &&
            FILELIONS_HOSTS.has(host) &&
            !url.username &&
            !url.password &&
            !url.port &&
            !url.search &&
            !url.hash &&
            EMBED_PATH.test(url.pathname) &&
            !url.pathname.split("/").some(part => part === "..")
        );
    } catch {
        return false;
    }
}

function normalizeEmbedUrl(value) {
    const url = new URL(String(value).trim());
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    url.hash = "";
    return url.toString();
}

function getPageCandidates(value) {
    const original = new URL(value);
    const candidates = [original.toString()];
    const host = original.hostname.toLowerCase().replace(/^www\./, "");

    if (LEGACY_ALIASES.has(host) && host !== "callistanise.com") {
        const fallback = new URL(original.toString());
        fallback.hostname = "callistanise.com";
        candidates.push(fallback.toString());
    }

    return [...new Set(candidates)];
}

function decodeString(value) {
    return String(value ?? "")
        .replace(/\\\//g, "/")
        .replace(/\\u0026/gi, "&")
        .replace(/\\x26/gi, "&")
        .replace(/&amp;/gi, "&")
        .replace(/\\u003d/gi, "=")
        .replace(/\\x3d/gi, "=")
        .replace(/\\u002f/gi, "/")
        .replace(/\\x2f/gi, "/")
        .trim();
}

function extractPackedScript(html) {
    if (typeof html !== "string") return null;

    const match = html.match(
        /<script\b[^>]*>([\s\S]*?p,a,c,k,e,d[\s\S]*?)<\/script>/i
    );

    return match?.[1] || null;
}

function extractQuotedProperties(text, propertyNames) {
    const found = [];

    for (const property of propertyNames) {
        const pattern = new RegExp(
            `["']?\\b${property}\\b["']?\\s*:\\s*(["'])(.*?)\\1`,
            "gi"
        );

        for (const match of text.matchAll(pattern)) {
            const value = decodeString(match[2]);

            if (value) {
                found.push({ property, value });
            }
        }
    }

    return found;
}

function extractSourceReferences(html, unpacker = unpack) {
    const packed = extractPackedScript(html);
    let expanded = "";

    if (packed) {
        try {
            expanded = String(unpacker(packed) || "");
        } catch {
            expanded = "";
        }
    }

    const text = `${String(html ?? "")}\n${expanded}`;
    const references = [];
    const seen = new Set();

    for (const { property, value } of extractQuotedProperties(
        text,
        ["hls4", "hls3", "hls2"]
    )) {
        if (!seen.has(value)) {
            seen.add(value);
            references.push({ property, value });
        }
    }

    const sourceFilePattern =
        /sources\s*:\s*\[\s*\{[\s\S]{0,512}?\bfile\s*:\s*(["'])(.*?)\1/gi;

    for (const match of text.matchAll(sourceFilePattern)) {
        const value = decodeString(match[2]);

        if (
            /\.m3u8(?:$|[?#])/i.test(value) &&
            !seen.has(value)
        ) {
            seen.add(value);
            references.push({ property: "file", value });
        }
    }

    const plainFilePattern =
        /\bfile\s*:\s*(["'])([^"']+\.m3u8(?:[?#][^"']*)?)\1/gi;

    for (const match of text.matchAll(plainFilePattern)) {
        const value = decodeString(match[2]);

        if (value && !seen.has(value)) {
            seen.add(value);
            references.push({ property: "file", value });
        }
    }

    return references;
}

function resolveMediaUrl(reference, pageUrl) {
    try {
        const value = decodeString(reference);
        const url = new URL(value, pageUrl);

        if (
            url.protocol !== "https:" ||
            !url.hostname ||
            url.username ||
            url.password ||
            url.port
        ) {
            return null;
        }

        return url.toString();
    } catch {
        return null;
    }
}

function isImageResourceUrl(rawUrl, baseUrl) {
    try {
        const url = new URL(rawUrl, baseUrl);
        const host = url.hostname.toLowerCase();
        const pathname = url.pathname.toLowerCase();

        if (
            /(^|\.)tiktokcdn\.com$/.test(host) &&
            (pathname.includes("/ad-site-") || pathname.endsWith(".image"))
        ) {
            return true;
        }

        return (
            IMAGE_EXTENSIONS.test(pathname) ||
            pathname.endsWith(".image")
        );
    } catch {
        return true;
    }
}

function getResourceExtension(value) {
    try {
        const pathname = new URL(value).pathname;
        const match = pathname.match(/\.([a-z0-9]{1,10})$/i);
        return match ? match[1].toLowerCase() : "sin_extension";
    } catch {
        return "url_invalida";
    }
}
function getAttributeValue(line, attribute) {
    const escaped = attribute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const match = line.match(
        new RegExp(
            `(?:^|,)\\s*${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^,]*))`,
            "i"
        )
    );

    return match
        ? String(match[1] ?? match[2] ?? match[3] ?? "").trim()
        : "";
}

function parsePlaylist(body, playlistUrl) {
    if (typeof body !== "string") {
        return { valid: false, variants: [], diagnostics: null };
    }

    const lines = body
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    if (!lines.length || lines[0] !== "#EXTM3U") {
        return { valid: false, variants: [], diagnostics: null };
    }

    let nextKind = null;
    let hasMediaSegment = false;
    const variants = [];
    const tagCounts = {};
    const extensionCounts = {};
    let uriLines = 0;
    let mediaUris = 0;
    let partUris = 0;
    let preloadHintUris = 0;
    let mapUris = 0;
    let imageUris = 0;
    let invalidUris = 0;

    function recordResource(rawUri, kind) {
        if (!rawUri) return null;

        let resolved;
        try {
            resolved = new URL(rawUri, playlistUrl).toString();
        } catch {
            invalidUris += 1;
            return null;
        }

        const extension = getResourceExtension(resolved);
        extensionCounts[extension] = (extensionCounts[extension] || 0) + 1;

        if (isImageResourceUrl(resolved, playlistUrl)) {
            imageUris += 1;
            return null;
        }

        if (kind === "segment" || kind === "part") {
            mediaUris += 1;
            if (kind === "part") partUris += 1;
            hasMediaSegment = true;
        } else if (kind === "variant") {
            variants.push(resolved);
        } else if (kind === "preload") {
            preloadHintUris += 1;
        } else if (kind === "map") {
            mapUris += 1;
        }

        return resolved;
    }

    for (const line of lines) {
        if (line.startsWith("#")) {
            const tag = line.slice(1).split(":", 1)[0].toUpperCase();
            tagCounts[tag] = (tagCounts[tag] || 0) + 1;

            if (line.startsWith("#EXT-X-STREAM-INF:")) {
                nextKind = "variant";
                continue;
            }

            if (line.startsWith("#EXTINF:")) {
                nextKind = "segment";
                continue;
            }

            if (line.startsWith("#EXT-X-PART:")) {
                const uri = getAttributeValue(line.slice("#EXT-X-PART:".length), "URI");
                recordResource(uri, "part");
                continue;
            }

            if (line.startsWith("#EXT-X-PRELOAD-HINT:")) {
                const hint = line.slice("#EXT-X-PRELOAD-HINT:".length);
                const type = getAttributeValue(hint, "TYPE").toUpperCase();
                const uri = getAttributeValue(hint, "URI");
                if (type === "PART") recordResource(uri, "preload");
                continue;
            }

            if (line.startsWith("#EXT-X-MAP:")) {
                const uri = getAttributeValue(line.slice("#EXT-X-MAP:".length), "URI");
                recordResource(uri, "map");
            }

            continue;
        }

        uriLines += 1;

        if (nextKind) {
            recordResource(line, nextKind);
            nextKind = null;
        }
    }

    return {
        valid: true,
        hasMediaSegment,
        variants: [...new Set(variants)],
        diagnostics: {
            lineCount: lines.length,
            tagCounts,
            uriLines,
            mediaUris,
            partUris,
            preloadHintUris,
            mapUris,
            imageUris,
            invalidUris,
            extensionCounts,
        },
    };
}

async function requestPlaylist(url, referer, signal, request) {
    checkAbort(signal);

    const refererUrl = new URL(referer);
    const host = getSafeHost(url);

    try {
        const response = await request(url, {
            timeoutMs: PLAYLIST_TIMEOUT_MS,
            maxBytes: MAX_PLAYLIST_BYTES,
            signal,
            headers: {
                "User-Agent": USER_AGENT,
                Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, */*",
                Referer: referer,
                Origin: refererUrl.origin,
            },
        });

        const statusCode = response.statusCode || 0;
        const contentType = response.headers?.["content-type"] || "unknown";
        const bytes = getResponseBytes(response);

        if (statusCode >= 500) {
            diagnostic("playlist_http_server_error", {
                host,
                statusCode,
                contentType,
                bytes,
            });

            return { status: "failing" };
        }

        if (statusCode === 403 || statusCode === 429) {
            diagnostic("playlist_blocked", {
                host,
                statusCode,
                contentType,
                bytes,
            });

            return { status: "blocked" };
        }

        if (statusCode < 200 || statusCode >= 300) {
            diagnostic("playlist_http_unavailable", {
                host,
                statusCode,
                contentType,
                bytes,
            });

            return { status: "unavailable" };
        }

        const parsed = parsePlaylist(response.body, url);

        if (!parsed.valid) {
            diagnostic("playlist_not_valid_hls", {
                host,
                statusCode,
                contentType,
                bytes,
                bodyStartsWithExtm3u:
                    typeof response.body === "string" &&
                    response.body.trimStart().startsWith("#EXTM3U"),
            });

            return { status: "not_hls" };
        }

        diagnostic("playlist_parsed", {
            host,
            statusCode,
            bytes,
            hasMediaSegment: parsed.hasMediaSegment,
            variants: parsed.variants.length,
            playlistDetails: parsed.diagnostics,
        });

        return { status: "ok", parsed };
    } catch (error) {
        if (error?.code === "RESOLVER_ABORTED" || signal?.aborted) {
            throw error;
        }

        const code = getErrorCode(error);

        diagnostic("playlist_request_error", {
            host,
            code,
            message:
                code === "UNKNOWN_ERROR"
                    ? String(error?.message || "").slice(0, 120)
                    : undefined,
        });

        if (error?.code === "RESOLVER_TIMEOUT") {
            return { status: "failing" };
        }

        return { status: "unavailable" };
    }
}

async function hasPlayableHlsContent(
    url,
    referer,
    signal,
    request,
    depth = 0,
    visited = new Set()
) {
    const host = getSafeHost(url);

    if (
        visited.has(url) ||
        visited.size >= MAX_VARIANTS_TO_PROBE + 1
    ) {
        return { playable: false, status: "unavailable" };
    }

    visited.add(url);

    diagnostic("probing_playlist", {
        host,
        depth,
        visited: visited.size,
    });

    const response = await requestPlaylist(
        url,
        referer,
        signal,
        request
    );

    if (response.status !== "ok") {
        return {
            playable: false,
            status: response.status,
        };
    }

    if (response.parsed.hasMediaSegment) {
        diagnostic("playable_playlist_found", {
            host,
            depth,
        });

        return { playable: true, status: "ok" };
    }

    if (
        depth >= MAX_PLAYLIST_DEPTH ||
        response.parsed.variants.length === 0
    ) {
        diagnostic("playlist_without_media", {
            host,
            depth,
            variants: response.parsed.variants.length,
            playlistDetails: response.parsed.diagnostics,
        });

        return {
            playable: false,
            status: "empty_or_non_media",
        };
    }

    let sawBlocked = false;
    let sawFailure = false;
    let sawUnavailable = false;
    let sawNotHls = false;

    const variants = response.parsed.variants.slice(
        0,
        MAX_VARIANTS_TO_PROBE
    );

    for (const variantUrl of variants) {
        checkAbort(signal);

        const result = await hasPlayableHlsContent(
            variantUrl,
            referer,
            signal,
            request,
            depth + 1,
            visited
        );

        if (result.playable) return result;

        if (result.status === "blocked") {
            sawBlocked = true;
        } else if (result.status === "failing") {
            sawFailure = true;
        } else if (result.status === "unavailable") {
            sawUnavailable = true;
        } else if (result.status === "not_hls") {
            sawNotHls = true;
        }
    }

    // No ocultar fallos de inspección como si la playlist estuviera vacía.
    // La prioridad conserva primero los bloqueos y errores del servidor.
    const status = sawBlocked
        ? "blocked"
        : sawFailure
            ? "failing"
            : sawUnavailable
                ? "unavailable"
                : sawNotHls
                    ? "not_hls"
                    : "empty_or_non_media";

    return {
        playable: false,
        status,
    };
}

async function fetchEmbedPage(value, signal, request) {
    let currentUrl = value;

    for (
        let redirectCount = 0;
        redirectCount <= MAX_REDIRECTS;
        redirectCount++
    ) {
        checkAbort(signal);

        const response = await request(currentUrl, {
            timeoutMs: PAGE_TIMEOUT_MS,
            maxBytes: MAX_PAGE_BYTES,
            maxRedirects: 0,
            redirect: "manual",
            signal,
            headers: {
                "User-Agent": USER_AGENT,
                Accept: "text/html,application/xhtml+xml",
                "Accept-Language": "es,en;q=0.8",
            },
        });

        if (!REDIRECT_CODES.has(response.statusCode)) {
            return {
                ...response,
                url: currentUrl,
            };
        }

        const location = response.headers?.location;

        if (!location || redirectCount === MAX_REDIRECTS) {
            diagnostic("page_redirect_invalid", {
                host: getSafeHost(currentUrl),
                statusCode: response.statusCode,
                hasLocation: Boolean(location),
            });

            return null;
        }

        let nextUrl;

        try {
            nextUrl = new URL(location, currentUrl);
        } catch {
            diagnostic("page_redirect_malformed", {
                host: getSafeHost(currentUrl),
            });

            return null;
        }

        const nextHost = nextUrl.hostname
            .toLowerCase()
            .replace(/^www\./, "");

        if (
            nextUrl.protocol !== "https:" ||
            !FILELIONS_HOSTS.has(nextHost) ||
            nextUrl.username ||
            nextUrl.password ||
            nextUrl.port
        ) {
            diagnostic("page_redirect_rejected", {
                fromHost: getSafeHost(currentUrl),
                toHost: nextHost,
            });

            return null;
        }

        diagnostic("page_redirect", {
            fromHost: getSafeHost(currentUrl),
            toHost: nextHost,
            statusCode: response.statusCode,
        });

        currentUrl = nextUrl.toString();
    }

    return null;
}

function classifyServer(host) {
    return /vidhide/i.test(host)
        ? "VidHide / FileLions"
        : "FileLions";
}

function createFileLionsExtractor({
    request = requestText,
    unpacker = unpack,
} = {}) {
    return {
        id: "filelions",

        match(value) {
            return (
                typeof value === "string" &&
                isValidEmbedUrl(value.trim())
            );
        },

        normalize(value) {
            return normalizeEmbedUrl(value);
        },

        async resolve(value, { signal } = {}) {
            checkAbort(signal);

            if (!isValidEmbedUrl(value)) {
                return {
                    streams: [],
                    error: "invalid_url",
                };
            }

            const pageCandidates = getPageCandidates(value);

            let sawBlocked = false;
            let sawFailure = false;
            let sawUnavailable = false;
            let sawPage = false;

            let totalReferences = 0;
            let totalHlsReferences = 0;

            diagnostic("resolution_started", {
                host: getSafeHost(value),
                candidates: pageCandidates.map(getSafeHost),
            });

            for (const pageCandidate of pageCandidates) {
                checkAbort(signal);

                let page;

                try {
                    page = await fetchEmbedPage(
                        pageCandidate,
                        signal,
                        request
                    );
                } catch (error) {
                    if (
                        error?.code === "RESOLVER_ABORTED" ||
                        signal?.aborted
                    ) {
                        throw error;
                    }

                    const code = getErrorCode(error);

                    diagnostic("page_request_error", {
                        host: getSafeHost(pageCandidate),
                        code,
                        message:
                            code === "UNKNOWN_ERROR"
                                ? String(error?.message || "").slice(0, 120)
                                : undefined,
                    });

                    sawFailure = true;
                    continue;
                }

                if (!page) {
                    diagnostic("page_not_retrieved", {
                        host: getSafeHost(pageCandidate),
                    });

                    continue;
                }

                const pageStatus = page.statusCode || 0;
                const pageBytes = getResponseBytes(page);
                const pageContentType =
                    page.headers?.["content-type"] || "unknown";

                diagnostic("page_response", {
                    host: getSafeHost(page.url || pageCandidate),
                    statusCode: pageStatus,
                    contentType: pageContentType,
                    bytes: pageBytes,
                });

                if (pageStatus === 403 || pageStatus === 429) {
                    sawBlocked = true;

                    diagnostic("page_blocked", {
                        host: getSafeHost(page.url || pageCandidate),
                        statusCode: pageStatus,
                    });

                    continue;
                }

                if (pageStatus >= 500) {
                    sawFailure = true;

                    diagnostic("page_http_server_error", {
                        host: getSafeHost(page.url || pageCandidate),
                        statusCode: pageStatus,
                    });

                    continue;
                }

                if (
                    pageStatus !== 200 ||
                    typeof page.body !== "string"
                ) {
                    diagnostic("page_unavailable", {
                        host: getSafeHost(page.url || pageCandidate),
                        statusCode: pageStatus,
                    });

                    continue;
                }

                sawPage = true;

                const references = extractSourceReferences(
                    page.body,
                    unpacker
                );

                totalReferences += references.length;

                const hlsReferences = references.filter(reference =>
                    /\.m3u8(?:$|[?#])/i.test(reference.value)
                );

                totalHlsReferences += hlsReferences.length;

                diagnostic("page_sources_extracted", {
                    host: getSafeHost(page.url),
                    references: references.length,
                    hlsReferences: hlsReferences.length,
                    properties: [
                        ...new Set(references.map(item => item.property)),
                    ],
                    packedScriptFound: Boolean(
                        extractPackedScript(page.body)
                    ),
                });

                for (const reference of references) {
                    checkAbort(signal);

                    const mediaUrl = resolveMediaUrl(
                        reference.value,
                        page.url
                    );

                    if (
                        !mediaUrl ||
                        !/\.m3u8(?:$|[?#])/i.test(mediaUrl)
                    ) {
                        diagnostic("source_reference_skipped", {
                            property: reference.property,
                            reason: mediaUrl
                                ? "not_hls"
                                : "invalid_media_url",
                        });

                        continue;
                    }

                    diagnostic("hls_reference_found", {
                        host: getSafeHost(mediaUrl),
                        property: reference.property,
                    });

                    const probe = await hasPlayableHlsContent(
                        mediaUrl,
                        page.url,
                        signal,
                        request
                    );

                    if (!probe.playable) {
                        diagnostic("hls_reference_not_playable", {
                            host: getSafeHost(mediaUrl),
                            property: reference.property,
                            status: probe.status,
                        });

                        if (probe.status === "blocked") {
                            sawBlocked = true;
                        }

                        if (probe.status === "failing") {
                            sawFailure = true;
                        }

                        if (probe.status === "unavailable") {
                            sawUnavailable = true;
                        }

                        continue;
                    }

                    diagnostic("resolution_success", {
                        pageHost: getSafeHost(page.url),
                        mediaHost: getSafeHost(mediaUrl),
                        property: reference.property,
                    });

                    return {
                        streams: [{
                            url: mediaUrl,
                            kind: "hls",
                            quality: "Desconocida",
                            lang: "Desconocido",
                            server: classifyServer(
                                getHostname(pageCandidate)
                            ),
                            referer: page.url,
                        }],
                        error: null,
                    };
                }
            }

            let finalError;

            if (sawBlocked) {
                finalError = "needs_browser";
            } else if (sawFailure || sawUnavailable) {
                finalError = "unavailable";
            } else {
                finalError = sawPage
                    ? "no_playable_hls"
                    : "dead_or_unavailable";
            }

            diagnostic("resolution_failed", {
                host: getSafeHost(value),
                result: finalError,
                sawPage,
                sawBlocked,
                sawFailure,
                sawUnavailable,
                totalReferences,
                totalHlsReferences,
            });

            return {
                streams: [],
                error: finalError,
            };
        },
    };
}

export const filelionsExtractor = createFileLionsExtractor();

export const filelionsInternals = {
    FILELIONS_HOSTS,
    LEGACY_ALIASES,
    isValidEmbedUrl,
    extractSourceReferences,
    parsePlaylist,
    isImageResourceUrl,
    hasPlayableHlsContent,
    getPageCandidates,
};

export { createFileLionsExtractor };