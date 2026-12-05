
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
]);

export async function discoverMovieSources(tmdbId) {
    const includeTestPlugins =
        process.env.ENABLE_TEST_MOVIE_PLUGINS === "true";

    const plugins = getEnabledPlugins().filter(plugin => {
        return includeTestPlugins || !TEST_PLUGIN_IDS.has(plugin.id);
    });

    const results = await Promise.all(
        plugins.map(async plugin => {
            const controller = new AbortController();

            const timeout = Number(plugin.timeoutMs);

            const timeoutMs = Number.isFinite(timeout)
                ? Math.min(Math.max(timeout, 1000), MAX_PLUGIN_TIMEOUT)
                : DEFAULT_TIMEOUT;

            let timeoutId;

            try {
                const timeoutPromise = new Promise((_, reject) => {
                    timeoutId = setTimeout(() => {
                        controller.abort();

                        const error = new Error(
                            "Tiempo de espera agotado"
                        );

                        error.code = "PLUGIN_TIMEOUT";

                        reject(error);
                    }, timeoutMs);
                });

                const searchPromise = Promise.resolve().then(() =>
                    plugin.searchMovie({
                        tmdbId: String(tmdbId),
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
                    sources: Array.isArray(sources)
                        ? sources.filter(source =>
                            source &&
                            typeof source === "object" &&
                            typeof source.url === "string"
                        )
                        : [],
                };

            } catch (error) {
                console.error(`[PLUGIN ERROR] ${plugin.id}:`, {
                    code: error?.code ?? null,
                    message: error?.message ?? String(error),
                });
            
                return {
                    pluginId: plugin.id,
                    pluginName: plugin.name,
                    status:
                        error.code === "PLUGIN_TIMEOUT"
                            ? "timeout"
                            : "error",
                    sources: [],
                };

            } finally {
                clearTimeout(timeoutId);
            }
        })
    );

    return results;
}


