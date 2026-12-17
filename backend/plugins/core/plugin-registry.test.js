import test from "node:test";
import assert from "node:assert/strict";

import {
    registerPlugin,
    getEnabledPlugins,
    getPlugin,
} from "./plugin-registry.js";

test("el registro acepta un plugin exclusivo de películas", () => {
    const plugin = {
        id: "registry-test-movies-only",
        name: "Movies only test",
        searchMovie: async () => [],
    };

    registerPlugin(plugin);

    assert.equal(getPlugin(plugin.id)?.enabled, true);
    assert.equal(typeof getPlugin(plugin.id)?.searchMovie, "function");
    assert.equal(typeof getPlugin(plugin.id)?.searchEpisode, "undefined");
});

test("el registro acepta un plugin exclusivo de episodios", () => {
    const plugin = {
        id: "registry-test-episodes-only",
        name: "Episodes only test",
        searchEpisode: async () => [],
    };

    registerPlugin(plugin);

    assert.equal(typeof getPlugin(plugin.id)?.searchMovie, "undefined");
    assert.equal(typeof getPlugin(plugin.id)?.searchEpisode, "function");
});

test("el registro acepta un plugin que admite películas y episodios", () => {
    const plugin = {
        id: "registry-test-both",
        name: "Both capabilities test",
        searchMovie: async () => [],
        searchEpisode: async () => [],
    };

    registerPlugin(plugin);

    assert.equal(typeof getPlugin(plugin.id)?.searchMovie, "function");
    assert.equal(typeof getPlugin(plugin.id)?.searchEpisode, "function");
});

test("el registro rechaza plugins sin ningún método de búsqueda", () => {
    assert.throws(
        () => registerPlugin({
            id: "registry-test-invalid",
            name: "Invalid test",
        }),
        /searchMovie\(\) o searchEpisode\(\)/
    );
});

test("el registro sigue rechazando IDs duplicados", () => {
    const plugin = {
        id: "registry-test-duplicate",
        name: "Duplicate test",
        searchMovie: async () => [],
    };

    registerPlugin(plugin);

    assert.throws(
        () => registerPlugin(plugin),
        /ya está registrado/
    );
});

test("los plugins deshabilitados no aparecen en getEnabledPlugins", () => {
    const plugin = {
        id: "registry-test-disabled",
        name: "Disabled test",
        enabled: false,
        searchEpisode: async () => [],
    };

    registerPlugin(plugin);

    assert.equal(
        getEnabledPlugins().some(item => item.id === plugin.id),
        false
    );
});
