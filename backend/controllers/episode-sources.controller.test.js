import test from "node:test";
import assert from "node:assert/strict";

import {
    createEpisodeSourcesController,
} from "./episode-sources.controller.js";

function createResponse() {
    return {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
}

test("consulta fuentes para un episodio y admite force refresh", async () => {
    let received;
    const controller = createEpisodeSourcesController({
        getEpisodeSources: async (identity, options) => {
            received = { identity, options };
            return { ...identity, contentType: "episode", sources: [], plugins: [], cached: false };
        },
    });

    const req = {
        params: { id: "1399", season: "1", episode: "2" },
        query: { refresh: "1" },
    };
    const res = createResponse();

    await controller(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(received, {
        identity: { tmdbId: "1399", season: 1, episode: 2 },
        options: { forceRefresh: true },
    });
    assert.equal(res.body.contentType, "episode");
});

test("permite temporada especial cero", async () => {
    let receivedSeason;
    const controller = createEpisodeSourcesController({
        getEpisodeSources: async identity => {
            receivedSeason = identity.season;
            return { ...identity, sources: [], plugins: [], cached: false };
        },
    });

    const res = createResponse();
    await controller({
        params: { id: "1399", season: "0", episode: "1" },
        query: {},
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(receivedSeason, 0);
});

test("rechaza TMDB ID inválido", async () => {
    let called = false;
    const controller = createEpisodeSourcesController({
        getEpisodeSources: async () => { called = true; return {}; },
    });
    const res = createResponse();

    await controller({
        params: { id: "bad", season: "1", episode: "1" },
        query: {},
    }, res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVALID_TMDB_ID");
    assert.equal(called, false);
});

test("rechaza temporadas y episodios inválidos", async () => {
    const controller = createEpisodeSourcesController({
        getEpisodeSources: async () => ({ sources: [] }),
    });

    for (const [season, episode, code] of [
        ["-1", "1", "INVALID_SEASON"],
        ["1.5", "1", "INVALID_SEASON"],
        ["1", "0", "INVALID_EPISODE"],
        ["1", "x", "INVALID_EPISODE"],
    ]) {
        const res = createResponse();
        await controller({
            params: { id: "1399", season, episode },
            query: {},
        }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, code);
    }
});

test("convierte errores inesperados en una respuesta 500", async () => {
    const controller = createEpisodeSourcesController({
        getEpisodeSources: async () => { throw new Error("internal test"); },
    });
    const res = createResponse();

    await controller({
        params: { id: "1399", season: "1", episode: "1" },
        query: {},
    }, res);

    assert.equal(res.statusCode, 500);
    assert.equal(res.body.code, "EPISODE_SOURCE_DISCOVERY_FAILED");
});
