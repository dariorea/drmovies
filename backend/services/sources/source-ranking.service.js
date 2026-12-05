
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

    // Preferencia general por español.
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
