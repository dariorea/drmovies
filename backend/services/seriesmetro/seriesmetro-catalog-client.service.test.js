import test from "node:test";
import assert from "node:assert/strict";

import {
    createSeriesMetroCatalogClient,
    isSeriesMetroSourceAllowed,
    seriesMetroCatalogClientInternals,
    SERIESMETRO_SITE,
} from "./seriesmetro-catalog-client.service.js";

const MOVIE_URL = `${SERIESMETRO_SITE}/pelicula/cindy-la-regia/`;
const SERIES_URL = `${SERIESMETRO_SITE}/serie/vienna-game/`;
const EPISODE_URL = `${SERIESMETRO_SITE}/serie/vienna-game/capitulo/vienna-game-temporada-1-capitulo-1/`;
const OPTION_URL = `${SERIESMETRO_SITE}/?trembed=1&trid=77&trtype=2`;
const EMBED_URL = "https://fastream.to/embed-AbCd1234.html";

function createRequestFixture({
    seriesHtml = '<div data-post="12345"></div>',
    ajaxHtml = `<a href="${EPISODE_URL}">Episodio</a>`,
    episodeHtml,
    optionHtml = `<iframe src="${EMBED_URL}"></iframe>`,
} = {}) {
    const calls = [];

    const request = async (url, options) => {
        calls.push({ url, options });

        if (url === SERIES_URL) {
            return { statusCode: 200, body: seriesHtml, url };
        }
        if (url === `${SERIESMETRO_SITE}/wp-admin/admin-ajax.php`) {
            return { statusCode: 200, body: ajaxHtml, url };
        }
        if (url === EPISODE_URL) {
            return {
                statusCode: 200,
                body: episodeHtml ?? `
                    <span class="year fa-calendar">2026</span>
                    <a href="#options-1"><span class="server">Fastream -Latino</span></a>
                    <div id="options-1"><iframe src="${OPTION_URL.replaceAll("&", "&amp;")}"></iframe></div>
                `,
                url,
            };
        }
        if (url === OPTION_URL) {
            return { statusCode: 200, body: optionHtml, url };
        }

        return { statusCode: 404, body: "not found", url };
    };

    return { request, calls };
}

function createMovieClient(request, {
    details = {
        id: 579792,
        title: "Cindy La Regia",
        original_title: "Cindy La Regia",
        release_date: "2020-01-24",
    },
    alternatives = [],
} = {}) {
    return createSeriesMetroCatalogClient({
        request,
        getMovieDetails: async () => details,
        getAlternativeTitles: async () => alternatives,
    });
}

function createClient(request) {
    return createSeriesMetroCatalogClient({
        request,
        getTvDetails: async () => ({
            id: 288120,
            name: "Vienna Game",
            original_name: "Vienna Game",
            first_air_date: "2026-11-18",
            last_air_date: "2026-11-18",
        }),
        getTvAlternativeTitles: async () => [],
    });
}

test("encuentra el episodio por TMDB, temporada y capítulo, y devuelve Fastream", async () => {
    const { request, calls } = createRequestFixture();
    const client = createClient(request);

    const sources = await client.searchEpisode({
        tmdbId: "288120",
        season: 1,
        episode: 1,
    });

    assert.equal(sources.length, 1);
    assert.equal(sources[0].url, EMBED_URL);
    assert.equal(sources[0].resolverId, "fastream");
    assert.equal(sources[0].format, "resolver");
    assert.equal(sources[0].deliveryType, "resolver");
    assert.equal(sources[0].language, "Latino");
    assert.equal(sources[0].headers.Referer, EPISODE_URL);

    const ajaxCall = calls.find(call => call.url.endsWith("/wp-admin/admin-ajax.php"));
    assert.equal(ajaxCall.options.method, "POST");
    assert.match(ajaxCall.options.body, /action=action_select_season/);
    assert.match(ajaxCall.options.body, /season=1/);
    assert.match(ajaxCall.options.body, /post=12345/);
    assert.equal(ajaxCall.options.headers["Content-Type"], "application/x-www-form-urlencoded");

    assert.equal(isSeriesMetroSourceAllowed(sources[0]), true);
});

test("prueba títulos alternativos de TMDB antes de abandonar la búsqueda", async () => {
    const calls = [];
    const request = async (url, options) => {
        calls.push(url);
        if (url === `${SERIESMETRO_SITE}/serie/titulo-espanol/`) {
            return { statusCode: 200, body: '<div data-post="55"></div>', url };
        }
        if (url.endsWith("admin-ajax.php")) {
            return { statusCode: 200, body: `<a href="${EPISODE_URL}">1x1</a>`, url };
        }
        if (url === EPISODE_URL) {
            return {
                statusCode: 200,
                body: `<a href="#options-1"><span class="server">Fastream -Latino</span></a><div id="options-1"><iframe src="${OPTION_URL}"></iframe></div>`,
                url,
            };
        }
        if (url === OPTION_URL) return { statusCode: 200, body: `<iframe src="${EMBED_URL}"></iframe>`, url };
        return { statusCode: 404, body: "", url };
    };

    const client = createSeriesMetroCatalogClient({
        request,
        getTvDetails: async () => ({ id: 1, name: "A Different Title", original_name: "Original Title", first_air_date: "2020-01-01" }),
        getTvAlternativeTitles: async () => [{ iso_3166_1: "MX", title: "Título Español" }],
    });

    const sources = await client.searchEpisode({ tmdbId: "1", season: 1, episode: 1 });
    assert.equal(sources.length, 1);
    assert.ok(calls.includes(`${SERIESMETRO_SITE}/serie/titulo-espanol/`));
});

test("rechaza embeds fuera de Fastream y etiquetas sin idioma conocido", async () => {
    const { request } = createRequestFixture({
        optionHtml: '<iframe src="https://evil.example/embed.html"></iframe>',
    });
    const client = createClient(request);
    const sources = await client.searchEpisode({ tmdbId: "288120", season: 1, episode: 1 });
    assert.deepEqual(sources, []);
});

test("no acepta un Referer que no pertenezca al sitio ni otro resolver", () => {
    assert.equal(isSeriesMetroSourceAllowed({
        url: EMBED_URL,
        format: "resolver",
        deliveryType: "resolver",
        resolverId: "fastream",
        requiresProxy: true,
        headers: { Referer: "https://attacker.example/" },
    }), false);

    assert.equal(isSeriesMetroSourceAllowed({
        url: "https://evil.example/embed-AbCd1234.html",
        format: "resolver",
        deliveryType: "resolver",
        resolverId: "fastream",
        requiresProxy: true,
        headers: { Referer: `${SERIESMETRO_SITE}/` },
    }), false);
});

test("rechaza identidades de episodio inválidas", async () => {
    const { request } = createRequestFixture();
    const client = createClient(request);

    await assert.rejects(
        client.searchEpisode({ tmdbId: "abc", season: 1, episode: 1 }),
        error => error.code === "INVALID_TMDB_ID"
    );
    await assert.rejects(
        client.searchEpisode({ tmdbId: "288120", season: -1, episode: 1 }),
        error => error.code === "INVALID_SEASON"
    );
    await assert.rejects(
        client.searchEpisode({ tmdbId: "288120", season: 1, episode: 0 }),
        error => error.code === "INVALID_EPISODE"
    );
});

test("los helpers generan slugs sin duplicados y encuentran el capítulo exacto", () => {
    const slugs = seriesMetroCatalogClientInternals.buildTitleSlugs({
        name: "El Corazón de la Bestia",
        original_name: "The Beast's Heart",
        first_air_date: "2024-01-01",
    }, [{ iso_3166_1: "MX", title: "El corazón de la bestia" }]);

    assert.deepEqual(slugs.slice(0, 2), ["el-corazon-de-la-bestia", "the-beast-s-heart"]);
    assert.equal(seriesMetroCatalogClientInternals.findEpisodeHref(
        `<a href="${EPISODE_URL}">E1</a>`, 1, 1
    ), EPISODE_URL);
});


test("encuentra una película por TMDB y devuelve sus fuentes Fastream", async () => {
    const calls = [];
    const movieHtml = `
        <span class="year fa-calendar">2020</span>
        <a href="#options-1"><span class="server">Fastream -Latino</span></a>
        <div id="options-1"><iframe src="${OPTION_URL.replaceAll("&", "&amp;")}"></iframe></div>
    `;
    const request = async (url, options) => {
        calls.push({ url, options });
        if (url === MOVIE_URL) return { statusCode: 200, body: movieHtml, url };
        if (url === OPTION_URL) return {
            statusCode: 200,
            body: `<iframe src="${EMBED_URL}"></iframe>`,
            url,
        };
        return { statusCode: 404, body: "not found", url };
    };

    const client = createMovieClient(request);
    const sources = await client.searchMovie({ tmdbId: "579792" });

    assert.equal(sources.length, 1);
    assert.equal(sources[0].url, EMBED_URL);
    assert.equal(sources[0].resolverId, "fastream");
    assert.equal(sources[0].format, "resolver");
    assert.equal(sources[0].deliveryType, "resolver");
    assert.equal(sources[0].language, "Latino");
    assert.equal(sources[0].headers.Referer, MOVIE_URL);
    assert.equal(isSeriesMetroSourceAllowed(sources[0]), true);

    const optionCall = calls.find(call => call.url === OPTION_URL);
    assert.equal(optionCall.options.headers.Referer, MOVIE_URL);
});

test("busca películas con títulos alternativos de TMDB", async () => {
    const calls = [];
    const request = async (url, options) => {
        calls.push(url);
        if (url === MOVIE_URL) {
            return {
                statusCode: 200,
                body: `
                    <span class="year fa-calendar">2020</span>
                    <a href="#options-1"><span class="server">Fastream -Español</span></a>
                    <div id="options-1"><iframe src="${OPTION_URL}"></iframe></div>
                `,
                url,
            };
        }
        if (url === OPTION_URL) {
            return { statusCode: 200, body: `<iframe src="${EMBED_URL}"></iframe>`, url };
        }
        return { statusCode: 404, body: "", url };
    };

    const client = createMovieClient(request, {
        details: {
            id: 579792,
            title: "An Unlisted Title",
            original_title: "Another Original Title",
            release_date: "2020-01-24",
        },
        alternatives: [{ iso_3166_1: "MX", title: "Cindy La Regia" }],
    });

    const sources = await client.searchMovie({ tmdbId: "579792" });
    assert.equal(sources.length, 1);
    assert.equal(sources[0].language, "Español");
    assert.ok(calls.includes(MOVIE_URL));
});

test("descarta la página de película si el año contradice a TMDB", async () => {
    const request = async (url) => {
        if (url === MOVIE_URL) {
            return {
                statusCode: 200,
                body: `
                    <span class="year fa-calendar">2015</span>
                    <a href="#options-1"><span class="server">Fastream -Latino</span></a>
                    <div id="options-1"><iframe src="${OPTION_URL}"></iframe></div>
                `,
                url,
            };
        }
        return { statusCode: 404, body: "", url };
    };

    const client = createMovieClient(request);
    const sources = await client.searchMovie({ tmdbId: "579792" });
    assert.deepEqual(sources, []);
});

test("rechaza un TMDB ID inválido al buscar películas", async () => {
    const client = createMovieClient(async () => {
        throw new Error("no debe consultar la red");
    });

    await assert.rejects(
        client.searchMovie({ tmdbId: "abc" }),
        error => error.code === "INVALID_TMDB_ID"
    );
});
