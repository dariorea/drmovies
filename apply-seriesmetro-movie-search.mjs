import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const target = path.resolve("backend/services/seriesmetro/seriesmetro-catalog-client.service.js");
if (!fs.existsSync(target)) {
  console.error(`No se encontró ${target}. Ejecutá este script desde la raíz de zonaweb.`);
  process.exit(1);
}

let source = fs.readFileSync(target, "utf8");
if (source.includes("SERIESMETRO_MOVIE_SEARCH_V1")) {
  console.log("La mejora de búsqueda SeriesMetro ya está aplicada.");
  process.exit(0);
}

const constantsAnchor = "const MAX_TITLE_PROBES = 8;";
if (!source.includes(constantsAnchor)) {
  console.error("No encontré el bloque de constantes esperado. No se modificó ningún archivo.");
  process.exit(1);
}
source = source.replace(constantsAnchor, `${constantsAnchor}\n// SERIESMETRO_MOVIE_SEARCH_V1\nconst MAX_MOVIE_SEARCH_QUERIES = 3;\nconst MAX_MOVIE_SEARCH_CANDIDATES = 5;\nconst MAX_MOVIE_SLUG_PROBES = 14;`);

const start = source.indexOf("async function fetchMoviePage(");
const end = source.indexOf("\nasync function extractFastreamSources", start);
if (start < 0 || end < 0) {
  console.error("No pude localizar fetchMoviePage(). No se modificó ningún archivo.");
  process.exit(1);
}

const replacement = String.raw`function normalizeTitleKey(value) {
    return normalizeText(value)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

function extractMovieSearchLinks(html) {
    const links = [];
    const seen = new Set();

    for (const match of String(html ?? "").matchAll(/href=["']([^"']+)["']/gi)) {
        const href = match[1].replace(/&amp;|&#0?38;/gi, "&");
        const url = safeSiteUrl(href);
        if (!url || !/^\/pelicula\/[^/]+\/?$/i.test(url.pathname)) continue;

        const normalized = url.toString();
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        links.push(normalized);
        if (links.length >= MAX_MOVIE_SEARCH_CANDIDATES) break;
    }

    return links;
}

function extractMoviePageTitles(html) {
    const value = String(html ?? "");
    const headings = [];
    const documentTitles = [];

    for (const match of value.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)) {
        const title = normalizeText(match[1]);
        if (title) headings.push(title);
    }

    for (const match of value.matchAll(/<meta\b[^>]*(?:property|name)=["'](?:og:title|twitter:title)["'][^>]*content=["']([^"']+)["'][^>]*>/gi)) {
        const title = normalizeText(match[1]);
        if (title) documentTitles.push(title);
    }

    for (const match of value.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)) {
        const title = normalizeText(match[1]);
        if (title) documentTitles.push(title);
    }

    return { headings, documentTitles };
}

function cleanMoviePageTitle(value) {
    return normalizeTitleKey(value)
        .replace(/^ver\s+/, "")
        .replace(/\s+pelicula completa\b[\s\S]*$/, "")
        .replace(/\s+ver pelicula\b[\s\S]*$/, "")
        .replace(/\s+seriesmetro\b[\s\S]*$/, "")
        .trim();
}

function movieTitleMatches(html, details, alternatives = []) {
    const expected = [...new Set(
        titleValues(details, alternatives, { contentType: "movie" })
            .map(normalizeTitleKey)
            .filter(value => value.length >= 3)
    )];
    if (!expected.length) return false;

    const { headings, documentTitles } = extractMoviePageTitles(html);
    const primary = headings.length ? headings : documentTitles;
    for (const candidate of primary) {
        const actual = cleanMoviePageTitle(candidate);
        if (expected.some(title => actual === title)) return true;
    }
    // Si la ficha sí publica un título legible y no coincide, no confiamos en
    // un slug parecido: podría tratarse de otra película con el mismo nombre.
    if (headings.length || documentTitles.length) return false;

    // Algunos resultados no publican un H1 utilizable; entonces verificamos el
    // slug de la ficha, quitando los prefijos/sufijos editoriales de SeriesMetro.
    return expected.some(title => {
        const titleSlug = slugify(title);
        if (!titleSlug) return false;
        return [...String(html ?? "").matchAll(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/gi)]
            .some(match => {
                const url = safeSiteUrl(match[1]);
                if (!url || !/^\/pelicula\/[^/]+\/?$/i.test(url.pathname)) return false;
                let slug = url.pathname.split("/").filter(Boolean).pop() ?? "";
                slug = slug.replace(/^ver-/, "").replace(/-actualizado-\d{4}$/i, "").replace(/-\d{4}$/i, "");
                return slug === titleSlug;
            });
    });
}

function buildMovieSearchQueries(details, alternatives = []) {
    const candidates = [
        details?.title,
        details?.original_title,
        details?.originalTitle,
        ...titleValues(details, alternatives, { contentType: "movie" }),
    ];
    const seen = new Set();
    const queries = [];

    for (const value of candidates) {
        const query = normalizeText(value);
        const key = normalizeTitleKey(query);
        if (!key || key.length < 3 || seen.has(key)) continue;
        seen.add(key);
        queries.push(query);
        if (queries.length >= MAX_MOVIE_SEARCH_QUERIES) break;
    }

    return queries;
}

function buildMovieSlugProbes(slugs, details) {
    const base = [...new Set((Array.isArray(slugs) ? slugs : []).filter(Boolean))];
    const year = Number(String(details?.release_date ?? "").slice(0, 4));
    const probes = [...base];

    if (year) {
        for (const slug of base.slice(0, 3)) {
            for (const candidateYear of [year - 1, year, year + 1]) {
                probes.push("ver-" + slug + "-actualizado-" + candidateYear);
            }
        }
    }
    for (const slug of base.slice(0, 3)) probes.push("ver-" + slug);

    return [...new Set(probes)].slice(0, MAX_MOVIE_SLUG_PROBES);
}

async function searchMoviePages({ request, details, alternatives = [], signal, deadline }) {
    const queries = buildMovieSearchQueries(details, alternatives);
    if (!queries.length) return [];

    // El ID de TMDB identifica el contenido dentro de DRMovies. SeriesMetro no
    // expone un ID TMDB consultable aquí: buscamos con sus títulos y validamos
    // la ficha contra los metadatos devueltos por TMDB.
    const searchPages = await Promise.all(queries.map(async query => {
        checkAbort(signal);
        if (Date.now() >= deadline) return null;
        const url = new URL(SERIESMETRO_SITE);
        url.searchParams.set("s", query);
        try {
            return await requestPage(request, url.toString(), {
                signal,
                timeoutMs: requestTimeoutFor(deadline),
                referer: SERIESMETRO_SITE + "/",
            });
        } catch (error) {
            if (signal?.aborted) throw createError("SERIESMETRO_ABORTED");
            return null;
        }
    }));

    const candidateUrls = [...new Set(
        searchPages
            .filter(Boolean)
            .flatMap(page => extractMovieSearchLinks(page.html))
    )].slice(0, MAX_MOVIE_SEARCH_CANDIDATES);

    if (!candidateUrls.length || Date.now() >= deadline) return [];

    const candidatePages = await Promise.all(candidateUrls.map(async url => {
        checkAbort(signal);
        if (Date.now() >= deadline) return null;
        try {
            const page = await requestPage(request, url, {
                signal,
                timeoutMs: requestTimeoutFor(deadline),
                referer: SERIESMETRO_SITE + "/",
            });
            if (!page || !page.html.includes("trembed=")) return null;
            if (!movieYearMatches(page.html, details)) return null;
            if (!movieTitleMatches(page.html, details, alternatives)) return null;
            return { pageUrl: page.url, html: page.html };
        } catch (error) {
            if (signal?.aborted) throw createError("SERIESMETRO_ABORTED");
            return null;
        }
    }));

    return candidatePages.find(Boolean) ? [candidatePages.find(Boolean)] : [];
}

async function fetchMoviePage({ request, slugs, signal, deadline, details, alternatives = [] }) {
    checkAbort(signal);

    const searchedPages = await searchMoviePages({
        request,
        details,
        alternatives,
        signal,
        deadline,
    });
    if (searchedPages.length) return searchedPages[0];

    const probes = buildMovieSlugProbes(slugs, details);
    for (const slug of probes) {
        checkAbort(signal);
        if (Date.now() >= deadline) break;

        const movieUrl = SERIESMETRO_SITE + "/pelicula/" + encodeURIComponent(slug) + "/";
        let moviePage;
        try {
            moviePage = await requestPage(request, movieUrl, {
                signal,
                timeoutMs: requestTimeoutFor(deadline),
                referer: SERIESMETRO_SITE + "/",
            });
        } catch (error) {
            if (signal?.aborted) throw createError("SERIESMETRO_ABORTED");
            continue;
        }

        if (!moviePage || !moviePage.html.includes("trembed=")) continue;
        if (!movieYearMatches(moviePage.html, details)) continue;
        if (!movieTitleMatches(moviePage.html, details, alternatives)) continue;

        return {
            pageUrl: moviePage.url,
            html: moviePage.html,
        };
    }

    return null;
}
`;
source = source.slice(0, start) + replacement + source.slice(end);

const callPattern = /const moviePage = await fetchMoviePage\(\{\s*request,\s*slugs,\s*signal,\s*deadline,\s*details,\s*\}\);/m;
if (!callPattern.test(source)) {
  console.error("No encontré la llamada a fetchMoviePage() esperada. No se escribió el archivo.");
  process.exit(1);
}
source = source.replace(callPattern, `const moviePage = await fetchMoviePage({\n                request,\n                slugs,\n                signal,\n                deadline,\n                details,\n                alternatives,\n            });`);

const exportAnchor = "    fetchMoviePage,\n";
if (!source.includes(exportAnchor)) {
  console.error("No encontré la exportación de internals esperada. No se escribió el archivo.");
  process.exit(1);
}
source = source.replace(exportAnchor, `${exportAnchor}    extractMovieSearchLinks,\n    extractMoviePageTitles,\n    movieTitleMatches,\n    buildMovieSearchQueries,\n    buildMovieSlugProbes,\n    searchMoviePages,\n`);

const backup = `${target}.before-movie-search.bak`;
if (!fs.existsSync(backup)) fs.copyFileSync(target, backup);
fs.writeFileSync(target, source, "utf8");

const packageDir = path.dirname(fileURLToPath(import.meta.url));
const bundledTest = path.join(packageDir, "backend/services/seriesmetro/seriesmetro-movie-search.test.js");
const installedTest = path.resolve("backend/services/seriesmetro/seriesmetro-movie-search.test.js");
if (fs.existsSync(bundledTest) && !fs.existsSync(installedTest)) {
  fs.copyFileSync(bundledTest, installedTest);
}

console.log("Mejora aplicada correctamente.");
console.log(`Original respaldado en: ${backup}`);
console.log(`Archivo actualizado: ${target}`);
if (fs.existsSync(installedTest)) console.log(`Prueba instalada: ${installedTest}`);
