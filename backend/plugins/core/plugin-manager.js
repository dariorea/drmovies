import {
    getEnabledPlugins,
} from "./plugin-registry.js";

const DEFAULT_TIMEOUT = 10000;
const MAX_PLUGIN_TIMEOUT = 30000;

// Plugins utilizados exclusivamente para pruebas.
const TEST_PLUGIN_IDS = new Set([
    "demo-alpha",
    "demo-beta",
    "test-video",
    "test-episode-demo",
]);

function getPluginTimeout(plugin) {
    const timeout = Number(plugin.timeoutMs);

    return Number.isFinite(timeout)
        ? Math.min(Math.max(timeout, 1000), MAX_PLUGIN_TIMEOUT)
        : DEFAULT_TIMEOUT;
}

function getDiscoveryPlugins(methodName, includeTestPlugins) {
    return getEnabledPlugins().filter(plugin => {
        if (typeof plugin[methodName] !== "function") {
            return false;
        }

        return includeTestPlugins || !TEST_PLUGIN_IDS.has(plugin.id);
    });
}

function normalizePluginSources(sources) {
    return Array.isArray(sources)
        ? sources.filter(source =>
            source &&
            typeof source === "object" &&
            typeof source.url === "string" &&
            source.url.trim().length > 0
        )
        : [];
}

async function executePlugin(plugin, methodName, params) {
    const controller = new AbortController();
    const timeoutMs = getPluginTimeout(plugin);
    let timeoutId;

    try {
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(() => {
                controller.abort();

                const error = new Error("Tiempo de espera agotado");
                error.code = "PLUGIN_TIMEOUT";
                reject(error);
            }, timeoutMs);
        });

        const searchPromise = Promise.resolve().then(() =>
            plugin[methodName]({
                ...params,
                signal: controller.signal,
            })
        );

        const sources = await Promise.race([
            searchPromise,
            timeoutPromise,
        ]);

        return {
            pluginId: plugin.id,
            pluginName: plugin.name,
            status: "success",
            sources: normalizePluginSources(sources),
        };
    } catch (error) {
        console.error(`[PLUGIN ERROR] ${plugin.id}:`, {
            code: error?.code ?? null,
            message: error?.message ?? String(error),
        });

        return {
            pluginId: plugin.id,
            pluginName: plugin.name,
            status: error?.code === "PLUGIN_TIMEOUT"
                ? "timeout"
                : "error",
            sources: [],
        };
    } finally {
        clearTimeout(timeoutId);
    }
}

async function discoverSources(methodName, params, {
    includeTestPlugins = false,
} = {}) {
    const plugins = getDiscoveryPlugins(methodName, includeTestPlugins);

    return Promise.all(
        plugins.map(plugin => executePlugin(plugin, methodName, params))
    );
}

export async function discoverMovieSources(tmdbId) {
    const includeTestPlugins =
        process.env.ENABLE_TEST_MOVIE_PLUGINS === "true";

    return discoverSources(
        "searchMovie",
        { tmdbId: String(tmdbId) },
        { includeTestPlugins }
    );
}

function normalizeEpisodeParams({ tmdbId, season, episode } = {}) {
    const normalizedTmdbId = String(tmdbId ?? "").trim();

    if (!/^\d+$/.test(normalizedTmdbId)) {
        const error = new Error("El ID de TMDB no es válido");
        error.code = "INVALID_TMDB_ID";
        throw error;
    }

    const seasonValue = typeof season === "string" ? season.trim() : season;
    const episodeValue = typeof episode === "string" ? episode.trim() : episode;

    const normalizedSeason = Number(seasonValue);
    const normalizedEpisode = Number(episodeValue);

    if (
        seasonValue === "" ||
        !Number.isSafeInteger(normalizedSeason) ||
        normalizedSeason < 0
    ) {
        const error = new Error("La temporada no es válida");
        error.code = "INVALID_SEASON";
        throw error;
    }

    if (
        episodeValue === "" ||
        !Number.isSafeInteger(normalizedEpisode) ||
        normalizedEpisode < 1
    ) {
        const error = new Error("El episodio no es válido");
        error.code = "INVALID_EPISODE";
        throw error;
    }

    return {
        tmdbId: normalizedTmdbId,
        season: normalizedSeason,
        episode: normalizedEpisode,
    };
}

export async function discoverEpisodeSources(episodeParams) {
    const params = normalizeEpisodeParams(episodeParams);
    const includeTestPlugins =
        process.env.ENABLE_TEST_EPISODE_PLUGINS === "true";

    return discoverSources(
        "searchEpisode",
        params,
        { includeTestPlugins }
    );
}
