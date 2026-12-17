import {
    FASTREAM_HOSTS,
} from "../../services/resolver/resolver-hosts.constants.js";

const PROVIDER_ID = "seriesmetro";
const PROVIDER_NAME = "SeriesMetro";
const DEFAULT_TTL_SECONDS = 600;
const MAX_TTL_SECONDS = 86400;
const MAX_EMBED_PATH_LENGTH = 512;

const FORMAT_DELIVERY_TYPES = Object.freeze({
    mp4: "file",
    hls: "hls",
    dash: "dash",
});

const ALLOWED_RESOLVER_HEADERS = new Set([
    "referer",
    "origin",
    "user-agent",
    "accept",
    "accept-language",
]);

function createError(code, message) {
    const error = new Error(message || code);
    error.code = code;
    return error;
}

function checkAbort(signal) {
    if (signal?.aborted) {
        throw createError(
            "SERIESMETRO_ABORTED",
            "La consulta de SeriesMetro fue cancelada"
        );
    }
}

function normalizeTmdbId(value) {
    const tmdbId = String(value ?? "").trim();

    if (!/^\d+$/.test(tmdbId)) {
        throw createError("INVALID_TMDB_ID", "El ID de TMDB no es válido");
    }

    return tmdbId;
}

function normalizeEpisodeIdentity({ tmdbId, season, episode } = {}) {
    const normalizedTmdbId = normalizeTmdbId(tmdbId);
    const seasonInput = typeof season === "string" ? season.trim() : season;
    const episodeInput = typeof episode === "string" ? episode.trim() : episode;
    const normalizedSeason = Number(seasonInput);
    const normalizedEpisode = Number(episodeInput);

    if (
        seasonInput === "" ||
        !Number.isSafeInteger(normalizedSeason) ||
        normalizedSeason < 0
    ) {
        throw createError("INVALID_SEASON", "La temporada no es válida");
    }

    if (
        episodeInput === "" ||
        !Number.isSafeInteger(normalizedEpisode) ||
        normalizedEpisode < 1
    ) {
        throw createError("INVALID_EPISODE", "El episodio no es válido");
    }

    return {
        tmdbId: normalizedTmdbId,
        season: normalizedSeason,
        episode: normalizedEpisode,
    };
}

function cleanLabel(value, fallback, maxLength = 80) {
    if (typeof value !== "string") return fallback;

    const normalized = value.trim().replace(/[\r\n\0]/g, " ").slice(0, maxLength);
    return normalized || fallback;
}

function normalizeLanguage(value) {
    const language = String(value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();

    if (!language) return "Desconocido";

    if (/\b(latino|latam|latin american|es 419|es419|lat)\b/.test(language)) {
        return "Latino";
    }

    if (/\b(castellano|espanol|spanish|es es|eses)\b/.test(language)) {
        return "Español";
    }

    if (/\b(ingles|english)\b/.test(language)) {
        return "Inglés";
    }

    if (/\b(subtitulado|subtitled|subtitles|vose|vo subtitles)\b/.test(language)) {
        return "Subtitulado";
    }

    return "Desconocido";
}

function normalizeResolverHeaders(rawHeaders, rawReferer = null) {
    if (rawHeaders === undefined || rawHeaders === null) {
        rawHeaders = {};
    }

    if (
        typeof rawHeaders !== "object" ||
        Array.isArray(rawHeaders) ||
        Object.getPrototypeOf(rawHeaders) !== Object.prototype
    ) {
        return null;
    }

    const entries = Object.entries(rawHeaders);
    if (entries.length > 8) return null;

    const headers = {};

    for (const [rawName, rawValue] of entries) {
        const name = String(rawName).toLowerCase();

        if (!ALLOWED_RESOLVER_HEADERS.has(name)) {
            return null;
        }

        if (typeof rawValue !== "string") {
            return null;
        }

        const value = rawValue.trim();

        if (
            !value ||
            value.length > 2048 ||
            /[\r\n\0]/.test(value)
        ) {
            return null;
        }

        if (name === "referer" || name === "origin") {
            let parsed;

            try {
                parsed = new URL(value);
            } catch {
                return null;
            }

            if (
                parsed.protocol !== "https:" ||
                parsed.username ||
                parsed.password
            ) {
                return null;
            }

            headers[name] = name === "origin"
                ? parsed.origin
                : parsed.toString();
        } else {
            headers[name] = value;
        }
    }

    if (rawReferer !== null && rawReferer !== undefined && !headers.referer) {
        if (typeof rawReferer !== "string") return null;

        const referer = rawReferer.trim();
        if (!referer || referer.length > 2048 || /[\r\n\0]/.test(referer)) {
            return null;
        }

        let parsed;
        try {
            parsed = new URL(referer);
        } catch {
            return null;
        }

        if (
            parsed.protocol !== "https:" ||
            parsed.username ||
            parsed.password
        ) {
            return null;
        }

        headers.referer = parsed.toString();
    }

    return headers;
}

function isFastreamEmbedUrl(value) {
    try {
        const url = new URL(value);
        const hostname = url.hostname
            .toLowerCase()
            .replace(/\.$/, "")
            .replace(/^www\./, "");

        return (
            url.protocol === "https:" &&
            FASTREAM_HOSTS.has(hostname) &&
            !url.username &&
            !url.password &&
            !url.port &&
            url.pathname.length > 1 &&
            url.pathname.length <= MAX_EMBED_PATH_LENGTH &&
            url.search.length <= 2048 &&
            !url.hash
        );
    } catch {
        return false;
    }
}

function normalizeFastreamResolverSource(rawSource) {
    if (
        rawSource.format !== "resolver" ||
        rawSource.deliveryType !== "resolver" ||
        rawSource.resolverId !== "fastream" ||
        rawSource.requiresProxy !== true ||
        typeof rawSource.url !== "string" ||
        !isFastreamEmbedUrl(rawSource.url)
    ) {
        return null;
    }

    const headers = normalizeResolverHeaders(
        rawSource.headers,
        rawSource.referer
    );

    if (!headers) return null;

    const providerTtl = Number(rawSource.providerTtl ?? rawSource.ttl);
    const normalizedTtl = Number.isInteger(providerTtl) &&
        providerTtl > 0 &&
        providerTtl <= MAX_TTL_SECONDS
        ? providerTtl
        : DEFAULT_TTL_SECONDS;

    return {
        url: new URL(rawSource.url).toString(),
        provider: PROVIDER_NAME,
        server: cleanLabel(rawSource.server, "Fastream", 100),
        quality: cleanLabel(rawSource.quality, "Desconocida", 40),
        language: normalizeLanguage(rawSource.language ?? rawSource.lang),
        format: "resolver",
        deliveryType: "resolver",
        resolverId: "fastream",
        resolverProvider: PROVIDER_NAME,
        requiresProxy: true,
        providerTtl: normalizedTtl,
        headers,
    };
}

function normalizeDirectSource(rawSource) {
    if (!rawSource || typeof rawSource !== "object" || Array.isArray(rawSource)) {
        return null;
    }

    // El único resolver admitido por este adaptador es Fastream.
    // No se aceptan iframes ni identificadores de resolver arbitrarios.
    if (
        rawSource.format === "resolver" ||
        rawSource.deliveryType === "resolver" ||
        rawSource.resolverId !== undefined
    ) {
        return normalizeFastreamResolverSource(rawSource);
    }

    if (rawSource.format === "iframe") return null;
    if (typeof rawSource.url !== "string") return null;

    let url;
    try {
        url = new URL(rawSource.url);
    } catch {
        return null;
    }

    if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        url.hash
    ) {
        return null;
    }

    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    if (
        !hostname ||
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal")
    ) {
        return null;
    }

    const format = String(rawSource.format ?? "").trim().toLowerCase();
    const deliveryType = FORMAT_DELIVERY_TYPES[format];

    if (!deliveryType) return null;

    if (
        rawSource.deliveryType !== undefined &&
        rawSource.deliveryType !== null &&
        rawSource.deliveryType !== deliveryType
    ) {
        return null;
    }

    const headers = rawSource.headers;
    if (
        headers !== undefined &&
        (!headers || typeof headers !== "object" || Array.isArray(headers))
    ) {
        return null;
    }

    const providerTtl = Number(rawSource.providerTtl ?? rawSource.ttl);
    const normalizedTtl = Number.isInteger(providerTtl) &&
        providerTtl > 0 &&
        providerTtl <= MAX_TTL_SECONDS
        ? providerTtl
        : DEFAULT_TTL_SECONDS;

    return {
        url: url.toString(),
        provider: PROVIDER_NAME,
        server: cleanLabel(rawSource.server, PROVIDER_NAME, 100),
        quality: cleanLabel(rawSource.quality, "Desconocida", 40),
        language: normalizeLanguage(rawSource.language ?? rawSource.lang),
        format,
        deliveryType,
        requiresProxy: rawSource.requiresProxy !== false,
        providerTtl: normalizedTtl,
        ...(headers ? { headers: { ...headers } } : {}),
    };
}

function getSourceList(result) {
    if (Array.isArray(result)) return result;
    if (result && typeof result === "object" && Array.isArray(result.sources)) {
        return result.sources;
    }
    return [];
}

function assertEnabledAdapter({ catalogClient, isSourceAllowed, enabled }) {
    if (!enabled) return;

    if (
        !catalogClient ||
        typeof catalogClient.searchMovie !== "function" ||
        typeof catalogClient.searchEpisode !== "function"
    ) {
        throw createError(
            "SERIESMETRO_CLIENT_REQUIRED",
            "SeriesMetro necesita un adaptador de catálogo con searchMovie() y searchEpisode()"
        );
    }

    if (typeof isSourceAllowed !== "function") {
        throw createError(
            "SERIESMETRO_SOURCE_POLICY_REQUIRED",
            "SeriesMetro necesita una política explícita para aceptar fuentes"
        );
    }
}

/**
 * Crea el plugin nativo de SeriesMetro.
 *
 * `catalogClient` debe ser un adaptador de una API/interfaz de integración
 * que entregue fuentes directas MP4/HLS/DASH o embeds Fastream declarados
 * explícitamente como { format: "resolver", deliveryType: "resolver",
 * resolverId: "fastream", requiresProxy: true }.
 *
 * Para Fastream, `headers.referer` (o `referer`) debe contener la URL HTTPS
 * de la página de SeriesMetro que aloja el embed. La política
 * `isSourceAllowed` debe aprobar explícitamente cada fuente.
 */
export function createSeriesMetroPlugin({
    catalogClient = null,
    isSourceAllowed = null,
    enabled = false,
} = {}) {
    assertEnabledAdapter({ catalogClient, isSourceAllowed, enabled });

    async function search(contentType, params) {
        const { signal } = params;
        checkAbort(signal);

        if (!enabled) return [];

        const context = contentType === "movie"
            ? { contentType, tmdbId: params.tmdbId }
            : {
                contentType,
                tmdbId: params.tmdbId,
                season: params.season,
                episode: params.episode,
            };

        const method = contentType === "movie"
            ? catalogClient.searchMovie
            : catalogClient.searchEpisode;

        const rawResult = await method.call(catalogClient, {
            ...context,
            signal,
        });

        checkAbort(signal);

        const sources = [];
        const seen = new Set();

        for (const rawSource of getSourceList(rawResult)) {
            checkAbort(signal);

            // Una fuente no se acepta sin aprobación explícita de la política.
            const allowed = await isSourceAllowed(rawSource, context);
            if (allowed !== true) continue;

            const source = normalizeDirectSource(rawSource);
            if (!source) continue;

            const signature = [
                source.url,
                source.format,
                source.resolverId || "",
                source.language,
                source.quality,
            ].join("|");

            if (seen.has(signature)) continue;
            seen.add(signature);
            sources.push(source);
        }

        return sources;
    }

    return {
        id: PROVIDER_ID,
        name: PROVIDER_NAME,
        version: "0.1.0",
        enabled: enabled === true,
        timeoutMs: 15000,
        supportedTypes: ["movie", "episode"],

        async searchMovie({ tmdbId, signal } = {}) {
            checkAbort(signal);
            const normalizedTmdbId = normalizeTmdbId(tmdbId);
            return search("movie", {
                tmdbId: normalizedTmdbId,
                signal,
            });
        },

        async searchEpisode({ tmdbId, season, episode, signal } = {}) {
            checkAbort(signal);
            const identity = normalizeEpisodeIdentity({ tmdbId, season, episode });
            return search("episode", {
                ...identity,
                signal,
            });
        },
    };
}

// Objeto exportado para inspección/registro futuro. Permanece desactivado
// y no se registra automáticamente en initialize-plugins.js.
export const seriesMetroPlugin = createSeriesMetroPlugin();

export const seriesMetroInternals = {
    normalizeLanguage,
    normalizeDirectSource,
    normalizeFastreamResolverSource,
    normalizeEpisodeIdentity,
    getSourceList,
};
