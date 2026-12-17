const plugins = new Map();

export function registerPlugin(plugin) {
    if (!plugin?.id || !plugin?.name) {
        throw new Error("El plugin debe tener id y name");
    }

    const supportsMovies = typeof plugin.searchMovie === "function";
    const supportsEpisodes = typeof plugin.searchEpisode === "function";

    if (!supportsMovies && !supportsEpisodes) {
        throw new Error(
            `El plugin ${plugin.id} debe implementar searchMovie() o searchEpisode()`
        );
    }

    if (plugins.has(plugin.id)) {
        throw new Error(
            `El plugin ${plugin.id} ya está registrado`
        );
    }

    plugins.set(plugin.id, {
        ...plugin,
        enabled: plugin.enabled !== false,
    });
}

export function getEnabledPlugins() {
    return [...plugins.values()].filter(
        plugin => plugin.enabled
    );
}

export function getPlugin(id) {
    return plugins.get(id) ?? null;
}
