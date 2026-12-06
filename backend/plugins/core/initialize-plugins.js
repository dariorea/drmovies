//
//import { registerPlugin } from "./plugin-registry.js";
//
//import {
//    demoAlphaPlugin,
//} from "../providers/demo-alpha.plugin.js";
//
//import {
//    demoBetaPlugin,
//} from "../providers/demo-beta.plugin.js";
//
//import {
//    eclipsiaPlugin,
//} from "../providers/eclipsia.plugin.js";
//
//import {
//    embed69Plugin,
//} from "../providers/embed69.plugin.js";
//
//import {
//    plaviohdPlugin,
//} from "../providers/plaviohd.plugin.js";
//
//import { deepflixPlugin } from "../providers/deepflix.plugin.js";
//import { testVideoPlugin } from "../providers/test-video.plugin.js";
//import { quinoxPlugin } from "../providers/quinox.plugin.js";
//
//// Se incorporará cuando creemos el adaptador.
//
//let initialized = false;
//
//export function initializeMoviePlugins() {
//    if (initialized) return;
//
//    registerPlugin(deepflixPlugin);
//    registerPlugin(testVideoPlugin);
//    registerPlugin(demoAlphaPlugin);
//    registerPlugin(demoBetaPlugin);
//    registerPlugin(eclipsiaPlugin);
//    registerPlugin(quinoxPlugin);
//    registerPlugin(embed69Plugin);
//    registerPlugin(plaviohdPlugin);
//    // registerPlugin(deepflixPlugin);
//
//    initialized = true;
//
//    console.log("Plugins de películas inicializados");
//}



import { registerPlugin } from "./plugin-registry.js";

import { demoAlphaPlugin } from "../providers/demo-alpha.plugin.js";
import { demoBetaPlugin } from "../providers/demo-beta.plugin.js";
import { eclipsiaPlugin } from "../providers/eclipsia.plugin.js";
import { embed69Plugin } from "../providers/embed69.plugin.js";
//import { plaviohdPlugin } from "../providers/plaviohd.plugin.js";
//import { testVideoPlugin } from "../providers/test-video.plugin.js";
import { laMoviePlugin } from "../providers/lamovie.plugin.js";
import { cuevanaProPlugin } from "../providers/cuevanapro.plugin.js";
import { deepflixPlugin } from "../providers/deepflix.plugin.js";


let initialized = false;

export function initializeMoviePlugins() {
    if (initialized) return;

//    registerPlugin(testVideoPlugin);
//    registerPlugin(demoAlphaPlugin);
//    registerPlugin(demoBetaPlugin);
    registerPlugin(eclipsiaPlugin);
    registerPlugin(embed69Plugin);
//    registerPlugin(plaviohdPlugin);
    registerPlugin(laMoviePlugin);
    registerPlugin(cuevanaProPlugin);
    registerPlugin(deepflixPlugin)

    initialized = true;

    console.log("Plugins de películas inicializados");
}

