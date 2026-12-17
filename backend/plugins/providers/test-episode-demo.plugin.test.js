import test from "node:test";
import assert from "node:assert/strict";

import {
    testEpisodeDemoPlugin,
    testEpisodeDemoInternals,
} from "./test-episode-demo.plugin.js";

test("provee un HLS público de demostración con proxy interno", async () => {
    const sources = await testEpisodeDemoPlugin.searchEpisode({
        tmdbId: "1399",
        season: 1,
        episode: 2,
        signal: new AbortController().signal,
    });

    assert.equal(sources.length, 1);

    const source = sources[0];

    assert.equal(source.url, testEpisodeDemoInternals.DEMO_HLS_URL);
    assert.equal(source.provider, "HLS público de demostración");
    assert.equal(source.server, "Mux Test Streams");
    assert.equal(source.quality, "Adaptativa (ABR)");
    assert.equal(source.format, "hls");
    assert.equal(source.deliveryType, "hls");
    assert.equal(source.requiresProxy, true);
    assert.equal(source.language, "Demostración");
    assert.equal(source.providerTtl, 600);
});

test("rechaza una búsqueda cancelada", async () => {
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
        testEpisodeDemoPlugin.searchEpisode({
            tmdbId: "1399",
            season: 1,
            episode: 2,
            signal: controller.signal,
        }),
        error => error.code === "TEST_EPISODE_ABORTED"
    );
});