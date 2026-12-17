import test from "node:test";
import assert from "node:assert/strict";

import {
    createSeriesSourceDiscoveryService,
} from "./series-source-discovery.service.js";
import {
    createEpisodeSourceStore,
} from "./episode-source-store.service.js";
import {
    createEpisodeDiscoveryCache,
} from "./episode-discovery-cache.service.js";

function createTestHarness({ discoverSources, now = Date.now } = {}) {
    let id = 0;
    const store = createEpisodeSourceStore({
        now,
        makeId: () => `episode-source-${++id}`,
    });
    const cache = createEpisodeDiscoveryCache({ now });

    const service = createSeriesSourceDiscoveryService({
        discoverSources,
        normalizeSource: async source => {
            if (!source || source.invalid === true) return null;
            if (typeof source.url !== "string" || !source.url.trim()) return null;

            return {
                url: source.url.trim(),
                provider: source.provider ?? "Test Provider",
                server: source.server ?? "Test Server",
                quality: source.quality ?? "720p",
                language: source.language ?? "Latino",
                format: source.format ?? "mp4",
                deliveryType: source.deliveryType ?? "mp4",
                requiresProxy: source.requiresProxy === true,
                resolverId: source.resolverId,
                providerTtl: source.providerTtl,
                headers: source.headers ?? {},
            };
        },
        getOrCreateSource: store.getOrCreateEpisodeSource,
        getStoredSource: store.getStoredEpisodeSource,
        getCache: cache.get,
        setCache: cache.set,
        deleteCache: cache.delete,
    });

    return { service, store, cache };
}

function makeResult(pluginId, sources = [], status = "success") {
    return {
        pluginId,
        pluginName: pluginId === "provider-a" ? "Provider A" : "Provider B",
        status,
        sources,
    };
}

test("descubre, normaliza y almacena fuentes para un episodio", async () => {
    let calls = 0;
    const { service } = createTestHarness({
        discoverSources: async identity => {
            calls += 1;
            assert.deepEqual(identity, {
                tmdbId: "1399",
                season: 1,
                episode: 2,
            });
            return [makeResult("provider-a", [{
                url: "https://media.example/episode-1-2.m3u8",
                format: "hls",
                deliveryType: "hls",
                requiresProxy: true,
            }])];
        },
    });

    const result = await service.getEpisodeSources({
        tmdbId: 1399,
        season: "1",
        episode: "2",
    });

    assert.equal(calls, 1);
    assert.equal(result.tmdbId, "1399");
    assert.equal(result.season, 1);
    assert.equal(result.episode, 2);
    assert.equal(result.contentType, "episode");
    assert.equal(result.cached, false);
    assert.equal(result.sources.length, 1);
    assert.equal(result.sources[0].pluginId, "provider-a");
    assert.equal(result.sources[0].status, "proxy_required");
    assert.ok(result.sources[0].id);
    assert.deepEqual(result.plugins, [{
        id: "provider-a",
        name: "Provider A",
        status: "success",
        sourceCount: 1,
    }]);
});

test("usa caché en la segunda consulta sin volver a ejecutar plugins", async () => {
    let calls = 0;
    const { service } = createTestHarness({
        discoverSources: async () => {
            calls += 1;
            return [makeResult("provider-a", [{
                url: "https://media.example/episode.m3u8",
                format: "hls",
                deliveryType: "hls",
                requiresProxy: true,
            }])];
        },
    });

    const first = await service.getEpisodeSources({ tmdbId: 1399, season: 1, episode: 1 });
    const second = await service.getEpisodeSources({ tmdbId: 1399, season: 1, episode: 1 });

    assert.equal(calls, 1);
    assert.equal(first.cached, false);
    assert.equal(second.cached, true);
    assert.equal(second.sources[0].id, first.sources[0].id);
});

test("forceRefresh elimina la caché y vuelve a consultar los proveedores", async () => {
    let calls = 0;
    const { service } = createTestHarness({
        discoverSources: async () => {
            calls += 1;
            return [makeResult("provider-a", [{
                url: `https://media.example/episode-${calls}.m3u8`,
                format: "hls",
                deliveryType: "hls",
                requiresProxy: true,
            }])];
        },
    });

    await service.getEpisodeSources({ tmdbId: 1399, season: 1, episode: 1 });
    const refreshed = await service.getEpisodeSources(
        { tmdbId: 1399, season: 1, episode: 1 },
        { forceRefresh: true }
    );

    assert.equal(calls, 2);
    assert.equal(refreshed.cached, false);
    assert.equal(refreshed.sources[0].id, "episode-source-2");
});

test("no mezcla caché ni fuentes entre episodios diferentes", async () => {
    let calls = 0;
    const { service } = createTestHarness({
        discoverSources: async identity => {
            calls += 1;
            return [makeResult("provider-a", [{
                url: `https://media.example/${identity.season}-${identity.episode}.m3u8`,
                format: "hls",
                deliveryType: "hls",
                requiresProxy: true,
            }])];
        },
    });

    const first = await service.getEpisodeSources({ tmdbId: 1399, season: 1, episode: 1 });
    const second = await service.getEpisodeSources({ tmdbId: 1399, season: 1, episode: 2 });

    assert.equal(calls, 2);
    assert.notEqual(first.sources[0].id, second.sources[0].id);
    assert.notEqual(first.sources[0].id, undefined);
    assert.notEqual(first.episode, second.episode);
});

test("ignora fuentes inválidas y conserva el estado del proveedor", async () => {
    const { service } = createTestHarness({
        discoverSources: async () => [
            makeResult("provider-a", [
                { url: "https://media.example/good.mp4", format: "mp4" },
                { url: "javascript:alert(1)", invalid: true },
            ]),
            makeResult("provider-b", [], "error"),
        ],
    });

    const result = await service.getEpisodeSources({ tmdbId: 1399, season: 1, episode: 3 });

    assert.equal(result.sources.length, 1);
    assert.deepEqual(result.plugins, [
        { id: "provider-a", name: "Provider A", status: "success", sourceCount: 1 },
        { id: "provider-b", name: "Provider B", status: "error", sourceCount: 0 },
    ]);
});

test("deduplica fuentes idénticas del mismo proveedor", async () => {
    const source = {
        url: "https://media.example/same.mp4",
        format: "mp4",
        deliveryType: "mp4",
    };
    const { service } = createTestHarness({
        discoverSources: async () => [makeResult("provider-a", [source, source])],
    });

    const result = await service.getEpisodeSources({ tmdbId: 1399, season: 2, episode: 1 });

    assert.equal(result.sources.length, 1);
    assert.equal(result.plugins[0].sourceCount, 1);
});

test("mantiene separadas fuentes iguales de proveedores distintos", async () => {
    const source = {
        url: "https://media.example/same.mp4",
        format: "mp4",
        deliveryType: "mp4",
    };
    const { service } = createTestHarness({
        discoverSources: async () => [
            makeResult("provider-a", [source]),
            makeResult("provider-b", [source]),
        ],
    });

    const result = await service.getEpisodeSources({ tmdbId: 1399, season: 2, episode: 2 });

    assert.equal(result.sources.length, 2);
    assert.deepEqual(
        result.sources.map(source => source.pluginId).sort(),
        ["provider-a", "provider-b"]
    );
});

test("comparte una consulta simultánea para el mismo episodio", async () => {
    let calls = 0;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const { service } = createTestHarness({
        discoverSources: async () => {
            calls += 1;
            await pending;
            return [makeResult("provider-a", [])];
        },
    });

    const identity = { tmdbId: 1399, season: 3, episode: 4 };
    const firstPromise = service.getEpisodeSources(identity);
    const secondPromise = service.getEpisodeSources(identity);

    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    release();

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(first.cached, false);
    assert.equal(second.cached, false);
    assert.deepEqual(first.plugins, second.plugins);
});

test("invalida la caché si las fuentes guardadas ya expiraron", async () => {
    let calls = 0;
    let currentTime = 1000;
    const { service } = createTestHarness({
        now: () => currentTime,
        discoverSources: async () => {
            calls += 1;
            return [makeResult("provider-a", [{
                url: `https://media.example/expiry-${calls}.mp4`,
                format: "mp4",
                deliveryType: "mp4",
            }])];
        },
    });

    const identity = { tmdbId: 1399, season: 1, episode: 9 };
    await service.getEpisodeSources(identity);
    currentTime += 11 * 60 * 1000;
    const refreshed = await service.getEpisodeSources(identity);

    assert.equal(calls, 2);
    assert.equal(refreshed.cached, false);
});

test("rechaza TMDB, temporada y episodio inválidos", async t => {
    const { service } = createTestHarness({
        discoverSources: async () => [],
    });

    const cases = [
        [{ tmdbId: "abc", season: 1, episode: 1 }, "INVALID_TMDB_ID"],
        [{ tmdbId: 1399, season: -1, episode: 1 }, "INVALID_SEASON"],
        [{ tmdbId: 1399, season: 1, episode: 0 }, "INVALID_EPISODE"],
    ];

    for (const [params, expectedCode] of cases) {
        await t.test(expectedCode, async () => {
            await assert.rejects(
                service.getEpisodeSources(params),
                error => error.code === expectedCode
            );
        });
    }
});

test("unifica proveedores y prioriza Latino antes que mayor resolución en español", async () => {
    const { service } = createTestHarness({
        discoverSources: async () => [
            makeResult("provider-spanish", [{
                url: "https://media.example/episode-1080.mp4",
                provider: "Spanish Provider",
                language: "Español",
                quality: "1080p",
                format: "mp4",
            }]),
            makeResult("provider-latino", [{
                url: "https://media.example/episode-720.m3u8",
                provider: "Latino Provider",
                language: "Latino",
                quality: "720p",
                format: "hls",
            }]),
        ],
    });

    const result = await service.getEpisodeSources({
        tmdbId: 1399,
        season: 1,
        episode: 5,
    });

    assert.equal(result.sources.length, 2);
    assert.equal(result.sources[0].pluginId, "provider-latino");
    assert.equal(result.sources[0].language, "Latino");
    assert.equal(result.sources[1].pluginId, "provider-spanish");
    assert.deepEqual(
        result.plugins.map(plugin => ({ id: plugin.id, sourceCount: plugin.sourceCount })),
        [
            { id: "provider-spanish", sourceCount: 1 },
            { id: "provider-latino", sourceCount: 1 },
        ]
    );
});
