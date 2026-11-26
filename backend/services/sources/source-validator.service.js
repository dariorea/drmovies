
import ipaddr from "ipaddr.js";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const SUPPORTED_FORMATS = new Set(["mp4", "hls", "dash"]);

const ALLOWED_HEADERS = {
    referer: "Referer",
    origin: "Origin",
    "user-agent": "User-Agent",
    accept: "Accept",
    "accept-language": "Accept-Language",
};

const QUALITY_ORDER = {
    "4k": 4,
    "2160p": 4,
    "1080p": 3,
    "720p": 2,
    "480p": 1,
    "360p": 0,
};

export function isPublicIP(address) {
    try {
        const parsed = ipaddr.process(address);

        return parsed.range() === "unicast";
    } catch {
        return false;
    }
}

function normalizeHeaders(headers) {
    if (headers === undefined || headers === null) {
        return {};
    }

    if (
        typeof headers !== "object" ||
        Array.isArray(headers)
    ) {
        throw new Error("INVALID_SOURCE_HEADERS");
    }

    const normalized = {};
    const entries = Object.entries(headers);

    if (entries.length > 8) {
        throw new Error("TOO_MANY_SOURCE_HEADERS");
    }

    for (const [rawName, rawValue] of entries) {
        const name = String(rawName).toLowerCase();
        const canonicalName = ALLOWED_HEADERS[name];

        if (!canonicalName) {
            throw new Error("UNSUPPORTED_SOURCE_HEADER");
        }

        if (typeof rawValue !== "string") {
            throw new Error("INVALID_SOURCE_HEADER_VALUE");
        }

        const value = rawValue.trim();

        if (
            !value ||
            value.length > 2048 ||
            /[\r\n\0]/.test(value)
        ) {
            throw new Error("INVALID_SOURCE_HEADER_VALUE");
        }

        if (name === "referer" || name === "origin") {
            let parsed;

            try {
                parsed = new URL(value);
            } catch {
                throw new Error("INVALID_SOURCE_HEADER_URL");
            }

            if (
                !["http:", "https:"].includes(parsed.protocol) ||
                parsed.username ||
                parsed.password
            ) {
                throw new Error("INVALID_SOURCE_HEADER_URL");
            }

            normalized[canonicalName] =
                name === "origin" ? parsed.origin : parsed.toString();

            continue;
        }

        normalized[canonicalName] = value;
    }

    return normalized;
}

export async function normalizeSource(source) {
    if (!source || typeof source !== "object") return null;
    if (typeof source.url !== "string") return null;

    let url;

    try {
        url = new URL(source.url);
    } catch {
        return null;
    }

    if (!["http:", "https:"].includes(url.protocol)) {
        return null;
    }

    if (url.username || url.password) {
        return null;
    }

    // Solo aceptamos los puertos HTTP y HTTPS predeterminados.
    if (url.port) {
        return null;
    }

    const hostname = url.hostname
        .toLowerCase()
        .replace(/\.$/, "");

    if (!hostname || isIP(hostname)) {
        return null;
    }

    // Evitamos nombres locales y dominios internos.
    if (
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal")
    ) {
        return null;
    }

    // Aceptamos cualquier dominio, pero solamente si
    // todas sus direcciones DNS son IP públicas.
    let addresses;

    try {
        addresses = await lookup(hostname, {
            all: true,
            verbatim: true,
        });
    } catch {
        return null;
    }

    if (
        !addresses.length ||
        addresses.some(entry => !isPublicIP(entry.address))
    ) {
        return null;
    }

    const format = String(source.format || "").toLowerCase();

    if (!SUPPORTED_FORMATS.has(format)) {
        return null;
    }

    let headers;

    try {
        headers = normalizeHeaders(source.headers);
    } catch {
        return null;
    }

    return {
        url: url.toString(),
        quality: source.quality || "Desconocida",
        language: source.language || "Desconocido",
        format,
        provider: source.provider || "Desconocido",
        headers,

        requiresProxy: source.requiresProxy === true,
        deliveryType: source.deliveryType || null,

        providerTtl:
            Number.isInteger(source.ttl) &&
            source.ttl > 0 &&
            source.ttl <= 86400
                ? source.ttl
                : null,
    };
}

export function getQualityScore(quality) {
    return QUALITY_ORDER[String(quality).toLowerCase()] ?? -1;
}
