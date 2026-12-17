import test from "node:test";
import assert from "node:assert/strict";

import { registerPlugin } from "./plugin-registry.js";
import {
    discoverMovieSources,
    discoverEpisodeSources,
} from "./plugin-manager.js";

const movieCalls = [];
const episodeCalls = [];

registerPlugin({
    id: "manager-test-movie-only",
    name: "Manager movie-only test",
    async searchMovie(params) {
        movieCalls.push(params);
        return [
            { url: "https://example.invalid/movie.mp4" },
            null,
            { notUrl: true },
            { url: "" },
        ];
    },
});

registerPlugin({
    id: "manager-test-episode-only",
    name: "Manager episode-only test",
    async searchEpisode(params) {
        episodeCalls.push(params);
        return [
            { url: "https://example.invalid/episode.m3u8" },
        ];
    },
});

registerPlugin({
    id: "manager-test-both",
    name: "Manager both-capabilities test",
    async searchMovie() {
        return [{ url: "https://example.invalid/both-movie.mp4" }];
    },
    async searchEpisode() {
        return [{ url: "https://example.invalid/both-episode.mp4" }];
    },
});

test("discoverMovieSources conserva el flujo de películas y filtra resultados inválidos", async () => {
    const results = await discoverMovieSources("12345");
    const byId = new Map(results.map(result => [result.pluginId, result]));

    assert.equal(byId.has("manager-test-movie-only"), true);
    assert.equal(byId.has("manager-test-episode-only"), false);
    assert.equal(byId.has("manager-test-both"), true);

    const movieOnly = byId.get("manager-test-movie-only");
    assert.equal(movieOnly.status, "success");
    assert.deepEqual(movieOnly.sources, [
        { url: "https://example.invalid/movie.mp4" },
    ]);

    assert.equal(movieCalls.length, 1);
    assert.equal(movieCalls[0].tmdbId, "12345");
    assert.ok(movieCalls[0].signal instanceof AbortSignal);
});

test("discoverEpisodeSources entrega TMDB, temporada, episodio y AbortSignal", async () => {
    const results = await discoverEpisodeSources({
        tmdbId: "1399",
        season: "1",
        episode: "2",
    });
    const byId = new Map(results.map(result => [result.pluginId, result]));

    assert.equal(byId.has("manager-test-movie-only"), false);
    assert.equal(byId.has("manager-test-episode-only"), true);
    assert.equal(byId.has("manager-test-both"), true);

    assert.equal(byId.get("manager-test-episode-only").status, "success");
    assert.deepEqual(byId.get("manager-test-episode-only").sources, [
        { url: "https://example.invalid/episode.m3u8" },
    ]);

    assert.equal(episodeCalls.length, 1);
    assert.deepEqual({
        tmdbId: episodeCalls[0].tmdbId,
        season: episodeCalls[0].season,
        episode: episodeCalls[0].episode,
    }, {
        tmdbId: "1399",
        season: 1,
        episode: 2,
    });
    assert.ok(episodeCalls[0].signal instanceof AbortSignal);
});

test("discoverEpisodeSources permite temporada especial cero", async () => {
    await assert.doesNotReject(() => discoverEpisodeSources({
        tmdbId: 1399,
        season: 0,
        episode: 1,
    }));
});

test("discoverEpisodeSources rechaza un TMDB ID inválido", async () => {
    await assert.rejects(
        () => discoverEpisodeSources({
            tmdbId: "abc",
            season: 1,
            episode: 1,
        }),
        error => error.code === "INVALID_TMDB_ID"
    );
});

test("discoverEpisodeSources rechaza temporadas inválidas", async () => {
    for (const season of [-1, 1.5, "", "uno"]) {
        await assert.rejects(
            () => discoverEpisodeSources({
                tmdbId: 1399,
                season,
                episode: 1,
            }),
            error => error.code === "INVALID_SEASON"
        );
    }
});

test("discoverEpisodeSources rechaza episodios inválidos", async () => {
    for (const episode of [0, -1, 1.5, "", "dos"]) {
        await assert.rejects(
            () => discoverEpisodeSources({
                tmdbId: 1399,
                season: 1,
                episode,
            }),
            error => error.code === "INVALID_EPISODE"
        );
    }
});

test("los errores de un plugin no interrumpen el descubrimiento de otros", async () => {
    registerPlugin({
        id: "manager-test-episode-error",
        name: "Manager episode error test",
        async searchEpisode() {
            throw new Error("fallo de prueba");
        },
    });

    const results = await discoverEpisodeSources({
        tmdbId: 1399,
        season: 1,
        episode: 2,
    });
    const failed = results.find(
        result => result.pluginId === "manager-test-episode-error"
    );

    assert.equal(failed.status, "error");
    assert.deepEqual(failed.sources, []);
    assert.equal(
        results.some(result =>
            result.pluginId === "manager-test-episode-only" &&
            result.status === "success"
        ),
        true
    );
});

test("el timeout aborta el plugin de episodios y devuelve estado timeout", async () => {
    let observedSignal;

    registerPlugin({
        id: "manager-test-episode-timeout",
        name: "Manager episode timeout test",
        timeoutMs: 1000,
        searchEpisode({ signal }) {
            observedSignal = signal;
            return new Promise(() => {});
        },
    });

    const results = await discoverEpisodeSources({
        tmdbId: 1399,
        season: 1,
        episode: 2,
    });

    const timedOut = results.find(
        result => result.pluginId === "manager-test-episode-timeout"
    );

    assert.equal(timedOut.status, "timeout");
    assert.deepEqual(timedOut.sources, []);
    assert.equal(observedSignal?.aborted, true);
});
