import { isIP } from "node:net";
import https from "node:https";
import http from "node:http";
import { lookup } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";

import {
    ensureCuevanaHlsNormalized,
    getCuevanaNormalizedFile,
} from "../services/sources/cuevana-hls-normalizer.service.js";

import {
    ensureSeriesMetroFastreamHlsRemuxed,
    getSeriesMetroFastreamRemuxedFile,
} from "../services/sources/seriesmetro-fastream-hls-remuxer.service.js";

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

    let result;

    try {
        result = await requestOnce(
            req,
            source,
            url,
            address,
            previousOrigin
        );
    } catch (error) {
        console.error("[STREAM UPSTREAM REQUEST FAILED]", {
            sessionId: req.params?.id ?? null,
            resourceId: req.params?.resourceId ?? null,
            provider: source.provider ?? null,
            pluginId: source.pluginId ?? null,
            hostname: url.hostname,
            pathname: url.pathname,
            protocol: url.protocol,
            errorCode: error.code ?? null,
            errorMessage: error.message,
        });
        throw error;
    }

    const upstreamStatus = result.response.statusCode ?? 502;

    if (upstreamStatus >= 400) {
        console.error("[STREAM UPSTREAM ERROR]", {
            sessionId: req.params?.id ?? null,
            resourceId: req.params?.resourceId ?? null,
            provider: source.provider ?? null,
            pluginId: source.pluginId ?? null,
            hostname: url.hostname,
            pathname: url.pathname,
            protocol: url.protocol,
            status: upstreamStatus,
            contentType: result.response.headers["content-type"] ?? null,
            contentLength: result.response.headers["content-length"] ?? null,
            contentRange: result.response.headers["content-range"] ?? null,
        });
    }

    //console.log("[STREAM UPSTREAM]", {
    //    provider: source.provider,
    //    pluginId: source.pluginId,
    //    hostname: url.hostname,
    //    pathname: url.pathname,
    //    protocol: url.protocol,
    //    status: result.response.statusCode,
    //    contentType: result.response.headers["content-type"],
    //    contentLength: result.response.headers["content-length"],
    //    contentRange: result.response.headers["content-range"],
    //    redirect: result.response.headers.location
    //        ? "Sí"
    //        : "No",
    //});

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

    if (type.startsWith("image/")) {
        return true;
    }

    if (
        type === "text/html" ||
        type === "text/plain"
    ) {
        return true;
    }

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


// Detecta exclusivamente imágenes publicitarias de TikTok.
function isTikTokAdImage(rawUrl) {
    try {
        const url = new URL(rawUrl);

        const hostname = url.hostname
            .toLowerCase()
            .replace(/\.$/, "");

        const isTikTokHost =
            hostname === "tiktokcdn.com" ||
            hostname.endsWith(".tiktokcdn.com");

        const pathname = url.pathname.toLowerCase();

        const isAdImage =
            pathname.includes("/ad-site-") &&
            pathname.endsWith(".image");

        return isTikTokHost && isAdImage;

    } catch {
        return false;
    }
}


function registerManifestResource(sessionId, resourceUrl, context) {
    const resourceId = registerHlsResource(
        sessionId,
        resourceUrl
    );

    const parsedUrl = new URL(resourceUrl);

    // No imprimimos query strings: algunos proveedores incluyen tokens
    // temporales o credenciales en las URL de sus recursos.
    //console.log("[HLS RESOURCE REGISTERED]", {
    //    resourceId,
    //    context,
    //    hostname: parsedUrl.hostname,
    //});

    if (
        parsedUrl.hostname === "tiktokcdn.com" ||
        parsedUrl.hostname.endsWith(".tiktokcdn.com")
    ) {
        console.warn("[HLS TIKTOK CDN RESOURCE REGISTERED]", {
            resourceId,
            hostname: parsedUrl.hostname,
            context,
        });
    }

    return resourceId;
}


function rewriteManifest(manifest, sessionId, baseUrl) {
    if (!manifest.trimStart().startsWith("#EXTM3U")) {
        throw new Error("INVALID_HLS_MANIFEST");
    }

    const lines = manifest.split(/\r?\n/);
    const rewrittenLines = [];

    let resourceLines = 0;
    let registeredResources = 0;
    let skippedAdResources = 0;
    let extinfTags = 0;
    let streamVariantTags = 0;
    const skippedSamples = [];
    const MAX_SKIPPED_SAMPLES = 5;

    for (const line of lines) {
        const trimmed = line.trim();

        if (!trimmed) {
            rewrittenLines.push(line);
            continue;
        }

        if (trimmed.startsWith("#")) {
            if (trimmed.startsWith("#EXTINF:")) {
                extinfTags++;
            }

            if (trimmed.startsWith("#EXT-X-STREAM-INF:")) {
                streamVariantTags++;
            }

            const rewrittenLine = line.replace(
                /\bURI="([^"]+)"/g,
                (_match, reference) => {
                    const resourceUrl = new URL(
                        reference,
                        baseUrl
                    ).toString();

                    const resourceId = registerManifestResource(
                        sessionId,
                        resourceUrl,
                        "URI_ATTRIBUTE"
                    );

                    registeredResources++;
                    return `URI="${buildResourceUrl(sessionId, resourceId)}"`;
                }
            );

            rewrittenLines.push(rewrittenLine);
            continue;
        }

        resourceLines++;

        const resourceUrl = new URL(
            trimmed,
            baseUrl
        ).toString();

        if (isTikTokAdImage(resourceUrl)) {
            skippedAdResources++;

            const previousLine =
                rewrittenLines[rewrittenLines.length - 1];
            const previousLineIsExtinf = Boolean(
                previousLine &&
                previousLine.trim().startsWith("#EXTINF:")
            );

            if (previousLineIsExtinf) {
                rewrittenLines.pop();
            }

            // Guardamos solo hostname y pathname de las primeras cinco
            // coincidencias; nunca query strings ni tokens.
            if (skippedSamples.length < MAX_SKIPPED_SAMPLES) {
                const parsedUrl = new URL(resourceUrl);
                const pathname = parsedUrl.pathname.toLowerCase();
                skippedSamples.push({
                    hostname: parsedUrl.hostname,
                    pathContainsAdSiteMarker: pathname.includes("/ad-site-"),
                    pathEndsWithImage: pathname.endsWith(".image"),
                    previousLineIsExtinf,
                });
            }

            continue;
        }

        const resourceId = registerManifestResource(
            sessionId,
            resourceUrl,
            "SEGMENT_OR_PLAYLIST"
        );

        registeredResources++;
        rewrittenLines.push(
            buildResourceUrl(sessionId, resourceId)
        );
    }

    const manifestKind = streamVariantTags > 0
        ? "MASTER"
        : extinfTags > 0
            ? "MEDIA"
            : "UNKNOWN";

    // Un resumen por manifiesto permite saber si el filtro está quitando
    // todas las entradas, sin generar cientos de líneas de log.
    if (skippedAdResources > 0 || resourceLines === 0) {
        console.warn("[HLS MANIFEST REWRITE DIAGNOSTIC]", {
            sessionId,
            manifestKind,
            streamVariantTags,
            extinfTags,
            resourceLines,
            registeredResources,
            skippedAdResources,
            skippedSamples,
        });
    }

    return rewrittenLines.join("\n");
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
// Lee cajas ISO-BMFF sin modificar el contenido recibido.
function readIsoBmffBoxes(buffer, start = 0, end = buffer.length) {
    const boxes = [];
    let offset = start;

    while (offset + 8 <= end) {
        let size = buffer.readUInt32BE(offset);
        const type = buffer.toString("ascii", offset + 4, offset + 8);
        let headerSize = 8;

        if (size === 1) {
            if (offset + 16 > end) break;

            const extendedSize = buffer.readBigUInt64BE(offset + 8);

            if (extendedSize > BigInt(Number.MAX_SAFE_INTEGER)) break;

            size = Number(extendedSize);
            headerSize = 16;
        } else if (size === 0) {
            size = end - offset;
        }

        if (
            size < headerSize ||
            size > end - offset
        ) {
            break;
        }

        boxes.push({
            type,
            start: offset,
            payloadStart: offset + headerSize,
            end: offset + size,
        });

        offset += size;
    }

    return boxes;
}


function getIsoChildren(buffer, box) {
    return readIsoBmffBoxes(
        buffer,
        box.payloadStart,
        box.end
    );
}


function parseCuevanaInitTracks(buffer) {
    const topLevel = readIsoBmffBoxes(buffer);
    const moov = topLevel.find(box => box.type === "moov");

    if (!moov) return [];

    const tracks = [];

    for (const trak of getIsoChildren(buffer, moov).filter(box => box.type === "trak")) {
        const trakChildren = getIsoChildren(buffer, trak);
        const tkhd = trakChildren.find(box => box.type === "tkhd");
        const mdia = trakChildren.find(box => box.type === "mdia");

        if (!mdia) continue;

        const mdiaChildren = getIsoChildren(buffer, mdia);
        const mdhd = mdiaChildren.find(box => box.type === "mdhd");
        const hdlr = mdiaChildren.find(box => box.type === "hdlr");

        if (!mdhd || !hdlr) continue;

        const mdhdVersion = buffer[mdhd.payloadStart];
        const timescaleOffset = mdhd.payloadStart + (
            mdhdVersion === 1 ? 20 : 12
        );

        if (timescaleOffset + 4 > mdhd.end) continue;

        const timescale = buffer.readUInt32BE(timescaleOffset);
        const handlerTypeOffset = hdlr.payloadStart + 8;

        if (handlerTypeOffset + 4 > hdlr.end) continue;

        const handlerType = buffer.toString(
            "ascii",
            handlerTypeOffset,
            handlerTypeOffset + 4
        );

        let trackId = null;

        if (tkhd) {
            const tkhdVersion = buffer[tkhd.payloadStart];
            const trackIdOffset = tkhd.payloadStart + (
                tkhdVersion === 1 ? 20 : 12
            );

            if (trackIdOffset + 4 <= tkhd.end) {
                trackId = buffer.readUInt32BE(trackIdOffset);
            }
        }

        if (timescale > 0 && ["vide", "soun"].includes(handlerType)) {
            tracks.push({
                trackId,
                handlerType,
                timescale,
            });
        }
    }

    return tracks;
}


function parseCuevanaTfhd(buffer, box) {
    const offset = box.payloadStart;
    if (offset + 8 > box.end) return null;

    const flags = buffer.readUInt32BE(offset) & 0x00ffffff;
    const trackId = buffer.readUInt32BE(offset + 4);
    let cursor = offset + 8;

    if (flags & 0x000001) cursor += 8;
    if (flags & 0x000002) cursor += 4;

    let defaultSampleDuration = null;

    if (flags & 0x000008) {
        if (cursor + 4 <= box.end) {
            defaultSampleDuration = buffer.readUInt32BE(cursor);
        }
        cursor += 4;
    }

    return {
        trackId,
        defaultSampleDuration,
    };
}


function parseCuevanaTrun(buffer, box, defaultSampleDuration) {
    const offset = box.payloadStart;

    if (offset + 8 > box.end) return null;

    const fullBox = buffer.readUInt32BE(offset);
    const flags = fullBox & 0x00ffffff;
    const sampleCount = buffer.readUInt32BE(offset + 4);
    let cursor = offset + 8;

    if (flags & 0x000001) cursor += 4;
    if (flags & 0x000004) cursor += 4;

    let durationTicks = 0;
    let hasSampleDurations = false;

    for (let index = 0; index < sampleCount; index++) {
        if (flags & 0x000100) {
            if (cursor + 4 > box.end) return null;

            durationTicks += buffer.readUInt32BE(cursor);
            hasSampleDurations = true;
            cursor += 4;
        }

        if (flags & 0x000200) cursor += 4;
        if (flags & 0x000400) cursor += 4;
        if (flags & 0x000800) cursor += 4;

        if (cursor > box.end) return null;
    }

    if (!hasSampleDurations && defaultSampleDuration !== null) {
        durationTicks = sampleCount * defaultSampleDuration;
        hasSampleDurations = true;
    }

    return {
        sampleCount,
        durationTicks: hasSampleDurations ? durationTicks : null,
    };
}


function parseCuevanaFragment(buffer, expectedTrackId = null) {
    const topLevel = readIsoBmffBoxes(buffer);
    const moofs = topLevel.filter(box => box.type === "moof");
    const fragments = [];

    for (const moof of moofs) {
        const moofChildren = getIsoChildren(buffer, moof);

        for (const traf of moofChildren.filter(box => box.type === "traf")) {
            const trafChildren = getIsoChildren(buffer, traf);
            const tfhdBox = trafChildren.find(box => box.type === "tfhd");
            const tfdtBox = trafChildren.find(box => box.type === "tfdt");

            if (!tfhdBox || !tfdtBox) continue;

            const tfhd = parseCuevanaTfhd(buffer, tfhdBox);

            if (!tfhd) continue;

            if (
                expectedTrackId !== null &&
                tfhd.trackId !== expectedTrackId
            ) {
                continue;
            }

            const tfdtVersion = buffer[tfdtBox.payloadStart];
            let baseDecodeTime;

            if (tfdtVersion === 1) {
                if (tfdtBox.payloadStart + 12 > tfdtBox.end) continue;
                baseDecodeTime = buffer.readBigUInt64BE(
                    tfdtBox.payloadStart + 4
                ).toString();
            } else {
                if (tfdtBox.payloadStart + 8 > tfdtBox.end) continue;
                baseDecodeTime = String(
                    buffer.readUInt32BE(tfdtBox.payloadStart + 4)
                );
            }

            const truns = trafChildren.filter(box => box.type === "trun");
            let sampleCount = 0;
            let durationTicks = 0;
            let hasDuration = false;

            for (const trunBox of truns) {
                const trun = parseCuevanaTrun(
                    buffer,
                    trunBox,
                    tfhd.defaultSampleDuration
                );

                if (!trun) continue;

                sampleCount += trun.sampleCount;

                if (trun.durationTicks !== null) {
                    durationTicks += trun.durationTicks;
                    hasDuration = true;
                }
            }

            fragments.push({
                trackId: tfhd.trackId,
                baseDecodeTime,
                sampleCount,
                durationTicks: hasDuration ? durationTicks : null,
            });
        }
    }

    return fragments;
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
    source,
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
        source,
        sessionId,
        result
    );
}


function buildCuevanaNormalizedManifest(manifest, sessionId) {
    if (!manifest.trimStart().startsWith("#EXTM3U")) {
        throw new Error("INVALID_NORMALIZED_HLS_MANIFEST");
    }

    const basePath =
        `/api/playback/sessions/${encodeURIComponent(sessionId)}/normalized/`;

    return manifest.split(/\r?\n/).map(line => {
        const trimmed = line.trim();

        if (!trimmed) return line;

        if (trimmed.startsWith("#")) {
            return line.replace(
                /\bURI="([^"]+)"/g,
                (_match, reference) => {
                    const filename = path.basename(reference);

                    if (
                        filename !== reference ||
                        !/^[a-zA-Z0-9._-]+$/.test(filename) ||
                        filename.includes("..")
                    ) {
                        throw new Error("INVALID_NORMALIZED_HLS_RESOURCE");
                    }

                    return `URI="${basePath}${encodeURIComponent(filename)}"`;
                }
            );
        }

        const filename = path.basename(trimmed);

        if (
            filename !== trimmed ||
            !/^[a-zA-Z0-9._-]+$/.test(filename) ||
            filename.includes("..")
        ) {
            throw new Error("INVALID_NORMALIZED_HLS_RESOURCE");
        }

        return `${basePath}${encodeURIComponent(filename)}`;
    }).join("\n");
}


function isSeriesMetroFastreamHlsSource(source) {
    return Boolean(
        source?.pluginId === "seriesmetro" &&
        (
            String(source.server ?? "").trim().toLowerCase() === "fastream" ||
            String(source.resolverId ?? "").trim().toLowerCase() === "fastream"
        ) &&
        source.format === "hls" &&
        source.deliveryType === "hls"
    );
}


function buildSeriesMetroFastreamRemuxedManifest(manifest, sessionId) {
    if (!manifest.trimStart().startsWith("#EXTM3U")) {
        throw new Error("INVALID_SERIESMETRO_REMUX_MANIFEST");
    }

    const basePath =
        `/api/playback/sessions/${encodeURIComponent(sessionId)}/remuxed/`;

    return manifest.split(/\r?\n/).map(line => {
        const trimmed = line.trim();

        if (!trimmed) return line;

        if (trimmed.startsWith("#")) {
            return line.replace(/\bURI="([^"]+)"/g, (_match, reference) => {
                const filename = path.basename(reference);

                if (
                    filename !== reference ||
                    !/^[a-zA-Z0-9._-]+$/.test(filename) ||
                    filename.includes("..")
                ) {
                    throw new Error("INVALID_SERIESMETRO_REMUX_RESOURCE");
                }

                return `URI="${basePath}${encodeURIComponent(filename)}"`;
            });
        }

        const filename = path.basename(trimmed);

        if (
            filename !== trimmed ||
            !/^[a-zA-Z0-9._-]+$/.test(filename) ||
            filename.includes("..") ||
            !filename.endsWith(".ts")
        ) {
            throw new Error("INVALID_SERIESMETRO_REMUX_RESOURCE");
        }

        return `${basePath}${encodeURIComponent(filename)}`;
    }).join("\n");
}


async function sendSeriesMetroFastreamRemuxedManifest(req, res, sessionId) {
    const playlistPath = await ensureSeriesMetroFastreamHlsRemuxed(sessionId);
    const manifest = await readFile(playlistPath, "utf8");
    const rewritten = buildSeriesMetroFastreamRemuxedManifest(
        manifest,
        sessionId
    );
    const body = Buffer.from(rewritten, "utf8");

    res.status(200);
    res.setHeader(
        "Content-Type",
        "application/vnd.apple.mpegurl"
    );
    res.setHeader("Content-Length", body.length);
    res.setHeader("Cache-Control", "no-store");

    return res.end(body);
}


async function sendCuevanaNormalizedManifest(req, res, sessionId) {
    const playlistPath = await ensureCuevanaHlsNormalized(sessionId);
    const manifest = await readFile(playlistPath, "utf8");
    const rewritten = buildCuevanaNormalizedManifest(
        manifest,
        sessionId
    );
    const body = Buffer.from(rewritten, "utf8");

    res.status(200);
    res.setHeader(
        "Content-Type",
        "application/vnd.apple.mpegurl"
    );
    res.setHeader("Content-Length", body.length);
    res.setHeader("Cache-Control", "no-store");

    return res.end(body);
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
    
            // SeriesMetro/Fastream: reconstruimos únicamente el contenedor
            // MPEG-TS con FFmpeg (-c copy), sin recodificar audio ni video.
            if (isSeriesMetroFastreamHlsSource(source)) {
                return await sendSeriesMetroFastreamRemuxedManifest(
                    req,
                    res,
                    session.id
                );
            }

            // Cuevana Pro: reconstruimos el HLS mediante FFmpeg para
            // normalizar la línea temporal del video antes de Shaka.
            if (
                session.contentType !== "episode" &&
                source.pluginId === "cuevanapro" &&
                source.format === "hls" &&
                source.deliveryType === "hls"
            ) {
                return await sendCuevanaNormalizedManifest(
                    req,
                    res,
                    session.id
                );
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
                if (error.message === "EPISODE_PLAYBACK_NOT_APPROVED") {
                    return res.status(403).json({
                        error: "El proveedor del episodio no está habilitado para reproducción",
                        code: error.message,
                    });
                }

                if (
                    error.message === "SOURCE_SESSION_MISMATCH" ||
                    error.message === "SOURCE_EPISODE_MISMATCH"
                ) {
                    return res.status(409).json({
                        error: "La sesión no coincide con la fuente de reproducción",
                        code: error.message,
                    });
                }

                if (error.message === "CUEVANA_NORMALIZER_BUSY") {
                    res.setHeader("Retry-After", "10");
                    return res.status(503).json({
                        error: "El procesador de Cuevana está ocupado. Intentá nuevamente en unos segundos.",
                        code: error.message,
                    });
                }

                if (error.message === "SERIESMETRO_FASTREAM_REMUX_BUSY") {
                    res.setHeader("Retry-After", "10");
                    return res.status(503).json({
                        error: "El procesador de SeriesMetro/Fastream está ocupado. Intentá nuevamente en unos segundos.",
                        code: error.message,
                    });
                }
    
                return res.status(502).json({
                    error: "No se pudo obtener el video",
                    details: error.message,
                    code: error.code ?? null,
                });
            }
    
            res.destroy(error);
        }
    }
    
    
    // Endpoint interno utilizado únicamente como entrada HLS de FFmpeg.
    // Los manifiestos y segmentos siguen pasando por el proxy validado.
    export async function streamPlaybackOriginal(req, res) {
        try {
            const { session, source } = resolvePlaybackSession(
                req.params.id
            );
    
            const isCuevanaMovieHls =
                session.contentType !== "episode" &&
                source.pluginId === "cuevanapro" &&
                source.format === "hls" &&
                source.deliveryType === "hls";

            const isSeriesMetroFastreamHls =
                isSeriesMetroFastreamHlsSource(source);

            if (!isCuevanaMovieHls && !isSeriesMetroFastreamHls) {
                return res.status(404).end();
            }
    
            return await sendHlsManifest(
                req,
                res,
                source,
                session.id,
                source.url
            );
        } catch (error) {
            console.error("[PLAYBACK ORIGINAL HLS]", {
                message: error.message,
                code: error.code,
            });
    
            if (!res.headersSent) {
                return res.status(502).json({
                    error: "No se pudo obtener el HLS original",
                    code: error.code ?? null,
                });
            }
    
            res.destroy(error);
        }
    }
    
    
    // Sirve únicamente segmentos generados por FFmpeg para esta sesión.
    export async function streamCuevanaNormalizedResource(req, res) {
        try {
            const { session, source } = resolvePlaybackSession(
                req.params.id
            );
    
            if (
                session.contentType === "episode" ||
                source.pluginId !== "cuevanapro" ||
                source.format !== "hls" ||
                source.deliveryType !== "hls"
            ) {
                return res.status(404).end();
            }
    
            const filename = String(req.params.file ?? "");
    
            if (
                !/^[a-zA-Z0-9._-]+$/.test(filename) ||
                filename.includes("..") ||
                !filename.endsWith(".ts")
            ) {
                return res.status(400).end();
            }
    
            const filePath = await getCuevanaNormalizedFile(
                session.id,
                filename
            );
    
            if (!filePath) {
                return res.status(404).end();
            }
    
            const stream = createReadStream(filePath);
    
            res.status(200);
            res.setHeader("Content-Type", "video/mp2t");
            res.setHeader("Cache-Control", "private, max-age=3600");
    
            stream.on("error", error => {
                console.error("[CUEVANA NORMALIZED SEGMENT]", {
                    message: error.message,
                    sessionId: session.id,
                    filename,
                });
    
                if (!res.headersSent) {
                    res.status(404).end();
                } else {
                    res.destroy(error);
                }
            });
    
            res.on("close", () => {
                if (!res.writableEnded) stream.destroy();
            });
    
            if (req.method === "HEAD") {
                stream.destroy();
                return res.end();
            }
    
            return stream.pipe(res);
    
        } catch (error) {
            console.error("[CUEVANA NORMALIZED RESOURCE]", {
                message: error.message,
                code: error.code,
            });
    
            if (!res.headersSent) {
                return res.status(502).json({
                    error: "No se pudo obtener el segmento corregido",
                    code: error.code ?? null,
                });
            }
    
            res.destroy(error);
        }
    }
    
    
    // Sirve únicamente segmentos creados por el remultiplexador Fastream
// de la sesión. El nombre de archivo se valida y la ruta queda confinada
// al directorio temporal administrado por el servicio.
export async function streamSeriesMetroFastreamRemuxedResource(req, res) {
    try {
        const { session, source } = resolvePlaybackSession(req.params.id);

        if (!isSeriesMetroFastreamHlsSource(source)) {
            return res.status(404).end();
        }

        const filename = String(req.params.file ?? "");

        if (
            !/^[a-zA-Z0-9._-]+$/.test(filename) ||
            filename.includes("..") ||
            !filename.endsWith(".ts")
        ) {
            return res.status(400).end();
        }

        const filePath = await getSeriesMetroFastreamRemuxedFile(
            session.id,
            filename
        );

        if (!filePath) {
            return res.status(404).end();
        }

        const stream = createReadStream(filePath);

        res.status(200);
        res.setHeader("Content-Type", "video/mp2t");
        res.setHeader("Cache-Control", "private, max-age=3600");

        stream.on("error", error => {
            console.error("[SERIESMETRO FASTREAM REMUXED RESOURCE]", {
                message: error.message,
                sessionId: session.id,
                filename,
            });

            if (!res.headersSent) {
                res.status(404).end();
            } else {
                res.destroy(error);
            }
        });

        res.on("close", () => {
            if (!res.writableEnded) stream.destroy();
        });

        if (req.method === "HEAD") {
            stream.destroy();
            return res.end();
        }

        return stream.pipe(res);

    } catch (error) {
        console.error("[SERIESMETRO FASTREAM REMUXED RESOURCE ERROR]", {
            message: error.message,
            code: error.code,
        });

        if (!res.headersSent) {
            return res.status(502).json({
                error: "No se pudo obtener el segmento remultiplexado",
                code: error.code ?? null,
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
                    source,
                    session.id,
                    result
                );
            }
    
            if (
                isInvalidHlsResourceContentType(contentType)
            ) {
                //console.warn(
                //    "[HLS RESOURCE] Recurso multimedia inválido:",
                //    {
                //        resourceId: req.params.resourceId,
                //        provider: source.provider,
                //        pluginId: source.pluginId,
                //        hostname: new URL(resource.url).hostname,
                //        contentType,
                //        status: result.response.statusCode,
                //    }
                //);
    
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