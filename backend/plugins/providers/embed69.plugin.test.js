import test from "node:test";
import assert from "node:assert/strict";

import {
    createEmbed69Plugin,
} from "./embed69.plugin.js";

function createDependencies(overrides = {}) {
    const calls = {
        tmdb: [],
        fetch: [],
        parse: [],
        resolve: [],
    };

    const dependencies = {
        async getExternalIds(tmdbId) {
            calls.tmdb.push(tmdbId);
            return { imdb_id: "tt22084616" };
        },

        async fetchText(url, options) {
            calls.fetch.push({ url, options });

            return {
                statusCode: 200,
                body: "<html>Embed69 test page</html>",
            };
        },

        parsePage(html) {
            calls.parse.push(html);

            return {
                embeds: [
                    {
                        url: "https://morencius.com/embed/test123",
                        server: "vidhide",
                        language: "Latino",
                    },
                    {
                        url: "https://playerwish.com/e/test456",
                        server: "streamwish",
                        language: "Castellano",
                    },
                ],
            };
        },

        async resolve(url, options) {
            calls.resolve.push({ url, options });

            return {
                streams: [{
                    url: "https://cdn.example.com/master.m3u8",
                    quality: "1080p",
                    format: "hls",
                    language: "Desconocido",
                    server: "test-server",
                    requiresProxy: true,
                }],
            };
        },

        ...overrides,
    };

    return {
        plugin: createEmbed69Plugin(dependencies),
        calls,
    };
}

test("Embed69 plugin", async (t) => {
    await t.test("recorre TMDB, Embed69, parser y resolver", async () => {
        const { plugin, calls } = createDependencies();

        const sources = await plugin.searchMovie({
            tmdbId: "123",
        });

        assert.deepEqual(calls.tmdb, ["123"]);
        assert.equal(calls.fetch.length, 1);
        assert.equal(calls.parse.length, 1);
        assert.equal(calls.resolve.length, 2);

        assert.equal(
            calls.fetch[0].url,
            "https://embed69.org/f/tt22084616",
        );

        assert.equal(sources.length, 2);
        assert.equal(sources[0].provider, "Embed69");
        assert.equal(sources[0].language, "Latino");
        assert.equal(sources[0].server, "test-server");
        assert.equal(sources[0].requiresProxy, true);
        assert.equal(sources[1].language, "Castellano");
    });

    await t.test("rechaza un TMDB ID inválido", async () => {
        const { plugin, calls } = createDependencies();

        await assert.rejects(
            plugin.searchMovie({ tmdbId: "abc" }),
            { code: "INVALID_TMDB_ID" },
        );

        assert.equal(calls.tmdb.length, 0);
    });

    await t.test("rechaza una película sin IMDb ID", async () => {
        const { plugin } = createDependencies({
            async getExternalIds() {
                return { imdb_id: null };
            },
        });

        await assert.rejects(
            plugin.searchMovie({ tmdbId: "123" }),
            { code: "EMBED69_IMDB_ID_NOT_FOUND" },
        );
    });

    await t.test("rechaza respuestas HTTP fallidas", async () => {
        const { plugin } = createDependencies({
            async fetchText() {
                return {
                    statusCode: 503,
                    body: "Service unavailable",
                };
            },
        });

        await assert.rejects(
            plugin.searchMovie({ tmdbId: "123" }),
            { code: "EMBED69_HTTP_503" },
        );
    });

    await t.test("no intenta procesar una página bloqueada", async () => {
        const { plugin, calls } = createDependencies({
            async fetchText() {
                return {
                    statusCode: 200,
                    body: "<html>Access denied</html>",
                };
            },
        });

        await assert.rejects(
            plugin.searchMovie({ tmdbId: "123" }),
            { code: "EMBED69_ACCESS_BLOCKED" },
        );

        assert.equal(calls.parse.length, 0);
        assert.equal(calls.resolve.length, 0);
    });

    await t.test("respeta una señal abortada al comenzar", async () => {
        const controller = new AbortController();
        controller.abort();

        const { plugin, calls } = createDependencies();

        await assert.rejects(
            plugin.searchMovie({
                tmdbId: "123",
                signal: controller.signal,
            }),
            { code: "EMBED69_ABORTED" },
        );

        assert.equal(calls.tmdb.length, 0);
    });

    it("solo devuelve fuentes en español y descarta subtituladas o desconocidas", async () => {
        const plugin = createLaMoviePlugin({
            getDetails: async () => ({
                title: "Matrix",
                original_title: "The Matrix",
                release_date: "1999-03-31",
            }),

            request: async (url) => {
                if (url.includes("/wp-api/v1/search")) {
                    return {
                        statusCode: 200,
                        body: JSON.stringify({
                            data: {
                                posts: [
                                    {
                                        _id: 4114,
                                        title: "Matrix (1999)",
                                        release_date: "1999-03-31",
                                    },
                                ],
                            },
                        }),
                    };
                }

                return {
                    statusCode: 200,
                    body: JSON.stringify({
                        data: {
                            embeds: [
                                {
                                    url: "https://vimeos.net/embed-latino.html",
                                    language: "latino",
                                    quality: "1080p",
                                },
                                {
                                    url: "https://vimeos.net/embed-castellano.html",
                                    language: "castellano",
                                    quality: "720p",
                                },
                                {
                                    url: "https://vimeos.net/embed-subtitulado.html",
                                    language: "subtitulado",
                                    quality: "1080p",
                                },
                                {
                                    url: "https://vimeos.net/embed-desconocido.html",
                                    quality: "1080p",
                                },
                            ],
                        },
                    }),
                };
            },
        });

        const sources = await plugin.searchMovie({
            tmdbId: "603",
        });

        assert.equal(sources.length, 2);

        assert.deepEqual(
            sources.map(source => source.language),
            ["Latino", "Castellano"]
        );

        assert.deepEqual(
            sources.map(source => source.quality),
            ["1080p", "720p"]
        );
    });


    await t.test("devuelve vacío cuando no hay embeds", async () => {
        const { plugin, calls } = createDependencies({
            parsePage() {
                return { embeds: [] };
            },
        });

        const sources = await plugin.searchMovie({
            tmdbId: "123",
        });

        assert.deepEqual(sources, []);
        assert.equal(calls.resolve.length, 0);
    });
});
