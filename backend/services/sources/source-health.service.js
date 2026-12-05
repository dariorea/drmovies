
import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import {
    getStoredSource,
    updateStoredSource,
} from "./source-store.service.js";

import { isPublicIP } from "./source-validator.service.js";

const REQUEST_TIMEOUT = 10000;
const MAX_REDIRECTS = 3;
const MAX_SAMPLE_SIZE = 4096;

const ALLOWED_HEADERS = new Set([
    "Referer",
    "Origin",
    "User-Agent",
    "Accept",
    "Accept-Language",
]);

function detectFormat(buffer, contentType = "") {
    const text = buffer.toString("utf8").trimStart();
    const type = contentType.toLowerCase();

    if (
        text.startsWith("#EXTM3U") ||
        type.includes("mpegurl")
    ) {
        return "hls";
    }

    if (
        text.includes("<MPD") ||
        type.includes("dash+xml")
    ) {
        return "dash";
    }

    if (
        buffer.length >= 8 &&
        buffer.toString("ascii", 4, 8) === "ftyp"
    ) {
        return "mp4";
    }

    return null;
}

async function resolvePublicHost(hostname) {
    if (!hostname || isIP(hostname)) {
        throw new Error("HOST_NOT_ALLOWED");
    }

    const normalizedHostname = hostname
        .toLowerCase()
        .replace(/\.$/, "");

    if (
        normalizedHostname === "localhost" ||
        normalizedHostname.endsWith(".localhost") ||
        normalizedHostname.endsWith(".local") ||
        normalizedHostname.endsWith(".internal")
    ) {
        throw new Error("HOST_NOT_ALLOWED");
    }

    let addresses;

    try {
        addresses = await lookup(normalizedHostname, {
            all: true,
            verbatim: true,
        });
    } catch {
        throw new Error("DNS_RESOLUTION_FAILED");
    }

    if (
        !addresses.length ||
        addresses.some(entry => !isPublicIP(entry.address))
    ) {
        throw new Error("UNSAFE_IP_ADDRESS");
    }

    return addresses[0];
}

function getRequestHeaders(headers = {}, sameOrigin = true) {
    const result = {
        Range: `bytes=0-${MAX_SAMPLE_SIZE - 1}`,
        "User-Agent": "DRMovies-SourceChecker/1.0",
        Accept: "*/*",
    };

    for (const [name, value] of Object.entries(headers)) {
        if (!ALLOWED_HEADERS.has(name)) continue;

        if (
            !sameOrigin &&
            ["Referer", "Origin"].includes(name)
        ) {
            continue;
        }

        if (
            typeof value !== "string" ||
            !value.trim() ||
            /[\r\n\0]/.test(value)
        ) {
            continue;
        }

        result[name] = value;
    }

    return result;
}

async function requestSample(
    url,
    headers,
    originalOrigin
) {
    const parsedUrl = new URL(url);

    if (!["http:", "https:"].includes(parsedUrl.protocol)) {
        throw new Error("INVALID_PROTOCOL");
    }

    if (parsedUrl.username || parsedUrl.password) {
        throw new Error("INVALID_URL_CREDENTIALS");
    }

    if (parsedUrl.port) {
        throw new Error("INVALID_PORT");
    }

    const hostname = parsedUrl.hostname.toLowerCase();

    const resolved = await resolvePublicHost(hostname);

    const transport = parsedUrl.protocol === "https:"
        ? https
        : http;

    const sameOrigin = parsedUrl.origin === originalOrigin;

    return new Promise((resolve, reject) => {
        let settled = false;

        const finish = (error, result) => {
            if (settled) return;

            settled = true;

            if (error) reject(error);
            else resolve(result);
        };

        const request = transport.request(parsedUrl, {
            method: "GET",
            headers: getRequestHeaders(headers, sameOrigin),

            lookup: (_hostname, options, callback) => {
                if (options?.all) {
                    callback(null, [{
                        address: resolved.address,
                        family: resolved.family,
                    }]);
                } else {
                    callback(
                        null,
                        resolved.address,
                        resolved.family
                    );
                }
            },

            servername: hostname,
        }, response => {
            const statusCode = response.statusCode ?? 0;
            const responseHeaders = response.headers;
            const chunks = [];
            let totalSize = 0;

            response.on("data", chunk => {
                const remaining = MAX_SAMPLE_SIZE - totalSize;
                const sample = chunk.subarray(0, remaining);

                if (sample.length) {
                    chunks.push(sample);
                    totalSize += sample.length;
                }

                if (totalSize >= MAX_SAMPLE_SIZE) {
                    finish(null, {
                        statusCode,
                        headers: responseHeaders,
                        buffer: Buffer.concat(chunks),
                    });

                    response.destroy();
                }
            });

            response.on("end", () => {
                finish(null, {
                    statusCode,
                    headers: responseHeaders,
                    buffer: Buffer.concat(chunks),
                });
            });

            response.on("error", error => {
                if (!settled) finish(error);
            });
        });

        request.setTimeout(REQUEST_TIMEOUT, () => {
            request.destroy(new Error("REQUEST_TIMEOUT"));
        });

        request.on("error", error => {
            finish(error);
        });

        request.end();
    });
}

export async function checkSourceHealth(sourceId) {
    const source = getStoredSource(sourceId);

    if (!source) {
        throw new Error("SOURCE_NOT_FOUND");
    }
    if (
        source.format === "iframe" &&
        source.deliveryType === "iframe"
    ) {
        const checkedAt = Date.now();
    
        const updatedSource = updateStoredSource(sourceId, {
            status: "embedded",
            checkedAt,
            detectedFormat: "iframe",
            healthError: null,
        });
    
        if (!updatedSource) {
            throw new Error("SOURCE_EXPIRED");
        }
    
        return {
            id: sourceId,
            status: "embedded",
            provider: source.provider,
            quality: source.quality,
            format: source.format,
            detectedFormat: "iframe",
            checkedAt,
        };
    }

    if (
        source.requiresProxy === true ||
        source.status === "proxy_required"
    ) {
        return {
            id: sourceId,
            status: "proxy_required",
            provider: source.provider,
            quality: source.quality,
            format: source.format,
            error: "PROXY_REQUIRED",
            checkedAt: Date.now(),
        };
    }

    try {
        let currentUrl = source.url;
        let response;

        const originalOrigin = new URL(source.url).origin;
        const headers = source.headers ?? {};

        for (
            let redirects = 0;
            redirects <= MAX_REDIRECTS;
            redirects++
        ) {
            response = await requestSample(
                currentUrl,
                headers,
                originalOrigin
            );

            const statusCode = response.statusCode;

            if ([301, 302, 303, 307, 308].includes(statusCode)) {
                const location = response.headers.location;

                if (!location) {
                    throw new Error("REDIRECT_WITHOUT_LOCATION");
                }

                if (redirects === MAX_REDIRECTS) {
                    throw new Error("TOO_MANY_REDIRECTS");
                }

                const nextUrl = new URL(location, currentUrl);

                if (
                    !["http:", "https:"].includes(nextUrl.protocol) ||
                    nextUrl.username ||
                    nextUrl.password ||
                    nextUrl.port
                ) {
                    throw new Error("INVALID_REDIRECT_URL");
                }

                // Se validará DNS/IP nuevamente al solicitar
                // el destino de la redirección.
                currentUrl = nextUrl.toString();
                continue;
            }

            break;
        }

        if (![200, 206].includes(response.statusCode)) {
            throw new Error(`HTTP_${response.statusCode}`);
        }

        const contentType = response.headers["content-type"] ?? "";

        const detectedFormat = detectFormat(
            response.buffer,
            contentType
        );

        if (!detectedFormat) {
            throw new Error("UNKNOWN_CONTENT_FORMAT");
        }

        if (detectedFormat !== source.format) {
            throw new Error("FORMAT_MISMATCH");
        }

        const checkedAt = Date.now();

        const updatedSource = updateStoredSource(sourceId, {
            status: "available",
            checkedAt,
            detectedFormat,
            httpStatus: response.statusCode,
            healthError: null,
        });

        if (!updatedSource) {
            throw new Error("SOURCE_EXPIRED");
        }

        return {
            id: sourceId,
            status: "available",
            provider: source.provider,
            quality: source.quality,
            format: source.format,
            detectedFormat,
            httpStatus: response.statusCode,
            checkedAt,
        };

    } catch (error) {
        const checkedAt = Date.now();

        const updatedSource = updateStoredSource(sourceId, {
            status: "unavailable",
            checkedAt,
            healthError: error.message,
        });

        return {
            id: sourceId,
            status: "unavailable",
            provider: source.provider,
            quality: source.quality,
            format: source.format,
            error: updatedSource
                ? error.message
                : "SOURCE_EXPIRED",
            checkedAt,
        };
    }
}
