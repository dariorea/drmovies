import test from "node:test";
import assert from "node:assert/strict";

import {
    createEpisodePlaybackManager,
} from "./episode-playback-manager.service.js";

const identity = {
    tmdbId: "1399",
    season: 1,
    episode: 2,
};

const resolverSource = {
    id: "source-fastream",
    url: "https://fastream.to/embed-AbCd1234.html",
    tmdbId: identity.tmdbId,
    season: identity.season,
    episode: identity.episode,
    contentType: "episode",
    pluginId: "seriesmetro",
    pluginName: "SeriesMetro",
    provider: "SeriesMetro",
    server: "Fastream",
    quality: "1080p",
    language: "Desconocido",
    format: "resolver",
    deliveryType: "resolver",
    resolverId: "fastream",
    requiresProxy: true,
    headers: {
        Referer: "https://www3.seriesmetro.net/",
    },
    providerTtl: 600,
    status: "proxy_required",
};

function createManager(overrides = {}) {
    const calls = {
        resolve: [],
        normalize: [],
        store: [],
        createSession: [],
        approved: [],
    };

    const derived = {
        url: "https://cdn.example.test/master.m3u8",
        provider: "SeriesMetro",
        server: "Fastream",
        quality: "1080p",
        language: "Desconocido",
        format: "hls",
        deliveryType: "hls",
        requiresProxy: true,
        headers: {
            Referer: "https://fastream.to/",
            "User-Agent": "DRMovies-Test",
        },
        providerTtl: 600,
    };

    const manager = createEpisodePlaybackManager({
        getStoredSource: overrides.getStoredSource || (() => resolverSource),
        getOrCreateSource: overrides.getOrCreateSource || (source => {
            calls.store.push(source);
            return { id: "derived-source", source: { ...source, id: "derived-source" } };
        }),
        createSession: overrides.createSession || (params => {
            calls.createSession.push(params);
            return {
                id: "session-123",
                contentType: "episode",
                tmdbId: params.tmdbId,
                season: params.season,
                episode: params.episode,
                sourceId: params.sourceId,
                originalSourceId: params.originalSourceId,
                pluginId: "seriesmetro",
            };
        }),
        resolve: overrides.resolve || (async (url, options) => {
            calls.resolve.push({ url, options });
            return {
                streams: [{
                    url: derived.url,
                    format: "hls",
                    deliveryType: "hls",
                    requiresProxy: true,
                    quality: "1080p",
                    language: "Desconocido",
                    server: "Fastream",
                    headers: derived.headers,
                }],
                error: null,
            };
        }),
        normalize: overrides.normalize || (async source => {
            calls.normalize.push(source);
            return source;
        }),
        assertPluginApproved: overrides.assertPluginApproved || (source => {
            calls.approved.push(source.pluginId);
        }),
    });

    return { manager, calls, derived };
}

test("resuelve Fastream antes de crear una sesión de episodio HLS", async () => {
    const { manager, calls, derived } = createManager();

    const result = await manager.prepareEpisodePlayback({
        sourceId: "source-fastream",
        ...identity,
    });

    assert.equal(calls.approved[0], "seriesmetro");
    assert.equal(calls.resolve.length, 1);
    assert.equal(calls.resolve[0].url, resolverSource.url);
    assert.equal(calls.resolve[0].options.resolverId, "fastream");
    assert.equal(
        calls.resolve[0].options.referer,
        "https://www3.seriesmetro.net/"
    );
    assert.equal(calls.normalize[0].url, derived.url);
    assert.equal(calls.store[0].format, "hls");
    assert.equal(calls.store[0].deliveryType, "hls");
    assert.equal(calls.store[0].contentType, "episode");
    assert.equal(calls.store[0].pluginId, "seriesmetro");
    assert.equal(calls.createSession[0].sourceId, "derived-source");
    assert.equal(calls.createSession[0].originalSourceId, "source-fastream");
    assert.equal(result.session.id, "session-123");
    assert.equal(result.source.id, "derived-source");
});

test("rechaza un resolver no incluido en la allowlist", async () => {
    const source = { ...resolverSource, resolverId: "unknown-resolver" };
    const { manager, calls } = createManager({
        getStoredSource: () => source,
    });

    await assert.rejects(
        manager.prepareEpisodePlayback({ sourceId: "source-fastream", ...identity }),
        error => error.message === "SOURCE_REQUIRES_UNSUPPORTED_PROXY"
    );
    assert.equal(calls.resolve.length, 0);
});

test("rechaza una fuente perteneciente a otro episodio antes de resolverla", async () => {
    const source = { ...resolverSource, episode: 3 };
    const { manager, calls } = createManager({
        getStoredSource: () => source,
    });

    await assert.rejects(
        manager.prepareEpisodePlayback({ sourceId: "source-fastream", ...identity }),
        error => error.message === "SOURCE_EPISODE_MISMATCH"
    );
    assert.equal(calls.resolve.length, 0);
});

test("no crea una sesión si el extractor no devuelve un stream reproducible", async () => {
    const { manager, calls } = createManager({
        resolve: async () => ({ streams: [], error: "unsupported_player" }),
    });

    await assert.rejects(
        manager.prepareEpisodePlayback({ sourceId: "source-fastream", ...identity }),
        error => error.message === "EPISODE_RESOLUTION_FAILED" &&
            error.details.resolverError === "unsupported_player"
    );
    assert.equal(calls.store.length, 0);
    assert.equal(calls.createSession.length, 0);
});

test("mantiene el flujo directo para fuentes MP4/HLS ya reproducibles", async () => {
    const directSource = {
        ...resolverSource,
        url: "https://cdn.example.test/episode.mp4",
        format: "mp4",
        deliveryType: "file",
        resolverId: undefined,
        status: "proxy_required",
    };
    const { manager, calls } = createManager({
        getStoredSource: () => directSource,
    });

    const result = await manager.prepareEpisodePlayback({
        sourceId: "direct-source",
        ...identity,
    });

    assert.equal(calls.resolve.length, 0);
    assert.equal(calls.createSession[0].sourceId, "direct-source");
    assert.equal(result.session.id, "session-123");
});
