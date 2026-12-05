
const ALLOWED_HEADERS = {
    referer: "Referer",
    origin: "Origin",
    "user-agent": "User-Agent",
    accept: "Accept",
    "accept-language": "Accept-Language",
};

function normalizeHeaders(headers = [], referer) {
    if (!Array.isArray(headers) || headers.length > 8) {
        return null;
    }

    const result = {};

    for (const header of headers) {
        if (
            !header ||
            typeof header.name !== "string" ||
            typeof header.value !== "string"
        ) {
            return null;
        }

        const name = header.name.toLowerCase();
        const canonicalName = ALLOWED_HEADERS[name];
        const value = header.value.trim();

        if (
            !canonicalName ||
            !value ||
            value.length > 2048 ||
            /[\r\n\0]/.test(value)
        ) {
            return null;
        }

        result[canonicalName] = value;
    }

    if (referer && !result.Referer) {
        if (typeof referer !== "string") return null;

        result.Referer = referer;
    }

    return result;
}

function normalizeFormat(kind) {
    const format = String(kind || "").toLowerCase();

    if (format === "mp4") return "mp4";
    if (format === "hls") return "hls";

    // DASH queda fuera de esta primera integración.
    return null;
}

function isValidStreamUrl(value) {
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

export function normalizeResolverStreams(
    result,
    { provider = "Resolver" } = {}
) {
    if (!result || !Array.isArray(result.streams)) {
        return [];
    }

    const normalized = [];

    for (const stream of result.streams) {
        if (
            !stream ||
            typeof stream.url !== "string" ||
            !isValidStreamUrl(stream.url)
        ) {
            continue;
        }

        const format = normalizeFormat(stream.kind);

        if (!format) continue;

        const headers = normalizeHeaders(
            stream.headers,
            stream.referer
        );

        if (!headers) continue;

        normalized.push({
            url: new URL(stream.url).toString(),
            quality:
                typeof stream.quality === "string"
                    ? stream.quality
                    : "Desconocida",
            language:
                typeof stream.lang === "string"
                    ? stream.lang
                    : "Desconocido",
            format,
            provider,
            server:
                typeof stream.server === "string"
                    ? stream.server
                    : null,
            headers,
            requiresProxy: true,
            deliveryType: format === "hls" ? "hls" : "file",
        });
    }

    return normalized;
}
