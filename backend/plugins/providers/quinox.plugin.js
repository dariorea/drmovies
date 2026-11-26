
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const quinoxScraper = require("./quinox.scraper.cjs");

const ALLOWED_FORMATS = new Set([
    "mp4",
    "hls",
    "dash",
]);

const ALLOWED_HEADERS = new Map([
    ["referer", "Referer"],
    ["origin", "Origin"],
    ["user-agent", "User-Agent"],
    ["accept", "Accept"],
    ["accept-language", "Accept-Language"],
]);

function normalizeHeaders(rawHeaders = {}) {
    const headers = {};

    for (const [rawName, rawValue] of Object.entries(rawHeaders)) {
        const name = ALLOWED_HEADERS.get(rawName.toLowerCase());

        if (!name || typeof rawValue !== "string") continue;

        const value = rawValue.trim();

        if (!value || /[\r\n\0]/.test(value)) continue;

        headers[name] = value;
    }

    return headers;
}

function normalizeLanguage(value) {
    const language = String(value || "").trim().toLowerCase();

    if (!language || language === "original") return "original";

    if (
        language.includes("latin american spanish") ||
        language === "spanish" ||
        language === "es"
    ) {
        return "es";
    }

    if (
        language.includes("brazilian portuguese") ||
        language === "portuguese"
    ) {
        return "pt-BR";
    }

    if (language === "english") return "en";
    if (language === "japanese") return "ja";
    if (language === "hindi") return "hi";

    return language;
}

function normalizeSource(stream) {
    if (!stream || typeof stream.url !== "string") {
        return null;
    }

    let parsedUrl;

    try {
        parsedUrl = new URL(stream.url);
    } catch {
        return null;
    }

    if (!["http:", "https:"].includes(parsedUrl.protocol)) {
        return null;
    }

    if (parsedUrl.username || parsedUrl.password || parsedUrl.port) {
        return null;
    }

    const format = String(stream.format || "").toLowerCase();

    if (!ALLOWED_FORMATS.has(format)) {
        return null;
    }

    return {
        url: parsedUrl.toString(),
        quality: String(stream.quality || "Auto"),
        language: normalizeLanguage(stream.language),
        format,
        provider: "VidNest",
        headers: normalizeHeaders(stream.headers),
        requiresProxy: false,
        deliveryType: format === "hls" ? "hls" : "file",
    };
}

export const quinoxPlugin = {
    id: "quinox",
    name: "Quinox",
    enabled: true,
    timeoutMs: 30000,

    async searchMovie({ tmdbId, signal }) {
        if (!/^\d+$/.test(String(tmdbId))) {
            return [];
        }

        if (signal?.aborted) {
            return [];
        }

        const streams = await quinoxScraper.getStreams(
            String(tmdbId),
            "movie",
            null,
            null,
            { signal }
        );

        if (signal?.aborted || !Array.isArray(streams)) {
            return [];
        }

        const results = [];
        const seen = new Set();

        for (const stream of streams) {
            const source = normalizeSource(stream);

            if (!source) continue;

            const key = [
                source.url,
                source.format,
                source.language,
            ].join("|");

            if (seen.has(key)) continue;

            seen.add(key);
            results.push(source);
        }

        return results;
    },
};
