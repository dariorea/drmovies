
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
    createLaMoviePlugin,
} from "./lamovie.plugin.js";

describe("lamovie.plugin", () => {
    it("rechaza un TMDB ID inválido", async () => {
        const plugin = createLaMoviePlugin();

        await assert.rejects(
            plugin.searchMovie({ tmdbId: "abc" }),
            { code: "INVALID_TMDB_ID" }
        );
    });

    it("devuelve embeds Vimeos válidos y conserva idioma y calidad", async () => {
        const calls = [];

        const plugin = createLaMoviePlugin({
            getDetails: async () => ({
                title: "Matrix",
                original_title: "The Matrix",
                release_date: "1999-03-31",
            }),

            request: async (url) => {
                calls.push(url);

                if (url.includes("/wp-api/v1/search")) {
                    return {
                        statusCode: 200,
                        body: JSON.stringify({
                            data: {
                                posts: [
                                    { _id: 4114, title: "Matrix (1999)", release_date: "1999-03-31" },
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
                                    url: "https://vimeos.net/embed-n1heuxm4500w.html",
                                    language: "latino",
                                    quality: "Full HD",
                                },
                                {
                                    url: "https://example.com/embed.html",
                                    language: "castellano",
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

        assert.equal(sources.length, 1);
        assert.equal(sources[0].url, "https://vimeos.net/embed-n1heuxm4500w.html");
        assert.equal(sources[0].language, "Latino");
        assert.equal(sources[0].quality, "1080p");
        assert.equal(sources[0].resolverId, "vimeos");
        assert.equal(sources[0].deliveryType, "resolver");
        assert.equal(calls.length, 3);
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


    it("no selecciona películas con año incompatible", async () => {
        const plugin = createLaMoviePlugin({
            getDetails: async () => ({
                title: "Matrix",
                original_title: "The Matrix",
                release_date: "1999-03-31",
            }),

            request: async () => ({
                statusCode: 200,
                body: JSON.stringify({
                    data: {
                        posts: [
                            { _id: 999, title: "Matrix (2021)", release_date: "2021-12-16" },
                        ],
                    },
                }),
            }),
        });

        const sources = await plugin.searchMovie({
            tmdbId: "603",
        });

        assert.deepEqual(sources, []);
    });
});


