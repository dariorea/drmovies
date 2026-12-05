import { isIP } from "node:net";
import https from "node:https";
import http from "node:http";
import { lookup } from "node:dns/promises";

import {
    resolvePlaybackSession,
} from "../services/sources/playback-session.service.js";

import {
    isPublicIP,
} from "../services/sources/source-validator.service.js";

import {
    registerHlsResource,
    getHlsResource,
} from "../services/sources/hls-resource.service.js";

const MAX_REDIRECTS = 3;
const REQUEST_TIMEOUT = 20000;
const MAX_MANIFEST_SIZE = 2 * 1024 * 1024;

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);


async function validateTarget(rawUrl) {
    let url;

    try {
        url = new URL(rawUrl);
    } catch {
        throw new Error("INVALID_STREAM_URL");
    }

    if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.port
    ) {
        throw new Error("INVALID_STREAM_URL");
    }

    const hostname = url.hostname
        .toLowerCase()
        .replace(/\.$/, "");

    if (
        !hostname ||
        isIP(hostname) ||
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal")
    ) {
        throw new Error("STREAM_HOST_NOT_ALLOWED");
    }

    let addresses;

    try {
        addresses = await lookup(hostname, {
            all: true,
            verbatim: true,
        });
    } catch {
        throw new Error("STREAM_DNS_FAILED");
    }

    if (
        !addresses.length ||
        addresses.some(entry => !isPublicIP(entry.address))
    ) {
        throw new Error("STREAM_HOST_NOT_PUBLIC");
    }

    return {
        url,
        address: addresses[0],
    };
}



function getUpstreamHeaders(req, source, currentUrl, previousOrigin) {
    const headers = {
        "User-Agent": "DRMovies/2.0",
        "Accept": "*/*",
        "Accept-Encoding": "identity",
    };

    const allowedHeaders = new Set([
        "referer",
        "origin",
        "user-agent",
        "accept",
        "accept-language",
    ]);

    const isCrossOrigin =
        previousOrigin !== null &&
        previousOrigin !== currentUrl.origin;

    for (const [name, value] of Object.entries(source.headers ?? {})) {
        const normalizedName = name.toLowerCase();

        if (
            !allowedHeaders.has(normalizedName) ||
            typeof value !== "string" ||
            /[\r\n\0]/.test(value)
        ) {
            continue;
        }

        if (
            isCrossOrigin &&
            ["referer", "origin"].includes(normalizedName)
        ) {
            continue;
        }

        headers[name] = value;
    }

    if (req.headers.range) {
        headers.Range = req.headers.range;
    }

    if (req.headers["if-range"]) {
        headers["If-Range"] = req.headers["if-range"];
    }

    return headers;
}


function requestOnce(req, source, url, address, previousOrigin) {
    return new Promise((resolve, reject) => {
        const transport = url.protocol === "https:" ? https : http;

        const upstream = transport.request(
            url,
            {
                method: req.method,
                headers: getUpstreamHeaders(
                    req,
                    source,
                    url,
                    previousOrigin
                ),
                lookup: (_hostname, options, callback) => {
                    const resolved = {
                        address: address.address,
                        family: address.family,
                    };

                    if (options?.all) {
                        callback(null, [resolved]);
                    } else {
                        callback(
                            null,
                            resolved.address,
                            resolved.family
                        );
                    }
                },
            },
            response => {
                resolve({
                    response,
                    request: upstream,
                    url,
                });
            }
        );

        upstream.setTimeout(REQUEST_TIMEOUT, () => {
            upstream.destroy(new Error("STREAM_TIMEOUT"));
        });

        upstream.on("error", reject);
        upstream.end();
    });
}


async function requestUpstream(
    req,
    source,
    rawUrl,
    redirectCount = 0,
    previousOrigin = null
) {
    const { url, address } = await validateTarget(rawUrl);

    

    const isDeepFlixHttpHost =
        source.pluginId === "deepflix" &&
        url.hostname === "yuwc.swzablvpm.com";

    const isAuthorizedDeepFlixRedirect =
        isDeepFlixHttpHost &&
        (
            previousOrigin === "https://mg.homelabx.qzz.io" ||
            previousOrigin === "http://yuwc.swzablvpm.com"
        );

    if (
        url.protocol === "http:" &&
        !isAuthorizedDeepFlixRedirect
    ) {
        throw new Error("STREAM_HTTPS_DOWNGRADE");
    }

    const result = await requestOnce(
        req,
        source,
        url,
        address,
        previousOrigin
    );
    console.log("[STREAM UPSTREAM]", {
        provider: source.provider,
        pluginId: source.pluginId,
        hostname: url.hostname,
        protocol: url.protocol,
        status: result.response.statusCode,
        contentType: result.response.headers["content-type"],
        contentLength: result.response.headers["content-length"],
        contentRange: result.response.headers["content-range"],
        redirect: result.response.headers.location
            ? "Sí"
            : "No",
    });

    const status = result.response.statusCode ?? 502;

    if (!REDIRECT_CODES.has(status)) {
        return result;
    }

    const location = result.response.headers.location;

    result.response.resume();

    if (!location || redirectCount >= MAX_REDIRECTS) {
        result.response.destroy();
        result.request.destroy();
        throw new Error("STREAM_REDIRECT_LIMIT");
    }

    let nextUrl;

    try {
        nextUrl = new URL(location, url).toString();
    } catch {
        result.response.destroy();
        result.request.destroy();
        throw new Error("INVALID_STREAM_REDIRECT");
    }

    return requestUpstream(
        req,
        source,
        nextUrl,
        redirectCount + 1,
        url.origin
    );
}


function setUpstreamHeaders(res, upstreamResponse) {
    const allowedResponseHeaders = [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "etag",
        "last-modified",
        "cache-control",
    ];

    for (const header of allowedResponseHeaders) {
        const value = upstreamResponse.headers[header];

        if (value !== undefined) {
            res.setHeader(header, value);
        }
    }
}

function isInvalidHlsResourceContentType(contentType) {
    const type = String(contentType ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase();

    if (!type) return false;

    // Una imagen no es un segmento de video o audio.
    if (type.startsWith("image/")) {
        return true;
    }

    // Rechazamos respuestas HTML y errores textuales.
    if (
        type === "text/html" ||
        type === "text/plain"
    ) {
        return true;
    }

    // Rechazamos respuestas de error estructuradas.
    return [
        "application/json",
        "application/problem+json",
        "application/xml",
        "application/xhtml+xml",
        "application/javascript",
    ].includes(type);
}

function buildResourceUrl(sessionId, resourceId) {
    return `/api/playback/sessions/${encodeURIComponent(sessionId)}/resources/${encodeURIComponent(resourceId)}`;
}

function rewriteManifest(manifest, sessionId, baseUrl) {
    if (!manifest.trimStart().startsWith("#EXTM3U")) {
        throw new Error("INVALID_HLS_MANIFEST");
    }

    return manifest
        .split(/\r?\n/)
        .map(line => {
            const trimmed = line.trim();

            if (!trimmed) return line;

            // Reescribe URI="..." dentro de etiquetas HLS:
            // EXT-X-KEY, EXT-X-MAP, EXT-X-MEDIA,
            // EXT-X-I-FRAME-STREAM-INF, EXT-X-PART, etc.
            if (trimmed.startsWith("#")) {
                return line.replace(
                    /\bURI="([^"]+)"/g,
                    (_match, reference) => {
                        const resourceUrl = new URL(
                            reference,
                            baseUrl
                        ).toString();

                        const resourceId = registerHlsResource(
                            sessionId,
                            resourceUrl
                        );

                        return `URI="${buildResourceUrl(sessionId, resourceId)}"`;
                    }
                );
            }

            // Reescribe las URI de sublistas y segmentos.
            const resourceUrl = new URL(
                trimmed,
                baseUrl
            ).toString();

            const resourceId = registerHlsResource(
                sessionId,
                resourceUrl
            );

            return buildResourceUrl(sessionId, resourceId);
        })
        .join("\n");
}

async function readManifest(response) {
    const chunks = [];
    let totalSize = 0;

    for await (const chunk of response) {
        totalSize += chunk.length;

        if (totalSize > MAX_MANIFEST_SIZE) {
            response.destroy();
            throw new Error("HLS_MANIFEST_TOO_LARGE");
        }

        chunks.push(chunk);
    }

    return Buffer.concat(chunks).toString("utf8");
}

function sendBinaryResponse(req, res, result) {
    const upstreamResponse = result.response;
    const upstreamRequest = result.request;

    res.status(upstreamResponse.statusCode ?? 502);

    setUpstreamHeaders(res, upstreamResponse);

    if (req.method === "HEAD") {
        upstreamResponse.resume();
        return res.end();
    }

    upstreamResponse.on("aborted", () => {
        if (!res.destroyed) res.destroy();
    });

    upstreamResponse.on("error", error => {
        console.error("Error en respuesta del servidor:", {
            message: error.message,
            code: error.code,
        });

        if (!res.headersSent) {
            res.status(502).end();
        } else {
            res.destroy(error);
        }
    });

    res.on("close", () => {
        if (!res.writableEnded) {
            upstreamRequest?.destroy();
            upstreamResponse?.destroy();
        }
    });

    upstreamResponse.pipe(res);
}


async function sendHlsManifestResult(
    req,
    res,
    sessionId,
    result
) {
    const upstreamResponse = result.response;

    if (
        upstreamResponse.statusCode !== 200 &&
        upstreamResponse.statusCode !== 206
    ) {
        return sendBinaryResponse(req, res, result);
    }

    if (req.method === "HEAD") {
        upstreamResponse.resume();
        res.status(upstreamResponse.statusCode);
        res.setHeader(
            "Content-Type",
            "application/vnd.apple.mpegurl"
        );
        return res.end();
    }

    const manifest = await readManifest(upstreamResponse);

    const rewrittenManifest = rewriteManifest(
        manifest,
        sessionId,
        result.url
    );

    const body = Buffer.from(rewrittenManifest, "utf8");

    res.status(200);
    res.setHeader(
        "Content-Type",
        "application/vnd.apple.mpegurl"
    );
    res.setHeader("Content-Length", body.length);
    res.setHeader("Cache-Control", "no-store");

    return res.end(body);
}

async function sendHlsManifest(req, res, source, sessionId, rawUrl) {
    const result = await requestUpstream(
        req,
        source,
        rawUrl
    );

    return sendHlsManifestResult(
        req,
        res,
        sessionId,
        result
    );
}


export async function streamPlayback(req, res) {
    try {
        const { session, source } = resolvePlaybackSession(
            req.params.id
        );

        if (
            source.status !== "available" &&
            source.status !== "proxy_required"
        ) {
            return res.status(409).json({
                error: "La fuente no está disponible",
            });
        }
        
        if (
            source.requiresProxy === true &&
            !["file", "hls"].includes(source.deliveryType)
        ) {
            return res.status(409).json({
                error: "Tipo de proxy no compatible",
            });
        }

        if (source.format === "hls") {
            return await sendHlsManifest(
                req,
                res,
                source,
                session.id,
                source.url
            );
        }

        const result = await requestUpstream(
            req,
            source,
            source.url
        );
        console.log("[PLAYBACK FINAL]", {
            provider: source.provider,
            pluginId: source.pluginId,
            status: result.response.statusCode,
            contentType: result.response.headers["content-type"],
            contentLength: result.response.headers["content-length"],
            contentRange: result.response.headers["content-range"],
        });

        return sendBinaryResponse(req, res, result);

    } catch (error) {
        console.error("Error en streaming:", {
            message: error.message,
            code: error.code,
            name: error.name,
            stack: error.stack,
        });

        if (!res.headersSent) {
            return res.status(502).json({
                error: "No se pudo obtener el video",
            });
        }

        res.destroy(error);
    }
}


export async function streamHlsResource(req, res) {
    try {
        const { session, source } = resolvePlaybackSession(
            req.params.id
        );

        if (
            source.status !== "available" &&
            source.status !== "proxy_required"
        ) {
            return res.status(409).json({
                error: "La fuente no está disponible",
            });
        }
        
        if (
            source.requiresProxy === true &&
            source.deliveryType !== "hls"
        ) {
            return res.status(409).json({
                error: "La fuente no permite recursos HLS",
            });
        }

        const resource = getHlsResource(
            session.id,
            req.params.resourceId
        );

        if (!resource) {
            return res.status(404).json({
                error: "El recurso HLS no existe o venció",
            });
        }

        const result = await requestUpstream(
            req,
            source,
            resource.url,
            0,
            new URL(source.url).origin
        );

        const contentType = String(
            result.response.headers["content-type"] ?? ""
        ).toLowerCase();

        const isManifest =
            /\.m3u8?($|\?)/i.test(resource.url) ||
            contentType.includes("mpegurl");

            if (isManifest) {
                return await sendHlsManifestResult(
                    req,
                    res,
                    session.id,
                    result
                );
            }
    
            // No permitimos que imágenes o páginas de error
            // se entreguen como segmentos multimedia.
            if (
                isInvalidHlsResourceContentType(contentType)
            ) {
                console.warn(
                    "[HLS RESOURCE] Recurso multimedia inválido:",
                    {
                        provider: source.provider,
                        pluginId: source.pluginId,
                        hostname: new URL(resource.url).hostname,
                        contentType,
                        status: result.response.statusCode,
                    }
                );
    
                result.response.destroy();
                result.request.destroy();
    
                return res.status(502).json({
                    error: "El proveedor devolvió un recurso que no es un segmento multimedia",
                });
            }
    
            return sendBinaryResponse(req, res, result);

    } catch (error) {
        console.error("Error en recurso HLS:", {
            message: error.message,
            code: error.code,
            name: error.name,
            stack: error.stack,
        });

        if (!res.headersSent) {
            return res.status(502).json({
                error: "No se pudo obtener el recurso HLS",
                details: error.message,
                code: error.code ?? null,
            });
        }

        res.destroy(error);
    }
}


//curl -sS \
//  http://localhost:3000/api/movies/sources/100402
//
//curl -sS http://localhost:3000/api/movies/969681/sources

//curl -sS -X POST \
//   http://localhost:3000/api/playback/sessions \
//   -H "Content-Type: application/json" \
//   -d '{
//     "tmdbId": "762441",
//     "sourceId": "8921c21e-5953-4b4f-8474-d9648b2788f0"
//   }' | python3 -m json.tool
//
//
//   curl -sS \
//   -D /tmp/deepflix-headers.txt \
//   -o /tmp/deepflix-body.mp4 \
//   -w "\nHTTP: %{http_code}\nTamaño: %{size_download} bytes\nTipo: %{content_type}\n" \
//   -H "Range: bytes=0-1023" \
//   "http://localhost:3000/api/playback/sessions/4762f336-6df6-4ffd-9671-46d7bbaf061a/stream"



//ffprobe -v error \
//  -rw_timeout 20000000 \
//  -show_entries stream=index,codec_type,codec_name,profile,pix_fmt,width,height,level,color_transfer,sample_rate,channels \
//  -of json \
//  "http://localhost:3000/api/playback/sessions/8bacef03-7293-40bf-9325-7c985bda3c0a/stream"

//f4a97818-b84c-4b7f-85b6-dba19a5ab69f
//
//ffprobe -v error \
//  -rw_timeout 20000000 \
//  -show_entries stream=index,codec_type,codec_name,profile,pix_fmt,width,height,level,color_transfer,sample_rate,channels \
//  -of json \
//  "http://localhost:3000/api/playback/sessions/f4a97818-b84c-4b7f-85b6-dba19a5ab69f/stream"