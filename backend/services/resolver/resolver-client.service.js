import http from "node:http";
import https from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

import { isPublicIP } from "../sources/source-validator.service.js";

const DEFAULT_TIMEOUT = 10000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;
const MAX_BODY_BYTES = 32 * 1024;

const ALLOWED_HEADERS = {
    referer: "Referer",
    origin: "Origin",
    "user-agent": "User-Agent",
    accept: "Accept",
    "accept-language": "Accept-Language",
};

function createError(code, message = code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function normalizeHeaders(headers = {}) {
    if (
        !headers ||
        typeof headers !== "object" ||
        Array.isArray(headers)
    ) {
        throw createError("INVALID_RESOLVER_HEADERS");
    }

    const entries = Object.entries(headers);

    if (entries.length > 8) {
        throw createError("TOO_MANY_RESOLVER_HEADERS");
    }

    const normalized = {
        "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        Accept: "*/*",
        "Accept-Encoding": "identity",
    };

    for (const [rawName, rawValue] of entries) {
        const name = rawName.toLowerCase();
        const canonicalName = ALLOWED_HEADERS[name];

        if (!canonicalName) {
            throw createError("UNSUPPORTED_RESOLVER_HEADER");
        }

        if (
            typeof rawValue !== "string" ||
            !rawValue.trim() ||
            rawValue.length > 2048 ||
            /[\r\n\0]/.test(rawValue)
        ) {
            throw createError("INVALID_RESOLVER_HEADER_VALUE");
        }

        const value = rawValue.trim();

        if (name === "referer" || name === "origin") {
            let parsed;

            try {
                parsed = new URL(value);
            } catch {
                throw createError("INVALID_RESOLVER_HEADER_URL");
            }

            if (
                !["http:", "https:"].includes(parsed.protocol) ||
                parsed.username ||
                parsed.password
            ) {
                throw createError("INVALID_RESOLVER_HEADER_URL");
            }

            normalized[canonicalName] =
                name === "origin"
                    ? parsed.origin
                    : parsed.toString();

            continue;
        }

        normalized[canonicalName] = value;
    }

    return normalized;
}

function normalizeMethod(method) {
    if (typeof method !== "string") {
        throw createError("INVALID_RESOLVER_METHOD");
    }

    const normalized = method.toUpperCase();

    if (!["GET", "POST"].includes(normalized)) {
        throw createError("UNSUPPORTED_RESOLVER_METHOD");
    }

    return normalized;
}

function normalizeBody(body, method) {
    if (body === undefined || body === null) {
        return Buffer.alloc(0);
    }

    if (method !== "POST") {
        throw createError("RESOLVER_BODY_REQUIRES_POST");
    }

    if (typeof body !== "string" && !Buffer.isBuffer(body)) {
        throw createError("INVALID_RESOLVER_BODY");
    }

    const normalized = Buffer.isBuffer(body)
        ? body
        : Buffer.from(body, "utf8");

    if (normalized.length > MAX_BODY_BYTES) {
        throw createError("RESOLVER_BODY_TOO_LARGE");
    }

    return normalized;
}

function normalizeResolverHostname(rawHostname) {
    let hostname = String(rawHostname ?? "")
        .toLowerCase()
        .replace(/\.$/, "");

    // WHATWG URL devuelve los IPv6 literales entre corchetes.
    if (hostname.startsWith("[") && hostname.endsWith("]")) {
        hostname = hostname.slice(1, -1);
    }

    return hostname;
}

function isBlockedResolverHostname(hostname) {
    return (
        !hostname ||
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal") ||
        hostname.endsWith(".test") ||
        hostname.endsWith(".invalid")
    );
}

function isValidResolverDnsName(hostname) {
    if (
        typeof hostname !== "string" ||
        hostname.length > 253 ||
        !hostname.includes(".")
    ) {
        return false;
    }

    const labels = hostname.split(".");

    return labels.every(label =>
        label.length >= 1 &&
        label.length <= 63 &&
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
    );
}

async function validateTarget(value) {
    let url;

    try {
        url = new URL(value);
    } catch {
        throw createError("INVALID_RESOLVER_URL");
    }

    if (!["http:", "https:"].includes(url.protocol)) {
        throw createError("UNSUPPORTED_RESOLVER_PROTOCOL");
    }

    // Se mantienen bloqueadas las credenciales y los puertos no estándar.
    // Los puertos web predeterminados quedan normalizados por URL y no
    // aparecen en url.port.
    if (url.username || url.password || url.port) {
        throw createError("INVALID_RESOLVER_URL");
    }

    const hostname = normalizeResolverHostname(url.hostname);

    if (isBlockedResolverHostname(hostname)) {
        console.warn("[RESOLVER TARGET REJECTED]", {
            hostname,
            reason: "LOCAL_OR_RESERVED_HOSTNAME",
        });
        throw createError("BLOCKED_RESOLVER_HOST");
    }

    const ipVersion = isIP(hostname);

    // Se aceptan IP públicas literales, pero nunca se omite la
    // comprobación de rangos privados o reservados.
    if (ipVersion) {
        if (!isPublicIP(hostname)) {
            console.warn("[RESOLVER TARGET REJECTED]", {
                hostname,
                reason: "NON_PUBLIC_IP_LITERAL",
            });
            throw createError("BLOCKED_RESOLVER_IP");
        }

        return {
            url,
            address: hostname,
            family: ipVersion,
        };
    }

    // No existe allowlist de proveedores: cualquier FQDN válido,
    // incluidos dominios nuevos, CDNs y subdominios, puede continuar.
    if (!isValidResolverDnsName(hostname)) {
        console.warn("[RESOLVER TARGET REJECTED]", {
            hostname,
            reason: "INVALID_DNS_HOSTNAME",
        });
        throw createError("BLOCKED_RESOLVER_HOST");
    }

    let addresses;

    try {
        addresses = await dnsLookup(hostname, {
            all: true,
            verbatim: true,
        });
    } catch {
        throw createError("RESOLVER_DNS_FAILED");
    }

    // Si una sola respuesta DNS es privada o reservada, se bloquea
    // el host completo para evitar DNS mixto o respuestas usadas para SSRF.
    if (
        !addresses.length ||
        addresses.some(entry => !isPublicIP(entry.address))
    ) {
        console.warn("[RESOLVER TARGET REJECTED]", {
            hostname,
            reason: "DNS_CONTAINS_NON_PUBLIC_IP",
        });
        throw createError("BLOCKED_RESOLVER_IP");
    }

    const selected = addresses[0];

    return {
        url,
        address: selected.address,
        family: isIP(selected.address),
    };
}
function requestOnce(
    url,
    address,
    family,
    headers,
    {
        method,
        body,
        timeoutMs,
        maxBytes,
        signal,
    }
) {
    return new Promise((resolve, reject) => {
        const transport = url.protocol === "https:"
            ? https
            : http;

        let settled = false;
        let totalBytes = 0;
        const chunks = [];

        const finish = (error, result) => {
            if (settled) return;

            settled = true;

            if (signal) {
                signal.removeEventListener("abort", onAbort);
            }

            if (error) {
                reject(error);
            } else {
                resolve(result);
            }
        };

        const onAbort = () => {
            req.destroy(createError("RESOLVER_ABORTED"));
        };

        const req = transport.request(url, {
            method,
            headers: {
                ...headers,
                ...(method === "POST"
                    ? {
                        "Content-Length": body.length,
                    }
                    : {}),
            },

            lookup: (_hostname, options, callback) => {
                if (options?.all) {
                    callback(null, [
                        { address, family },
                    ]);
                    return;
                }

                callback(null, address, family);
            },
        }, res => {
            const responseHeaders = res.headers;
            const statusCode = res.statusCode || 0;

            const isRedirect = [
                301,
                302,
                303,
                307,
                308,
            ].includes(statusCode);

            res.on("error", error => finish(error));

            if (isRedirect) {
                res.resume();

                res.on("end", () => {
                    finish(null, {
                        statusCode,
                        headers: responseHeaders,
                        body: Buffer.alloc(0),
                        url: url.toString(),
                    });
                });

                return;
            }

            res.on("data", chunk => {
                totalBytes += chunk.length;

                if (totalBytes > maxBytes) {
                    res.destroy(
                        createError("RESOLVER_RESPONSE_TOO_LARGE")
                    );
                    return;
                }

                chunks.push(chunk);
            });

            res.on("end", () => {
                finish(null, {
                    statusCode,
                    headers: responseHeaders,
                    body: Buffer.concat(chunks),
                    url: url.toString(),
                });
            });
        });

        req.on("error", error => finish(error));

        req.setTimeout(timeoutMs, () => {
            req.destroy(createError("RESOLVER_TIMEOUT"));
        });

        if (signal) {
            if (signal.aborted) {
                onAbort();
                return;
            }

            signal.addEventListener("abort", onAbort, {
                once: true,
            });
        }

        req.end(method === "POST" ? body : undefined);
    });
}
export async function requestBuffer(
    value,
    {
        method = "GET",
        body,
        headers = {},
        timeoutMs = DEFAULT_TIMEOUT,
        maxBytes = DEFAULT_MAX_BYTES,
        maxRedirects = DEFAULT_MAX_REDIRECTS,
        redirect = "follow",
        signal,
    } = {}
) {
    const normalizedMethod = normalizeMethod(method);
    const normalizedBody = normalizeBody(body, normalizedMethod);
    const normalizedHeaders = normalizeHeaders(headers);

    if (
        !Number.isInteger(timeoutMs) ||
        timeoutMs < 1000 ||
        timeoutMs > 30000
    ) {
        throw createError("INVALID_RESOLVER_TIMEOUT");
    }

    if (
        !Number.isInteger(maxBytes) ||
        maxBytes < 1 ||
        maxBytes > 10 * 1024 * 1024
    ) {
        throw createError("INVALID_RESOLVER_MAX_BYTES");
    }

    if (
        !Number.isInteger(maxRedirects) ||
        maxRedirects < 0 ||
        maxRedirects > 5
    ) {
        throw createError("INVALID_RESOLVER_REDIRECT_LIMIT");
    }

    if (!["follow", "manual"].includes(redirect)) {
        throw createError("INVALID_RESOLVER_REDIRECT_MODE");
    }

    let currentUrl = value;
    let currentHeaders = { ...normalizedHeaders };
    let currentMethod = normalizedMethod;
    let currentBody = normalizedBody;

    for (let redirectCount = 0; ; redirectCount++) {
        if (signal?.aborted) {
            throw createError("RESOLVER_ABORTED");
        }

        // Cada destino, incluido cada salto de redirección, se valida.
        const target = await validateTarget(currentUrl);

        const response = await requestOnce(
            target.url,
            target.address,
            target.family,
            currentHeaders,
            {
                method: currentMethod,
                body: currentBody,
                timeoutMs,
                maxBytes,
                signal,
            }
        );

        const isRedirect = [
            301,
            302,
            303,
            307,
            308,
        ].includes(response.statusCode);

        if (isRedirect && redirect === "manual") {
            return response;
        }

        if (!isRedirect) {
            return response;
        }

        const location = response.headers.location;

        if (!location) {
            throw createError("RESOLVER_REDIRECT_WITHOUT_LOCATION");
        }

        if (redirectCount >= maxRedirects) {
            throw createError("RESOLVER_TOO_MANY_REDIRECTS");
        }

        let nextUrl;

        try {
            nextUrl = new URL(location, target.url);
        } catch {
            throw createError("INVALID_RESOLVER_REDIRECT");
        }

        if (
            target.url.protocol === "https:" &&
            nextUrl.protocol !== "https:"
        ) {
            throw createError("RESOLVER_HTTPS_DOWNGRADE");
        }

        if (nextUrl.origin !== target.url.origin) {
            delete currentHeaders.Referer;
            delete currentHeaders.Origin;
        }

        // Un POST no debe reenviarse automáticamente a otro destino.
        if (currentMethod === "POST") {
            throw createError("RESOLVER_POST_REDIRECT_BLOCKED");
        }

        currentUrl = nextUrl.toString();
    }
}

export async function requestText(value, options = {}) {
    const response = await requestBuffer(value, options);

    return {
        ...response,
        body: response.body.toString("utf8"),
    };
}