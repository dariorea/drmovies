import test from "node:test";
import assert from "node:assert/strict";

import {
    createSeriesMetroPlugin,
    seriesMetroPlugin,
} from "./seriesmetro.plugin.js";

const MOVIE_SOURCE = {
    url: "https://media.example.test/movie-123.m3u8",
    server: "CDN autorizado",
    quality: "1080p",
    language: "Latino",
    format: "hls",
    deliveryType: "hls",
    requiresProxy: true,
    providerTtl: 900,
};

const FASTREAM_SOURCE = {
    url: "https://fastream.to/embed-AbCd1234.html",
    server: "Fastream",
    quality: "Auto",
    language: "Latino",
    format: "resolver",
    deliveryType: "resolver",
    resolverId: "fastream",
    requiresProxy: true,
    headers: {
        referer: "https://www3.seriesmetro.net/",
    },
};

function createAllowedPlugin(overrides = {}) {
    const calls = [];
    const catalogClient = {
        async searchMovie(params) {
            calls.push({ method: "searchMovie", params });
            return [MOVIE_SOURCE];
        },
        async searchEpisode(params) {
            calls.push({ method: "searchEpisode", params });
            return [MOVIE_SOURCE];
        },
        ...overrides.catalogClient,
    };

    const plugin = createSeriesMetroPlugin({
        catalogClient,
        isSourceAllowed: overrides.isSourceAllowed || (() => true),
        enabled: true,
    });

    return { plugin, calls };
}

test("el plugin exportado permanece desactivado y no requiere un adaptador", async () => {
    assert.equal(seriesMetroPlugin.id, "seriesmetro");
    assert.equal(seriesMetroPlugin.enabled, false);
    assert.deepEqual(await seriesMetroPlugin.searchMovie({ tmdbId: "550" }), []);
    assert.deepEqual(await seriesMetroPlugin.searchEpisode({
        tmdbId: "1399", season: 1, episode: 1,
    }), []);
});

test("no permite habilitarse sin un cliente de catálogo y política de fuentes", () => {
    assert.throws(
        () => createSeriesMetroPlugin({ enabled: true }),
        error => error.code === "SERIESMETRO_CLIENT_REQUIRED"
    );

    assert.throws(
        () => createSeriesMetroPlugin({
            enabled: true,
            catalogClient: {
                searchMovie() {},
                searchEpisode() {},
            },
        }),
        error => error.code === "SERIESMETRO_SOURCE_POLICY_REQUIRED"
    );
});

test("searchMovie normaliza fuentes directas provenientes del adaptador", async () => {
    const { plugin, calls } = createAllowedPlugin();
    const signal = new AbortController().signal;
    const sources = await plugin.searchMovie({ tmdbId: "550", signal });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "searchMovie");
    assert.equal(calls[0].params.tmdbId, "550");
    assert.equal(calls[0].params.signal, signal);
    assert.equal(sources.length, 1);
    assert.equal(sources[0].provider, "SeriesMetro");
    assert.equal(sources[0].language, "Latino");
    assert.equal(sources[0].format, "hls");
    assert.equal(sources[0].deliveryType, "hls");
    assert.equal(sources[0].providerTtl, 900);
});

test("acepta exclusivamente embeds Fastream y conserva el Referer de SeriesMetro", async () => {
    const { plugin } = createAllowedPlugin({
        catalogClient: {
            async searchMovie() {
                return [FASTREAM_SOURCE];
            },
        },
    });

    const sources = await plugin.searchMovie({ tmdbId: "550" });

    assert.equal(sources.length, 1);
    assert.equal(sources[0].url, FASTREAM_SOURCE.url);
    assert.equal(sources[0].format, "resolver");
    assert.equal(sources[0].deliveryType, "resolver");
    assert.equal(sources[0].resolverId, "fastream");
    assert.equal(sources[0].requiresProxy, true);
    assert.equal(sources[0].headers.referer, "https://www3.seriesmetro.net/");
});

test("searchEpisode envía TMDB, temporada y episodio al adaptador", async () => {
    const { plugin, calls } = createAllowedPlugin();
    const signal = new AbortController().signal;
    const sources = await plugin.searchEpisode({
        tmdbId: "1399",
        season: "0",
        episode: "2",
        signal,
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "searchEpisode");
    assert.deepEqual({
        tmdbId: calls[0].params.tmdbId,
        season: calls[0].params.season,
        episode: calls[0].params.episode,
    }, {
        tmdbId: "1399",
        season: 0,
        episode: 2,
    });
    assert.equal(calls[0].params.signal, signal);
    assert.equal(sources.length, 1);
});

test("rechaza TMDB, temporada y episodio inválidos antes de consultar el adaptador", async () => {
    const { plugin, calls } = createAllowedPlugin();

    await assert.rejects(
        plugin.searchMovie({ tmdbId: "abc" }),
        error => error.code === "INVALID_TMDB_ID"
    );

    await assert.rejects(
        plugin.searchEpisode({ tmdbId: "1399", season: -1, episode: 1 }),
        error => error.code === "INVALID_SEASON"
    );

    await assert.rejects(
        plugin.searchEpisode({ tmdbId: "1399", season: 1, episode: 0 }),
        error => error.code === "INVALID_EPISODE"
    );

    assert.equal(calls.length, 0);
});

test("solo devuelve fuentes aprobadas explícitamente por la política", async () => {
    const { plugin } = createAllowedPlugin({
        catalogClient: {
            async searchMovie() {
                return [MOVIE_SOURCE, {
                    ...MOVIE_SOURCE,
                    url: "https://media.example.test/not-approved.mp4",
                }];
            },
        },
        isSourceAllowed: source => source.url === MOVIE_SOURCE.url,
    });

    const sources = await plugin.searchMovie({ tmdbId: "550" });
    assert.equal(sources.length, 1);
    assert.equal(sources[0].url, MOVIE_SOURCE.url);
});

test("rechaza iframes, formatos no compatibles y resolvers distintos de Fastream", async () => {
    const invalidSources = [
        { ...MOVIE_SOURCE, url: "http://media.example.test/a.m3u8" },
        { ...MOVIE_SOURCE, format: "iframe", deliveryType: "iframe" },
        { ...MOVIE_SOURCE, format: "resolver", deliveryType: "resolver", resolverId: "otro" },
        { ...FASTREAM_SOURCE, resolverId: "otro" },
        { ...FASTREAM_SOURCE, url: "https://fastream-fake.to/embed-AbCd1234.html" },
        { ...FASTREAM_SOURCE, requiresProxy: false },
        { ...MOVIE_SOURCE, format: "mkv", deliveryType: "file" },
        { ...MOVIE_SOURCE, deliveryType: "file" },
        { ...MOVIE_SOURCE, url: "https://user:pass@media.example.test/a.m3u8" },
        { ...MOVIE_SOURCE, url: "https://localhost/a.m3u8" },
    ];

    const { plugin } = createAllowedPlugin({
        catalogClient: {
            async searchMovie() { return invalidSources; },
        },
    });

    assert.deepEqual(await plugin.searchMovie({ tmdbId: "550" }), []);
});

test("no clasifica español genérico como latino", async () => {
    const { plugin } = createAllowedPlugin({
        catalogClient: {
            async searchMovie() {
                return [
                    { ...MOVIE_SOURCE, language: "Español" },
                    { ...MOVIE_SOURCE, url: "https://media.example.test/english.m3u8", language: "English" },
                    { ...MOVIE_SOURCE, url: "https://media.example.test/unknown.m3u8", language: "Multi" },
                ];
            },
        },
    });

    const sources = await plugin.searchMovie({ tmdbId: "550" });
    assert.deepEqual(sources.map(source => source.language), [
        "Español",
        "Inglés",
        "Desconocido",
    ]);
});

test("deduplica fuentes idénticas devueltas por el adaptador", async () => {
    const { plugin } = createAllowedPlugin({
        catalogClient: {
            async searchMovie() { return [MOVIE_SOURCE, MOVIE_SOURCE]; },
        },
    });

    assert.equal((await plugin.searchMovie({ tmdbId: "550" })).length, 1);
});

test("respeta la cancelación antes y después de consultar el adaptador", async () => {
    const { plugin, calls } = createAllowedPlugin();
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
        plugin.searchMovie({ tmdbId: "550", signal: controller.signal }),
        error => error.code === "SERIESMETRO_ABORTED"
    );
    assert.equal(calls.length, 0);

    const abortingPlugin = createSeriesMetroPlugin({
        enabled: true,
        catalogClient: {
            async searchMovie() {
                controller.abort();
                return [MOVIE_SOURCE];
            },
            async searchEpisode() { return []; },
        },
        isSourceAllowed: () => true,
    });

    const activeController = new AbortController();
    const catalogClient = {
        async searchMovie() {
            activeController.abort();
            return [MOVIE_SOURCE];
        },
        async searchEpisode() { return []; },
    };
    const afterAbortPlugin = createSeriesMetroPlugin({
        enabled: true,
        catalogClient,
        isSourceAllowed: () => true,
    });

    await assert.rejects(
        afterAbortPlugin.searchMovie({ tmdbId: "550", signal: activeController.signal }),
        error => error.code === "SERIESMETRO_ABORTED"
    );
    assert.equal(abortingPlugin.id, "seriesmetro");
});

test("omite fuentes duplicadas aunque vengan en un envoltorio sources", async () => {
    const { plugin } = createAllowedPlugin({
        catalogClient: {
            async searchEpisode() {
                return { sources: [MOVIE_SOURCE, { ...MOVIE_SOURCE, providerTtl: 300 }] };
            },
        },
    });

    const sources = await plugin.searchEpisode({
        tmdbId: "1399", season: 1, episode: 1,
    });
    assert.equal(sources.length, 1);
});
