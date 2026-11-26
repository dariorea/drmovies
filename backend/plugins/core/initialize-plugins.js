
import { registerPlugin } from "./plugin-registry.js";

import {
    demoAlphaPlugin,
} from "../providers/demo-alpha.plugin.js";

import {
    demoBetaPlugin,
} from "../providers/demo-beta.plugin.js";

import {
    eclipsiaPlugin,
} from "../providers/eclipsia.plugin.js";

import { deepflixPlugin } from "../providers/deepflix.plugin.js";
import { testVideoPlugin } from "../providers/test-video.plugin.js";
import { quinoxPlugin } from "../providers/quinox.plugin.js";

// Se incorporará cuando creemos el adaptador.
// import { deepflixPlugin } from "../providers/deepflix.plugin.js";

let initialized = false;

export function initializeMoviePlugins() {
    if (initialized) return;

    registerPlugin(deepflixPlugin);
    registerPlugin(testVideoPlugin);
    registerPlugin(demoAlphaPlugin);
    registerPlugin(demoBetaPlugin);
    registerPlugin(eclipsiaPlugin);
    registerPlugin(quinoxPlugin);

    // registerPlugin(deepflixPlugin);

    initialized = true;

    console.log("Plugins de películas inicializados");
}
