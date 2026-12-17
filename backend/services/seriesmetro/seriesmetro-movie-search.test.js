import test from "node:test";
import assert from "node:assert/strict";
import { seriesMetroCatalogClientInternals as internals } from "./seriesmetro-catalog-client.service.js";

const SITE = "https://www3.seriesmetro.net";
const MOVIE_URL = `${SITE}/pelicula/ver-el-grinch-actualizado-2019/`;
const DETAILS = {
    id: 360920,
    title: "El Grinch",
    original_title: "The Grinch",
    release_date: "2018-11-09",
};

const PAGE = `<!doctype html>
<html><head><title>Ver El Grinch Película Completa en Español Latino - SeriesMetro</title>
<link rel="canonical" href="${MOVIE_URL}"></head>
<body><h1>El Grinch</h1><span class="year fa-calendar">2018</span>
<div id="options-1"><iframe data-src="${SITE}/?trembed=1"></iframe></div></body></html>`;

function fakeRequestForMovie({ pageHtml = PAGE, searchHtml = `<a href="${MOVIE_URL}">El Grinch</a>` } = {}) {
    const calls = [];
    const request = async (url, options = {}) => {
        calls.push({ url: String(url), options });
        if (String(url).includes("?s=")) {
            return { statusCode: 200, url: String(url), body: searchHtml };
        }
        if (String(url) === MOVIE_URL) {
            return { statusCode: 200, url: MOVIE_URL, body: pageHtml };
        }
        return { statusCode: 404, url: String(url), body: "" };
    };
    return { request, calls };
}

test("extracts only same-site movie ficha links from search results", () => {
    const html = `<a href="${MOVIE_URL}">El Grinch</a>
        <a href="https://evil.example/pelicula/otra/">externo</a>
        <a href="${SITE}/serie/otra/">serie</a>
        <a href="${MOVIE_URL}">duplicado</a>`;
    assert.deepEqual(internals.extractMovieSearchLinks(html), [MOVIE_URL]);
});

test("builds searches from the localized and original TMDB movie titles", () => {
    assert.deepEqual(
        internals.buildMovieSearchQueries(DETAILS, []),
        ["El Grinch", "The Grinch"],
    );
});

test("matches the SeriesMetro page title and tolerates its editorial year suffix in the slug", () => {
    assert.equal(internals.movieTitleMatches(PAGE, DETAILS, []), true);
    assert.deepEqual(
        internals.buildMovieSlugProbes(["el-grinch", "the-grinch"], DETAILS).slice(0, 5),
        [
            "el-grinch",
            "the-grinch",
            "ver-el-grinch-actualizado-2017",
            "ver-el-grinch-actualizado-2018",
            "ver-el-grinch-actualizado-2019",
        ],
    );
});

test("finds El Grinch through the site's search catalog and validates TMDB title and year", async () => {
    const { request, calls } = fakeRequestForMovie();
    const found = await internals.fetchMoviePage({
        request,
        slugs: ["el-grinch", "the-grinch"],
        signal: undefined,
        deadline: Date.now() + 12000,
        details: DETAILS,
        alternatives: [],
    });

    assert.equal(found?.pageUrl, MOVIE_URL);
    assert.ok(calls.some(call => call.url === `${SITE}/?s=El+Grinch`));
    assert.ok(calls.some(call => call.url === MOVIE_URL));
});

test("rejects a same-year search result whose actual title is another movie", async () => {
    const unrelated = PAGE.replace("<h1>El Grinch</h1>", "<h1>El Grinch 2</h1>")
        .replace("<title>Ver El Grinch Película Completa en Español Latino - SeriesMetro</title>", "<title>Ver El Grinch 2 Película Completa - SeriesMetro</title>")
        .replace(`href="${MOVIE_URL}"`, `href="${MOVIE_URL}"`);
    const { request } = fakeRequestForMovie({ pageHtml: unrelated });
    const found = await internals.fetchMoviePage({
        request,
        slugs: [],
        signal: undefined,
        deadline: Date.now() + 12000,
        details: DETAILS,
        alternatives: [],
    });
    assert.equal(found, null);
});
