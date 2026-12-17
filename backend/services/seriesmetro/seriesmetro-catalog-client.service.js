export const SERIESMETRO_SITE = "https://www3.seriesmetro.net";
const SERIESMETRO_ORIGIN = new URL(SERIESMETRO_SITE).origin;
const FASTREAM_HOSTS = new Set(["fastream.to"]);

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const SITE_HEADERS = {
    "User-Agent": USER_AGENT,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
};

const REQUEST_TIMEOUT_MS = 5000;

async function defaultRequest(...args) {
    const { requestText } = await import("../resolver/resolver-client.service.js");
    return requestText(...args);
}
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_TITLE_PROBES = 8;
// SERIESMETRO_MOVIE_SEARCH_V1
const MAX_MOVIE_SEARCH_QUERIES = 3;
const MAX_MOVIE_SEARCH_CANDIDATES = 5;
const MAX_MOVIE_SLUG_PROBES = 14;
const MAX_PLAYER_OPTIONS = 8;
const MAX_EMBED_LOOKUPS = 4;
const MAX_LOOKUP_TIME_MS = 13000;

function createError(code, message = code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function checkAbort(signal) {
    if (signal?.aborted) {
        throw createError("SERIESMETRO_ABORTED", "La consulta fue cancelada");
    }
}

function normalizeText(value) {
    return String(value ?? "")
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;|&#160;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&#0?39;|&apos;/gi, "'")
        .replace(/&quot;/gi, '"')
        .replace(/&#([0-9]+);/g, (_, code) => String.fromCodePoint(Number(code)))
        .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
        .replace(/\s+/g, " ")
        .trim();
}

function slugify(value) {
    return String(value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/&/g, " y ")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function titleValues(details, alternatives, { contentType = "tv" } = {}) {
    const preferredAlternatives = (Array.isArray(alternatives) ? alternatives : [])
        .filter(item => item && typeof item === "object" && typeof item.title === "string")
        .sort((a, b) => {
            const rank = value => ({ MX: 0, ES: 1, US: 2, AR: 3 }[value] ?? 10);
            return rank(a.iso_3166_1) - rank(b.iso_3166_1);
        })
        .map(item => item.title);

    const primaryTitles = contentType === "movie"
        ? [details?.title, details?.original_title, details?.originalTitle]
        : [details?.name, details?.original_name, details?.originalName];

    return [
        ...preferredAlternatives,
        ...primaryTitles,
    ]
        .filter(value => typeof value === "string" && value.trim())
        .map(value => value.trim());
}

function buildTitleSlugs(details, alternatives, { contentType = "tv" } = {}) {
    const unique = [...new Set(
        titleValues(details, alternatives, { contentType })
            .map(slugify)
            .filter(Boolean)
    )];
    const date = contentType === "movie"
        ? details?.release_date
        : details?.first_air_date;
    const year = String(date ?? "").slice(0, 4);
    const withYear = /^\d{4}$/.test(year)
        ? unique.filter(slug => !slug.endsWith(`-${year}`)).map(slug => `${slug}-${year}`)
        : [];

    return [...new Set([...unique, ...withYear])].slice(0, MAX_TITLE_PROBES);
}

function safeSiteUrl(value, base = SERIESMETRO_SITE) {
    try {
        const url = new URL(value, base);
        if (
            url.protocol !== "https:" ||
            url.origin !== SERIESMETRO_ORIGIN ||
            url.username ||
            url.password ||
            url.port
        ) {
            return null;
        }
        return url;
    } catch {
        return null;
    }
}

function isFastreamEmbed(value) {
    try {
        const url = new URL(value);
        const hostname = url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
        return (
            url.protocol === "https:" &&
            FASTREAM_HOSTS.has(hostname) &&
            !url.username &&
            !url.password &&
            !url.port &&
            !url.hash &&
            url.pathname.length > 1 &&
            url.pathname.length <= 512
        );
    } catch {
        return false;
    }
}

function requestOptions({ signal, referer, method = "GET", body, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    return {
        method,
        ...(body !== undefined ? { body } : {}),
        timeoutMs: Math.max(1000, Math.min(REQUEST_TIMEOUT_MS, timeoutMs)),
        maxBytes: MAX_REQUEST_BYTES,
        maxRedirects: 3,
        redirect: "follow",
        signal,
        headers: {
            ...SITE_HEADERS,
            ...(referer ? { Referer: referer } : {}),
            ...(method === "POST"
                ? { "Content-Type": "application/x-www-form-urlencoded" }
                : {}),
        },
    };
}

async function requestPage(request, url, options = {}) {
    const response = await request(url, requestOptions(options));
    const finalUrl = safeSiteUrl(response.url || url, url);

    if (!finalUrl || response.statusCode !== 200) return null;

    return {
        url: finalUrl.toString(),
        html: String(response.body ?? ""),
    };
}

function extractPostId(html) {
    const match = String(html ?? "").match(/\bdata-post=["'](\d+)["']/i);
    return match?.[1] ?? null;
}

function findEpisodeHref(html, season, episode) {
    for (const match of String(html ?? "").matchAll(/href=["']([^"']+\/capitulo\/[^"']+)["']/gi)) {
        const url = safeSiteUrl(match[1]);
        if (!url) continue;

        const numbers = url.pathname.match(/temporada-(\d+)-capitulo-(\d+)/i);
        if (
            numbers &&
            Number(numbers[1]) === season &&
            Number(numbers[2]) === episode
        ) {
            return url.toString();
        }
    }

    return null;
}

function extractPageYear(html) {
    const match = String(html ?? "").match(/<span\s+class=["'][^"']*year[^"']*fa-calendar[^"']*["'][^>]*>\s*(\d{4})\s*<\/span>/i);
    return match ? Number(match[1]) : null;
}

function episodeYearMatches(html, details) {
    const found = extractPageYear(html);
    if (!found) return true;

    const first = Number(String(details?.first_air_date ?? "").slice(0, 4));
    const last = Number(String(details?.last_air_date ?? "").slice(0, 4)) || new Date().getFullYear();

    if (!first) return true;
    return found >= first - 1 && found <= Math.max(first, last) + 1;
}

function movieYearMatches(html, details) {
    const found = extractPageYear(html);
    const wanted = Number(String(details?.release_date ?? "").slice(0, 4));

    // Algunas fichas no muestran año; en ese caso el slug y la coincidencia
    // de títulos de TMDB son la señal disponible. Si ambos años existen,
    // toleramos una diferencia de un año como hace el proveedor de referencia.
    if (!found || !wanted) return true;
    return Math.abs(found - wanted) <= 1;
}

function extractPlayerOptions(html) {
    const labels = new Map();

    for (const match of String(html ?? "").matchAll(
        /href=["']#options-(\d+)["'][\s\S]*?<span\s+class=["']server["'][^>]*>([\s\S]*?)<\/span>/gi
    )) {
        labels.set(match[1], normalizeText(match[2]));
    }

    const options = [];

    for (const [id, label] of labels.entries()) {
        const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pattern = new RegExp(
            `<div\\b[^>]*\\bid=["']options-${escapedId}["'][\\s\\S]*?<iframe\\b[^>]*?(?:data-src|src)=["']([^"']*trembed=[^"']*)`,
            "i"
        );
        const match = pattern.exec(String(html ?? ""));
        if (!match) continue;

        const optionUrl = safeSiteUrl(
            match[1].replace(/&amp;|&#0?38;/gi, "&")
        );
        if (!optionUrl || !optionUrl.searchParams.has("trembed")) continue;

        options.push({ url: optionUrl.toString(), label });
        if (options.length >= MAX_PLAYER_OPTIONS) break;
    }

    return options;
}

function normalizeLanguage(label) {
    const value = String(label ?? "").toLowerCase();
    if (/\b(latino|latam|lat)\b/.test(value)) return "Latino";
    if (/\b(castellano|espa[nñ]ol|esp)\b/.test(value)) return "Español";
    if (/\b(sub|subs|vose|subtitulado)\b/.test(value)) return "Subtitulado";
    return null;
}

function splitOptionLabel(label) {
    const normalized = normalizeText(label);
    const separator = normalized.lastIndexOf("-");
    const languagePart = separator >= 0 ? normalized.slice(separator + 1).trim() : normalized;
    const serverPart = separator >= 0 ? normalized.slice(0, separator).trim() : "";

    return {
        server: serverPart || "Fastream",
        language: normalizeLanguage(languagePart),
    };
}

function extractIframeUrl(html) {
    const iframe = String(html ?? "").match(/<iframe\b([^>]*)>/i);
    if (!iframe) return null;

    const attributes = iframe[1];
    const dataSrc = attributes.match(/\bdata-src=["']([^"']+)["']/i)?.[1];
    const src = attributes.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    const value = (dataSrc || src || "").replace(/&amp;|&#0?38;/gi, "&");

    return isFastreamEmbed(value) ? new URL(value).toString() : null;
}

function requestTimeoutFor(deadline) {
    return Math.max(1000, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()));
}

async function fetchSeriesEpisodePage({
    request,
    slugs,
    season,
    episode,
    signal,
    deadline,
    details,
}) {
    for (const slug of slugs) {
        checkAbort(signal);
        if (Date.now() >= deadline) break;

        const seriesUrl = `${SERIESMETRO_SITE}/serie/${encodeURIComponent(slug)}/`;
        const seriesPage = await requestPage(request, seriesUrl, {
            signal,
            timeoutMs: requestTimeoutFor(deadline),
            referer: `${SERIESMETRO_SITE}/`,
        });
        if (!seriesPage) continue;

        const postId = extractPostId(seriesPage.html);
        if (!postId) continue;

        const form = new URLSearchParams({
            action: "action_select_season",
            season: String(season),
            post: postId,
        }).toString();

        const ajaxResponse = await request(`${SERIESMETRO_SITE}/wp-admin/admin-ajax.php`, requestOptions({
            signal,
            referer: seriesPage.url,
            method: "POST",
            body: form,
            timeoutMs: requestTimeoutFor(deadline),
        }));

        const ajaxFinalUrl = safeSiteUrl(
            ajaxResponse.url || `${SERIESMETRO_SITE}/wp-admin/admin-ajax.php`,
            `${SERIESMETRO_SITE}/wp-admin/admin-ajax.php`
        );
        if (ajaxResponse.statusCode !== 200 || !ajaxFinalUrl) continue;

        const episodeUrl = findEpisodeHref(ajaxResponse.body, season, episode);
        if (!episodeUrl) continue;

        const episodePage = await requestPage(request, episodeUrl, {
            signal,
            timeoutMs: requestTimeoutFor(deadline),
            referer: seriesPage.url,
        });
        if (!episodePage) continue;
        if (!episodePage.html.includes("trembed=")) continue;
        if (!episodeYearMatches(episodePage.html, details)) continue;

        return {
            pageUrl: episodePage.url,
            html: episodePage.html,
        };
    }

    return null;
}

function normalizeTitleKey(value) {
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

async function extractFastreamSources({ request, contentPage, signal, deadline }) {
    const options = extractPlayerOptions(contentPage.html).slice(0, MAX_EMBED_LOOKUPS);
    const sources = [];
    const seen = new Set();

    for (const option of options) {
        checkAbort(signal);
        if (Date.now() >= deadline) break;

        const optionPage = await requestPage(request, option.url, {
            signal,
            timeoutMs: requestTimeoutFor(deadline),
            referer: contentPage.pageUrl,
        });
        if (!optionPage) continue;

        const embedUrl = extractIframeUrl(optionPage.html);
        if (!embedUrl || seen.has(embedUrl)) continue;
        seen.add(embedUrl);

        const { server, language } = splitOptionLabel(option.label);
        if (!language) continue;

        sources.push({
            url: embedUrl,
            provider: "SeriesMetro",
            server: server || "Fastream",
            quality: "Desconocida",
            language,
            format: "resolver",
            deliveryType: "resolver",
            resolverId: "fastream",
            requiresProxy: true,
            providerTtl: 600,
            headers: {
                Referer: contentPage.pageUrl,
                "User-Agent": USER_AGENT,
            },
        });
    }

    return sources;
}

export function isSeriesMetroSourceAllowed(source) {
    if (!source || typeof source !== "object") return false;

    let url;
    let referer;
    try {
        url = new URL(source.url);
        referer = new URL(
            source.headers?.Referer ?? source.headers?.referer ?? ""
        );
    } catch {
        return false;
    }

    const hostname = url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");

    return (
        url.protocol === "https:" &&
        FASTREAM_HOSTS.has(hostname) &&
        !url.username &&
        !url.password &&
        !url.port &&
        source.format === "resolver" &&
        source.deliveryType === "resolver" &&
        source.resolverId === "fastream" &&
        source.requiresProxy === true &&
        referer.protocol === "https:" &&
        referer.origin === SERIESMETRO_ORIGIN
    );
}

/**
 * Creates the native SeriesMetro catalog adapter. It searches the site's public
 * series pages using TMDB title variants, asks the season endpoint for the exact
 * chapter, and returns Fastream embed records for the existing DRMovies resolver.
 */
export function createSeriesMetroCatalogClient({
    request = defaultRequest,
    getMovieDetails: getMovieDetailsLookup = null,
    getAlternativeTitles: getMovieAlternativeTitlesLookup = null,
    getTvDetails: getTvDetailsLookup = null,
    getTvAlternativeTitles: getTvAlternativeTitlesLookup = null,
} = {}) {
    if (typeof request !== "function") {
        throw new TypeError("request debe ser una función");
    }

    async function loadMovieMetadata(id, signal) {
        let tmdb = null;
        let detailsLookup = getMovieDetailsLookup;
        let alternativesLookup = getMovieAlternativeTitlesLookup;
        if (typeof detailsLookup !== "function" || typeof alternativesLookup !== "function") {
            tmdb = await import("../tmdb.service.js");
            detailsLookup ??= tmdb.getMovieDetails;
            alternativesLookup ??= tmdb.getAlternativeTitles;
        }

        const [details, alternatives] = await Promise.all([
            detailsLookup(id, { signal }),
            alternativesLookup(id, { signal }).catch(error => {
                if (signal?.aborted) throw createError("SERIESMETRO_ABORTED");
                return [];
            }),
        ]);

        return { details, alternatives };
    }

    async function loadTvMetadata(id, signal) {
        let tmdb = null;
        let detailsLookup = getTvDetailsLookup;
        let alternativesLookup = getTvAlternativeTitlesLookup;
        if (typeof detailsLookup !== "function" || typeof alternativesLookup !== "function") {
            tmdb = await import("../tmdb.service.js");
            detailsLookup ??= tmdb.getTvDetails;
            alternativesLookup ??= tmdb.getTvAlternativeTitles;
        }

        const [details, alternatives] = await Promise.all([
            detailsLookup(id, { signal }),
            alternativesLookup(id, { signal }).catch(error => {
                if (signal?.aborted) throw createError("SERIESMETRO_ABORTED");
                return [];
            }),
        ]);

        return { details, alternatives };
    }

    return {
        async searchMovie({ tmdbId, signal } = {}) {
            checkAbort(signal);
            const id = String(tmdbId ?? "").trim();
            if (!/^\d+$/.test(id)) throw createError("INVALID_TMDB_ID");

            const { details, alternatives } = await loadMovieMetadata(id, signal);
            checkAbort(signal);
            if (!details || !details.id) return [];

            const slugs = buildTitleSlugs(details, alternatives, { contentType: "movie" });
            if (!slugs.length) return [];

            const deadline = Date.now() + MAX_LOOKUP_TIME_MS;
            const moviePage = await fetchMoviePage({
                request,
                slugs,
                signal,
                deadline,
                details,
                alternatives,
            });
            if (!moviePage) return [];

            checkAbort(signal);
            return extractFastreamSources({
                request,
                contentPage: moviePage,
                signal,
                deadline,
            });
        },

        async searchEpisode({ tmdbId, season, episode, signal } = {}) {
            checkAbort(signal);
            const id = String(tmdbId ?? "").trim();
            const seasonNumber = Number(season);
            const episodeNumber = Number(episode);

            if (!/^\d+$/.test(id)) throw createError("INVALID_TMDB_ID");
            if (!Number.isSafeInteger(seasonNumber) || seasonNumber < 0) {
                throw createError("INVALID_SEASON");
            }
            if (!Number.isSafeInteger(episodeNumber) || episodeNumber < 1) {
                throw createError("INVALID_EPISODE");
            }

            const { details, alternatives } = await loadTvMetadata(id, signal);
            checkAbort(signal);
            if (!details || !details.id) return [];

            const slugs = buildTitleSlugs(details, alternatives, { contentType: "tv" });
            if (!slugs.length) return [];

            const deadline = Date.now() + MAX_LOOKUP_TIME_MS;
            const episodePage = await fetchSeriesEpisodePage({
                request,
                slugs,
                season: seasonNumber,
                episode: episodeNumber,
                signal,
                deadline,
                details,
            });
            if (!episodePage) return [];

            checkAbort(signal);
            return extractFastreamSources({
                request,
                contentPage: episodePage,
                signal,
                deadline,
            });
        },
    };
}

export const seriesMetroCatalogClientInternals = {
    slugify,
    titleValues,
    buildTitleSlugs,
    extractPostId,
    extractPageYear,
    findEpisodeHref,
    episodeYearMatches,
    movieYearMatches,
    fetchMoviePage,
    extractMovieSearchLinks,
    extractMoviePageTitles,
    movieTitleMatches,
    buildMovieSearchQueries,
    buildMovieSlugProbes,
    searchMoviePages,
    extractPlayerOptions,
    normalizeLanguage,
    splitOptionLabel,
    extractIframeUrl,
    isFastreamEmbed,
};
