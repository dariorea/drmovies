import test from "node:test";
import assert from "node:assert/strict";

import {
    createSeriesMetroCatalogMatcher,
    extractCatalogYear,
    findSeriesMetroCatalogEpisode,
    normalizeCatalogTitle,
    scoreSeriesMetroCatalogRecord,
    selectSeriesMetroCatalogMatch,
} from "./seriesmetro-catalog-matcher.service.js";

const movieDetails = {
    id: 579792,
    title: "Cindy La Regia",
    original_title: "Cindy La Regia",
    release_date: "2020-01-24",
};

const tvDetails = {
    id: 1399,
    name: "Game of Thrones",
    original_name: "Game of Thrones",
    first_air_date: "2011-04-17",
};

test("normaliza títulos con tildes, signos y espacios", () => {
    assert.equal(normalizeCatalogTitle("  La Monja II: El regreso! "), "la monja ii el regreso");
});

test("extrae años desde enteros y fechas", () => {
    assert.equal(extractCatalogYear(2023), 2023);
    assert.equal(extractCatalogYear("2023-09-08"), 2023);
    assert.equal(extractCatalogYear("sin fecha"), null);
});

test("coincide una película por título y año", () => {
    const result = selectSeriesMetroCatalogMatch([
        { title: "Cindy La Regia", year: 2020, contentType: "movie", slug: "cindy-la-regia" },
    ], movieDetails, { tmdbId: "579792", contentType: "movie" });
    assert.equal(result.status, "matched");
    assert.equal(result.match.slug, "cindy-la-regia");
    assert.equal(result.score, 125);
});

test("acepta un identificador TMDB exacto con título coincidente", () => {
    const score = scoreSeriesMetroCatalogRecord(
        { tmdbId: 579792, title: "Cindy La Regia", year: 2020 },
        movieDetails,
        { tmdbId: "579792", contentType: "movie" }
    );
    assert.equal(score, 1125);
});

test("rechaza año diferente", () => {
    const result = selectSeriesMetroCatalogMatch([
        { title: "Cindy La Regia", year: 2019 },
    ], movieDetails, { tmdbId: "579792", contentType: "movie" });
    assert.equal(result.status, "not_found");
});

test("rechaza tipo de contenido incorrecto", () => {
    const result = selectSeriesMetroCatalogMatch([
        { title: "Cindy La Regia", year: 2020, contentType: "tv" },
    ], movieDetails, { tmdbId: "579792", contentType: "movie" });
    assert.equal(result.status, "not_found");
});

test("rechaza un TMDB ID explícito que no coincide", () => {
    const score = scoreSeriesMetroCatalogRecord(
        { tmdbId: 123, title: "Cindy La Regia", year: 2020 },
        movieDetails,
        { tmdbId: "579792", contentType: "movie" }
    );
    assert.equal(score, 0);
});

test("no elige arbitrariamente entre candidatos empatados", () => {
    const result = selectSeriesMetroCatalogMatch([
        { title: "Cindy La Regia", year: 2020, slug: "one" },
        { title: "Cindy La Regia", year: 2020, slug: "two" },
    ], movieDetails, { tmdbId: "579792", contentType: "movie" });
    assert.equal(result.status, "ambiguous");
    assert.equal(result.match, null);
    assert.equal(result.candidates.length, 2);
});

test("encuentra una serie por nombre y año de primera emisión", () => {
    const result = selectSeriesMetroCatalogMatch([
        { name: "Game of Thrones", year: 2011, contentType: "series", slug: "game-of-thrones" },
    ], tvDetails, { tmdbId: "1399", contentType: "tv" });
    assert.equal(result.status, "matched");
});

test("encuentra episodio exacto en temporadas estructuradas como arrays", () => {
    const result = findSeriesMetroCatalogEpisode({
        seasons: [{
            season_number: 1,
            episodes: [
                { episode_number: 1, title: "Winter Is Coming" },
                { episode_number: 2, title: "The Kingsroad" },
            ],
        }],
    }, { season: 1, episode: 2 });
    assert.equal(result.status, "matched");
    assert.equal(result.match.title, "The Kingsroad");
});

test("encuentra episodio exacto en temporadas indexadas por número", () => {
    const result = findSeriesMetroCatalogEpisode({
        seasons: {
            "0": { episodes: { "1": { title: "Special" } } },
            "1": { episodes: { "1": { title: "Pilot" } } },
        },
    }, { season: 0, episode: 1 });
    assert.equal(result.status, "matched");
    assert.equal(result.match.title, "Special");
});

test("no confunde un episodio de otra temporada", () => {
    const result = findSeriesMetroCatalogEpisode({
        episodes: [
            { season_number: 1, episode_number: 2, title: "S1E2" },
        ],
    }, { season: 2, episode: 2 });
    assert.equal(result.status, "not_found");
});

test("valida temporada y episodio", () => {
    assert.throws(
        () => findSeriesMetroCatalogEpisode({}, { season: -1, episode: 1 }),
        error => error.code === "INVALID_SEASON"
    );
    assert.throws(
        () => findSeriesMetroCatalogEpisode({}, { season: 1, episode: 0 }),
        error => error.code === "INVALID_EPISODE"
    );
});

test("matcher solicita detalles de TMDB y encuentra película", async () => {
    const calls = [];
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async id => { calls.push(["movie", id]); return movieDetails; },
        getTvDetails: async id => { calls.push(["tv", id]); return tvDetails; },
    });
    const result = await matcher.matchMovie({
        tmdbId: "579792",
        catalogRecords: [{ title: "Cindy La Regia", year: 2020, contentType: "movie" }],
    });
    assert.equal(result.status, "matched");
    assert.deepEqual(calls, [["movie", "579792"]]);
});

test("matcher encuentra una serie y su episodio", async () => {
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => tvDetails,
    });
    const result = await matcher.matchEpisode({
        tmdbId: "1399",
        season: 1,
        episode: 2,
        catalogRecords: [{
            name: "Game of Thrones",
            year: 2011,
            contentType: "tv",
            seasons: [{ season_number: 1, episodes: [{ episode_number: 2, title: "The Kingsroad" }] }],
        }],
    });
    assert.equal(result.status, "matched");
    assert.equal(result.episodeStatus, "matched");
    assert.equal(result.episodeMatch.title, "The Kingsroad");
});

test("matcher exige funciones TMDB", () => {
    assert.throws(
        () => createSeriesMetroCatalogMatcher(),
        error => error.code === "SERIESMETRO_TMDB_LOOKUPS_REQUIRED"
    );
});

test("matcher rechaza TMDB ID inválido", async () => {
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => tvDetails,
    });
    await assert.rejects(
        matcher.matchMovie({ tmdbId: "bad", catalogRecords: [] }),
        error => error.code === "INVALID_TMDB_ID"
    );
});

test("matcher respeta AbortSignal", async () => {
    const controller = new AbortController();
    controller.abort();
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => tvDetails,
    });
    await assert.rejects(
        matcher.matchMovie({ tmdbId: "579792", catalogRecords: [], signal: controller.signal }),
        error => error.code === "SERIESMETRO_ABORTED"
    );
});

test("matchEpisode rechaza temporada y episodio inválidos antes de consultar TMDB", async () => {
    let calls = 0;
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => { calls += 1; return tvDetails; },
    });

    await assert.rejects(
        matcher.matchEpisode({
            tmdbId: "1399", season: -1, episode: 1, catalogRecords: [],
        }),
        error => error.code === "INVALID_SEASON"
    );
    await assert.rejects(
        matcher.matchEpisode({
            tmdbId: "1399", season: 1, episode: 0, catalogRecords: [],
        }),
        error => error.code === "INVALID_EPISODE"
    );
    assert.equal(calls, 0);
});

test("matchEpisode informa serie no encontrada sin inventar un episodio", async () => {
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => tvDetails,
    });
    const result = await matcher.matchEpisode({
        tmdbId: "1399",
        season: 2,
        episode: 7,
        catalogRecords: [],
    });
    assert.equal(result.status, "not_found");
    assert.equal(result.episodeStatus, "series_not_found");
    assert.equal(result.episodeMatch, null);
});

test("matchMovie utiliza títulos alternativos de TMDB cuando el título principal no coincide", async () => {
    const calls = [];
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async (id, options) => {
            calls.push(["details", id, options.signal]);
            return movieDetails;
        },
        getTvDetails: async () => tvDetails,
        getAlternativeTitles: async (id, options) => {
            calls.push(["alternatives", id, options.signal]);
            return [
                { iso_3166_1: "MX", title: "Cindy La Regia México", type: "working" },
            ];
        },
    });
    const controller = new AbortController();
    const result = await matcher.matchMovie({
        tmdbId: "579792",
        catalogRecords: [
            { title: "Cindy La Regia México", year: 2020, contentType: "movie" },
        ],
        signal: controller.signal,
    });

    assert.equal(result.status, "matched");
    assert.equal(result.alternativeTitlesStatus, "used");
    assert.equal(calls.length, 2);
    assert.equal(calls[0][2], controller.signal);
    assert.equal(calls[1][2], controller.signal);
});

test("matchSeries utiliza nombres alternativos de TMDB para encontrar una serie", async () => {
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => tvDetails,
        getTvAlternativeTitles: async () => [
            { iso_3166_1: "ES", name: "Juego de Tronos" },
        ],
    });
    const result = await matcher.matchSeries({
        tmdbId: "1399",
        catalogRecords: [
            { name: "Juego de Tronos", year: 2011, contentType: "tv" },
        ],
    });

    assert.equal(result.status, "matched");
    assert.equal(result.alternativeTitlesStatus, "used");
});

test("matchEpisode usa nombres alternativos antes de buscar el capítulo exacto", async () => {
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => tvDetails,
        getTvAlternativeTitles: async () => [
            { iso_3166_1: "ES", name: "Juego de Tronos" },
        ],
    });
    const result = await matcher.matchEpisode({
        tmdbId: "1399",
        season: 1,
        episode: 2,
        catalogRecords: [{
            name: "Juego de Tronos",
            year: 2011,
            contentType: "tv",
            seasons: [{
                season_number: 1,
                episodes: [{ episode_number: 2, title: "The Kingsroad" }],
            }],
        }],
    });

    assert.equal(result.status, "matched");
    assert.equal(result.episodeStatus, "matched");
    assert.equal(result.episodeMatch.title, "The Kingsroad");
    assert.equal(result.alternativeTitlesStatus, "used");
});

test("no consulta títulos alternativos cuando el título principal ya coincide", async () => {
    let alternativeCalls = 0;
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => tvDetails,
        getAlternativeTitles: async () => {
            alternativeCalls += 1;
            return [];
        },
    });
    const result = await matcher.matchMovie({
        tmdbId: "579792",
        catalogRecords: [
            { title: "Cindy La Regia", year: 2020, contentType: "movie" },
        ],
    });

    assert.equal(result.status, "matched");
    assert.equal(alternativeCalls, 0);
});

test("si la consulta de títulos alternativos falla, conserva el resultado principal", async () => {
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => tvDetails,
        getAlternativeTitles: async () => {
            throw new Error("TMDB alternative titles unavailable");
        },
    });
    const result = await matcher.matchMovie({
        tmdbId: "579792",
        catalogRecords: [{ title: "Un título diferente", year: 2020 }],
    });

    assert.equal(result.status, "not_found");
    assert.equal(result.alternativeTitlesStatus, "empty_or_unavailable");
});

test("la cancelación durante la consulta de títulos alternativos se propaga", async () => {
    const controller = new AbortController();
    const matcher = createSeriesMetroCatalogMatcher({
        getMovieDetails: async () => movieDetails,
        getTvDetails: async () => tvDetails,
        getAlternativeTitles: async () => {
            controller.abort();
            throw new Error("request cancelled");
        },
    });

    await assert.rejects(
        matcher.matchMovie({
            tmdbId: "579792",
            catalogRecords: [{ title: "Título alternativo", year: 2020 }],
            signal: controller.signal,
        }),
        error => error.code === "SERIESMETRO_ABORTED"
    );
});
