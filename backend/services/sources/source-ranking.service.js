const STATUS_SCORE = {
    available: 10000,
    unverified: 0,
    unavailable: -10000,
};

const QUALITY_SCORE = {
    "4k": 400,
    "2160p": 400,
    "1080p": 300,
    "720p": 200,
    "480p": 100,
    "360p": 50,
};

function normalizeLanguage(language) {
    const current = String(language || "")
        .trim()
        .toLowerCase();

    if (!current) return "";

    // Etiquetas utilizadas por Embed69.
    if (["lat", "latino", "latam"].includes(current)) {
        return "es-419";
    }

    if (["esp", "cast", "castellano"].includes(current)) {
        return "es-es";
    }

    if (["sub", "subs", "vose"].includes(current)) {
        return "es-sub";
    }

    return current;
}

function getLanguageScore(language, preferredLanguage) {
    const current = normalizeLanguage(language);
    const preferred = normalizeLanguage(preferredLanguage || "es");

    if (!current || !preferred) return 0;

    // Preferencia general por español (comportamiento histórico de películas).
    if (preferred === "es") {
        if (current === "es-419") return 125;
        if (current === "es-es") return 115;
        if (current === "es-sub") return 90;
        if (current === "es" || current.startsWith("es-")) return 100;
    }

    if (current === preferred) return 120;
    if (current.startsWith(`${preferred}-`)) return 110;
    if (current.startsWith(preferred)) return 100;

    return 0;
}

function getQualityScore(quality) {
    return QUALITY_SCORE[
        String(quality || "").trim().toLowerCase()
    ] ?? 0;
}

function getStatusScore(status) {
    return STATUS_SCORE[
        String(status || "unverified").toLowerCase()
    ] ?? 0;
}

export function rankMovieSources(
    sources,
    {
        preferredLanguage = "es",
        formatPriority = [],
    } = {}
) {
    if (!Array.isArray(sources)) return [];

    return sources
        .map(source => {
            const formatIndex = formatPriority
                .map(format => String(format).toLowerCase())
                .indexOf(String(source.format || "").toLowerCase());

            const formatScore = formatIndex === -1
                ? 0
                : (formatPriority.length - formatIndex) * 10;

            const statusScore = getStatusScore(source.status);
            const qualityScore = getQualityScore(source.quality);
            const languageScore = getLanguageScore(
                source.language,
                preferredLanguage
            );

            const rankingScore =
                statusScore +
                qualityScore +
                languageScore +
                formatScore;

            return {
                ...source,
                rankingScore,
            };
        })
        .sort((a, b) => b.rankingScore - a.rankingScore);
}

const EPISODE_LANGUAGE_SCORE = Object.freeze({
    "es-419": 5,
    "es-es": 4,
    en: 3,
    subtitles: 2,
    unknown: 1,
});

const EPISODE_STATUS_SCORE = Object.freeze({
    available: 3,
    proxy_required: 2,
    unverified: 1,
    unavailable: 0,
});

function normalizeEpisodeLanguage(language) {
    const current = String(language || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .toLowerCase()
        .replace(/[_\s]+/g, "-");

    if (["lat", "latino", "latam", "latin", "latin-american", "es-419", "es419"].includes(current)) {
        return "es-419";
    }

    if (["esp", "cast", "castellano", "espanol", "spanish", "es-es", "eses", "es"].includes(current)) {
        return "es-es";
    }

    if (["en", "eng", "ingles", "english"].includes(current)) {
        return "en";
    }

    if (["sub", "subs", "vose", "subtitulado", "subtitled"].includes(current)) {
        return "subtitles";
    }

    return current || "unknown";
}

function getEpisodeLanguageScore(language) {
    const normalized = normalizeEpisodeLanguage(language);
    return EPISODE_LANGUAGE_SCORE[normalized] ?? EPISODE_LANGUAGE_SCORE.unknown;
}

function getEpisodeStatusScore(status) {
    return EPISODE_STATUS_SCORE[String(status || "unverified").toLowerCase()] ?? 1;
}

/**
 * Ranking específico para episodios.
 *
 * La preferencia de idioma es prioritaria: Latino > Español > Inglés >
 * Subtitulado > Desconocido. La calidad y el estado ordenan fuentes dentro
 * de cada nivel de idioma. El ranking de películas permanece intacto.
 */
export function rankEpisodeSources(sources, { formatPriority = [] } = {}) {
    if (!Array.isArray(sources)) return [];

    return sources
        .map(source => {
            const languageScore = getEpisodeLanguageScore(source.language);
            const statusScore = getEpisodeStatusScore(source.status);
            const qualityScore = getQualityScore(source.quality);
            const formatIndex = formatPriority
                .map(format => String(format).toLowerCase())
                .indexOf(String(source.format || "").toLowerCase());
            const formatScore = formatIndex === -1
                ? 0
                : formatPriority.length - formatIndex;

            // El idioma domina el ranking. Luego se consideran el estado,
            // la calidad y, por último, una preferencia de formato opcional.
            const rankingScore =
                languageScore * 1_000_000 +
                statusScore * 1_000 +
                qualityScore +
                formatScore;

            return {
                ...source,
                rankingScore,
            };
        })
        .sort((a, b) => b.rankingScore - a.rankingScore);
}

export { getQualityScore };
