import { registerPlugin } from "./plugin-registry.js";
import { cuevanaProPlugin } from "../providers/cuevanapro.plugin.js";
import { embed69Plugin } from "../providers/embed69.plugin.js";
import { createSeriesMetroPlugin } from "../providers/seriesmetro.plugin.js";

import {
    createSeriesMetroCatalogClient,
    isSeriesMetroSourceAllowed,
} from "../../services/seriesmetro/seriesmetro-catalog-client.service.js";

let initialized = false;

export function initializeMoviePlugins() {
    if (initialized) return;

    registerPlugin(cuevanaProPlugin);
    registerPlugin(embed69Plugin);

    const seriesMetroCatalogClient = createSeriesMetroCatalogClient();
    const seriesMetroPlugin = createSeriesMetroPlugin({
        catalogClient: seriesMetroCatalogClient,
        isSourceAllowed: isSeriesMetroSourceAllowed,
        enabled: ["true", "1", "yes"].includes(
            String(process.env.ENABLE_SERIESMETRO_PLUGIN ?? "")
                .trim()
                .toLowerCase()
        ),
    });

    registerPlugin(seriesMetroPlugin);

    initialized = true;

    console.log("Plugins de películas y series inicializados", {
        seriesmetroEnabled: seriesMetroPlugin.enabled,
    });
}
