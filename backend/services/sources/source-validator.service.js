import ipaddr from "ipaddr.js";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import {
    FILELIONS_HOSTS,
} from "../resolver/extractors/filelions.extractor.js";

import {
    FASTREAM_HOSTS,
    STREAMTAPE_HOSTS,
} from "../resolver/resolver-hosts.constants.js";

const SUPPORTED_FORMATS = new Set(["mp4", "hls", "dash"]);

const RESOLVER_HOSTS = {
    fastream: {
        hosts: FASTREAM_HOSTS,
    },

    vimeos: {
        hosts: new Set(["vimeos.net"]),
    },

    streamtape: {
        hosts: STREAMTAPE_HOSTS,
    },

    streamwish: {
        wish: new Set([
            "streamwish.to",
            "vibuxer.com",
            "iplayerhls.com",
            "playerwish.com",
            "embedwish.com",
        ]),

        vidhide: new Set([
            "vidhide.com",
            "callistanise.com",
            "morencius.com",
            "smoothpre.com",
        ]),
    },
};

const FILELIONS_PATH = /^\/(?:s|v|f|d|e|embed|file|download)\/[a-zA-Z0-9$_.:-]+(?:\/[a-zA-Z0-9$_.:-]+)*\/?$/i;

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

function validateResolverUrl(resolverId, url, hostname) {
    if (resolverId === "fastream") {
        return (
            url.protocol === "https:" &&
            RESOLVER_HOSTS.fastream.hosts.has(hostname) &&
            url.pathname.length > 1 &&
            url.pathname.length <= 512 &&
            url.search.length <= 2048 &&
            !url.hash
        );
    }

    if (resolverId === "vimeos") {
        return (
            url.protocol === "https:" &&
            RESOLVER_HOSTS.vimeos.hosts.has(hostname) &&
            /^\/embed-[a-zA-Z0-9]+\.html$/i.test(url.pathname) &&
            !url.search &&
            !url.hash
        );
    }

    if (resolverId === "streamtape") {
        return (
            url.protocol === "https:" &&
            RESOLVER_HOSTS.streamtape.hosts.has(hostname) &&
            !url.username &&
            !url.password &&
            !url.port &&
            /^\/(?:e|v)\/[a-zA-Z0-9_-]{4,128}\/?$/i.test(url.pathname) &&
            !url.search &&
            !url.hash
        );
    }

    if (resolverId === "streamwish") {
        const isWish = RESOLVER_HOSTS.streamwish.wish.has(hostname);
        const isVidHide = RESOLVER_HOSTS.streamwish.vidhide.has(hostname);

        if (!isWish && !isVidHide) {
            return false;
        }

        const expectedPath = isWish
            ? /^\/e\/[a-zA-Z0-9_-]+\/?$/
            : /^\/v\/[a-zA-Z0-9_-]+\/?$/;

        return (
            url.protocol === "https:" &&
            expectedPath.test(url.pathname) &&
            !url.search &&
            !url.hash
        );
    }

    if (resolverId === "filelions") {
        return (
            url.protocol === "https:" &&
            FILELIONS_HOSTS.has(hostname) &&
            FILELIONS_PATH.test(url.pathname) &&
            !url.pathname.split("/").some(part => part === "..") &&
            !url.search &&
            !url.hash
        );
    }

    return false;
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

    // www. solo se elimina para comparar contra allowlists explícitas.
    const resolverHostname = hostname.replace(/^www\./, "");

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
    const deliveryType = source.deliveryType || null;

    const isResolver =
        format === "resolver" ||
        deliveryType === "resolver";

    if (isResolver) {
        if (
            format !== "resolver" ||
            deliveryType !== "resolver" ||
            source.requiresProxy !== true ||
            !validateResolverUrl(
                source.resolverId,
                url,
                resolverHostname
            )
        ) {
            return null;
        }
    } else if (format === "iframe" || deliveryType === "iframe") {
        const isValidEmbed69 =
            format === "iframe" &&
            deliveryType === "iframe" &&
            url.protocol === "https:" &&
            hostname === "embed69.org" &&
            /^\/f\/tt\d+$/.test(url.pathname) &&
            !url.search &&
            !url.hash;

        if (!isValidEmbed69) {
            return null;
        }
    } else if (!SUPPORTED_FORMATS.has(format)) {
        return null;
    }

    let headers;

    try {
        headers = normalizeHeaders(source.headers);
    } catch {
        return null;
    }

    const normalized = {
        url: url.toString(),

        quality: source.quality || "Desconocida",
        language: source.language || "Desconocido",
        format,

        provider: source.provider || "Desconocido",

        server:
            typeof source.server === "string" && source.server.trim()
                ? source.server.trim().slice(0, 100)
                : null,

        headers,

        requiresProxy: source.requiresProxy === true,
        deliveryType,

        providerTtl: (() => {
            const ttl = source.providerTtl ?? source.ttl;

            return Number.isInteger(ttl) && ttl > 0 && ttl <= 86400
                ? ttl
                : null;
        })(),
    };

    if (isResolver) {
        normalized.resolverId = source.resolverId;

        normalized.resolverProvider =
            typeof source.resolverProvider === "string" &&
            source.resolverProvider.trim()
                ? source.resolverProvider.trim().slice(0, 100)
                : normalized.provider;
    }

    return normalized;
}

export function getQualityScore(quality) {
    return QUALITY_ORDER[String(quality).toLowerCase()] ?? -1;
}

export const sourceValidatorInternals = {
    validateResolverUrl,
};
