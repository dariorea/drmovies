const CONTENT_TYPE_ALIASES = Object.freeze({
    movie: "movie",
    film: "movie",
    pelicula: "movie",
    películas: "movie",
    tv: "tv",
    serie: "tv",
    series: "tv",
    show: "tv",
});

function createError(code, message) {
    const error = new Error(message || code);
    error.code = code;
    return error;
}

export function normalizeCatalogTitle(value) {
    return String(value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/&/g, " y ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .replace(/\s+/g, " ");
}

export function extractCatalogYear(value) {
    if (Number.isSafeInteger(value) && value >= 1888 && value <= 2200) {
        return value;
    }

    const match = String(value ?? "").match(/\b(18|19|20|21|22)\d{2}\b/);
    return match ? Number(match[0]) : null;
}

function getContentType(record) {
    const value = String(
        record?.contentType ??
        record?.mediaType ??
        record?.type ??
        record?.kind ??
        ""
    ).trim().toLowerCase();

    return CONTENT_TYPE_ALIASES[value] ?? null;
}

function getRecordTitles(record) {
    return [
        record?.title,
        record?.name,
        record?.originalTitle,
        record?.original_title,
        record?.originalName,
        record?.original_name,
        ...(Array.isArray(record?.alternativeTitles) ? record.alternativeTitles : []),
        ...(Array.isArray(record?.aliases) ? record.aliases : []),
    ]
        .filter(value => typeof value === "string")
        .map(normalizeCatalogTitle)
        .filter(Boolean);
}

function getAlternativeTitleValues(alternativeTitles) {
    if (!Array.isArray(alternativeTitles)) return [];

    return alternativeTitles
        .map(item => {
            if (typeof item === "string") return item;
            if (!item || typeof item !== "object" || Array.isArray(item)) return null;

            return item.title ??
                item.name ??
                item.original_title ??
                item.original_name ??
                item.native_name ??
                null;
        })
        .filter(value => typeof value === "string" && value.trim());
}

function getTmdbTitles(details, contentType, alternativeTitles = []) {
    const values = contentType === "movie"
        ? [details?.title, details?.original_title, details?.originalTitle]
        : [details?.name, details?.original_name, details?.originalName];

    values.push(...getAlternativeTitleValues(alternativeTitles));

    return [...new Set(values
        .filter(value => typeof value === "string")
        .map(normalizeCatalogTitle)
        .filter(Boolean))];
}

function getTmdbYear(details, contentType) {
    return extractCatalogYear(
        contentType === "movie"
            ? details?.release_date
            : details?.first_air_date
    );
}

function getRecordYear(record) {
    return extractCatalogYear(
        record?.year ??
        record?.releaseYear ??
        record?.release_date ??
        record?.first_air_date ??
        record?.date
    );
}

/**
 * Scores a structured catalogue record against TMDB details.
 * This function does not fetch catalogue pages or extract playback URLs.
 */
export function scoreSeriesMetroCatalogRecord(
    record,
    details,
    { tmdbId, contentType, alternativeTitles = [] } = {}
) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return 0;
    if (!details || typeof details !== "object") return 0;
    if (!['movie', 'tv'].includes(contentType)) return 0;

    const recordType = getContentType(record);
    if (recordType && recordType !== contentType) return 0;

    const recordTmdbId = record.tmdbId ?? record.tmdb_id ?? record.id_tmdb;
    const normalizedId = String(tmdbId ?? "");
    const hasExactId = recordTmdbId !== undefined &&
        recordTmdbId !== null &&
        String(recordTmdbId) === normalizedId;

    if (recordTmdbId !== undefined && recordTmdbId !== null && !hasExactId) {
        return 0;
    }

    const recordTitles = getRecordTitles(record);
    const targetTitles = getTmdbTitles(details, contentType, alternativeTitles);
    const titleMatch = recordTitles.some(title => targetTitles.includes(title));

    // A TMDB ID match is a strong identity key, but a conflicting explicit
    // title is treated as malformed metadata rather than silently accepted.
    if (!titleMatch && !hasExactId) return 0;
    if (!titleMatch && hasExactId && recordTitles.length > 0) return 0;

    const recordYear = getRecordYear(record);
    const targetYear = getTmdbYear(details, contentType);
    if (recordYear && targetYear && recordYear !== targetYear) return 0;

    let score = titleMatch ? 100 : 0;
    if (recordYear && targetYear) score += 25;
    if (hasExactId) score += 1000;
    return score;
}

export function selectSeriesMetroCatalogMatch(
    records,
    details,
    { tmdbId, contentType, alternativeTitles = [] } = {}
) {
    if (!Array.isArray(records)) {
        return { status: "invalid_catalog", match: null, candidates: [] };
    }

    const ranked = records
        .map(record => ({
            record,
            score: scoreSeriesMetroCatalogRecord(record, details, {
                tmdbId,
                contentType,
                alternativeTitles,
            }),
        }))
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score);

    if (ranked.length === 0) {
        return { status: "not_found", match: null, candidates: [] };
    }

    const bestScore = ranked[0].score;
    const best = ranked.filter(item => item.score === bestScore);

    if (best.length !== 1) {
        return {
            status: "ambiguous",
            match: null,
            candidates: best.map(item => item.record),
        };
    }

    return {
        status: "matched",
        match: best[0].record,
        score: best[0].score,
        candidates: ranked.map(item => item.record),
    };
}

function normalizePositiveInteger(value, field, minimum) {
    const raw = typeof value === "string" ? value.trim() : value;
    const number = Number(raw);
    if (raw === "" || !Number.isSafeInteger(number) || number < minimum) {
        throw createError(`INVALID_${field.toUpperCase()}`, `${field} inválido`);
    }
    return number;
}

function getSeasonNumber(season) {
    return Number(season?.season_number ?? season?.season ?? season?.number);
}

function getEpisodeNumber(episode) {
    return Number(episode?.episode_number ?? episode?.episode ?? episode?.number);
}

/** Finds an exact episode in already-structured catalogue metadata. */
export function findSeriesMetroCatalogEpisode(record, { season, episode } = {}) {
    const seasonNumber = normalizePositiveInteger(season, "season", 0);
    const episodeNumber = normalizePositiveInteger(episode, "episode", 1);

    if (!record || typeof record !== "object") {
        return { status: "not_found", season: seasonNumber, episode: episodeNumber, match: null };
    }

    const seasons = record.seasons;
    let seasonRecord = null;

    if (Array.isArray(seasons)) {
        seasonRecord = seasons.find(item => getSeasonNumber(item) === seasonNumber) ?? null;
    } else if (seasons && typeof seasons === "object") {
        seasonRecord = seasons[String(seasonNumber)] ?? null;
        if (!seasonRecord && Number(seasonNumber) === 0) {
            seasonRecord = seasons.specials ?? seasons.special ?? null;
        }
    }

    const episodes = seasonRecord?.episodes ?? seasonRecord?.chapters;
    let episodeRecord = null;

    if (Array.isArray(episodes)) {
        episodeRecord = episodes.find(item => getEpisodeNumber(item) === episodeNumber) ?? null;
    } else if (episodes && typeof episodes === "object") {
        episodeRecord = episodes[String(episodeNumber)] ?? null;
        if (episodeRecord && typeof episodeRecord !== "object") {
            episodeRecord = null;
        }
    }

    // Also support a flat list of structured episodes, provided the record
    // carries explicit season and episode numbers.
    if (!episodeRecord && Array.isArray(record.episodes)) {
        episodeRecord = record.episodes.find(item =>
            Number(item?.season_number ?? item?.season) === seasonNumber &&
            getEpisodeNumber(item) === episodeNumber
        ) ?? null;
    }

    return {
        status: episodeRecord ? "matched" : "not_found",
        season: seasonNumber,
        episode: episodeNumber,
        match: episodeRecord,
    };
}

/**
 * Creates a matcher around TMDB detail lookups. Catalogue records must be
 * supplied by a separately configured, permitted catalogue data source.
 */
export function createSeriesMetroCatalogMatcher({
    getMovieDetails,
    getTvDetails,
    getAlternativeTitles = null,
    getTvAlternativeTitles = null,
} = {}) {
    if (typeof getMovieDetails !== "function" || typeof getTvDetails !== "function") {
        throw createError(
            "SERIESMETRO_TMDB_LOOKUPS_REQUIRED",
            "Se requieren getMovieDetails() y getTvDetails()"
        );
    }

    async function runLookup(lookup, id, signal) {
        try {
            const result = await lookup(id, { signal });
            checkAbortSignal(signal);
            return Array.isArray(result) ? result : [];
        } catch (error) {
            if (signal?.aborted) checkAbortSignal(signal);
            return [];
        }
    }

    async function matchWithAlternativeTitles({
        records,
        details,
        tmdbId,
        contentType,
        alternativeTitlesLookup,
        signal,
    }) {
        const initial = selectSeriesMetroCatalogMatch(records, details, {
            tmdbId,
            contentType,
        });

        // Avoid an additional TMDB request when the primary/original title
        // already identifies a unique catalogue record.
        if (
            initial.status !== "not_found" ||
            typeof alternativeTitlesLookup !== "function" ||
            !Array.isArray(records)
        ) {
            return initial;
        }

        const alternativeTitles = await runLookup(
            alternativeTitlesLookup,
            tmdbId,
            signal
        );
        checkAbortSignal(signal);

        if (alternativeTitles.length === 0) {
            return {
                ...initial,
                alternativeTitlesStatus: typeof alternativeTitlesLookup === "function"
                    ? "empty_or_unavailable"
                    : "not_configured",
            };
        }

        const matched = selectSeriesMetroCatalogMatch(records, details, {
            tmdbId,
            contentType,
            alternativeTitles,
        });

        return {
            ...matched,
            alternativeTitlesStatus: "used",
        };
    }

    async function getDetails(lookup, id, signal) {
        try {
            const details = await lookup(id, { signal });
            checkAbortSignal(signal);
            return details;
        } catch (error) {
            if (signal?.aborted) checkAbortSignal(signal);
            throw error;
        }
    }

    return {
        async matchMovie({ tmdbId, catalogRecords, signal } = {}) {
            checkAbortSignal(signal);
            const id = String(tmdbId ?? "").trim();
            if (!/^\d+$/.test(id)) throw createError("INVALID_TMDB_ID");

            const details = await getDetails(getMovieDetails, id, signal);
            const result = await matchWithAlternativeTitles({
                records: catalogRecords,
                details,
                tmdbId: id,
                contentType: "movie",
                alternativeTitlesLookup: getAlternativeTitles,
                signal,
            });
            checkAbortSignal(signal);
            return { tmdbId: id, contentType: "movie", ...result };
        },

        async matchSeries({ tmdbId, catalogRecords, signal } = {}) {
            checkAbortSignal(signal);
            const id = String(tmdbId ?? "").trim();
            if (!/^\d+$/.test(id)) throw createError("INVALID_TMDB_ID");

            const details = await getDetails(getTvDetails, id, signal);
            const result = await matchWithAlternativeTitles({
                records: catalogRecords,
                details,
                tmdbId: id,
                contentType: "tv",
                alternativeTitlesLookup: getTvAlternativeTitles,
                signal,
            });
            checkAbortSignal(signal);
            return { tmdbId: id, contentType: "tv", ...result };
        },

        async matchEpisode({ tmdbId, season, episode, catalogRecords, signal } = {}) {
            const seasonNumber = normalizePositiveInteger(season, "season", 0);
            const episodeNumber = normalizePositiveInteger(episode, "episode", 1);
            checkAbortSignal(signal);

            const id = String(tmdbId ?? "").trim();
            if (!/^\d+$/.test(id)) throw createError("INVALID_TMDB_ID");

            const details = await getDetails(getTvDetails, id, signal);
            const seriesMatch = await matchWithAlternativeTitles({
                records: catalogRecords,
                details,
                tmdbId: id,
                contentType: "tv",
                alternativeTitlesLookup: getTvAlternativeTitles,
                signal,
            });
            checkAbortSignal(signal);

            if (seriesMatch.status !== "matched") {
                return {
                    tmdbId: id,
                    contentType: "tv",
                    ...seriesMatch,
                    season: seasonNumber,
                    episode: episodeNumber,
                    episodeMatch: null,
                    episodeStatus: "series_not_found",
                };
            }

            const episodeResult = findSeriesMetroCatalogEpisode(
                seriesMatch.match,
                { season: seasonNumber, episode: episodeNumber }
            );

            return {
                tmdbId: id,
                contentType: "tv",
                ...seriesMatch,
                season: episodeResult.season,
                episode: episodeResult.episode,
                episodeMatch: episodeResult.match,
                episodeStatus: episodeResult.status,
            };
        },
    };
}

function checkAbortSignal(signal) {
    if (signal?.aborted) {
        throw createError("SERIESMETRO_ABORTED", "La consulta fue cancelada");
    }
}
