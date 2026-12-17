import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
    createEpisodeDiscoveryCache,
    getEpisodeDiscoveryKey,
} from "./episode-discovery-cache.service.js";

describe("episode-discovery-cache.service", () => {
    it("genera una clave independiente por TMDB, temporada y episodio", () => {
        assert.equal(
            getEpisodeDiscoveryKey({ tmdbId: "1399", season: 1, episode: 2 }),
            "1399:1:2"
        );
        assert.notEqual(
            getEpisodeDiscoveryKey({ tmdbId: "1399", season: 1, episode: 2 }),
            getEpisodeDiscoveryKey({ tmdbId: "1399", season: 1, episode: 3 })
        );
        assert.notEqual(
            getEpisodeDiscoveryKey({ tmdbId: "1399", season: 1, episode: 2 }),
            getEpisodeDiscoveryKey({ tmdbId: "1399", season: 2, episode: 2 })
        );
    });

    it("guarda y recupera datos de caché por episodio", () => {
        const cache = createEpisodeDiscoveryCache();
        const identity = { tmdbId: "1399", season: 1, episode: 2 };

        cache.set(identity, { sources: [{ id: "source-1" }], plugins: [] });
        const result = cache.get(identity);

        assert.equal(result.tmdbId, "1399");
        assert.equal(result.season, 1);
        assert.equal(result.episode, 2);
        assert.equal(result.contentType, "episode");
        assert.equal(result.sources[0].id, "source-1");
    });

    it("no cruza datos entre episodios", () => {
        const cache = createEpisodeDiscoveryCache();
        const first = { tmdbId: "1399", season: 1, episode: 1 };
        const second = { tmdbId: "1399", season: 1, episode: 2 };

        cache.set(first, { marker: "first" });
        cache.set(second, { marker: "second" });

        assert.equal(cache.get(first).marker, "first");
        assert.equal(cache.get(second).marker, "second");
        assert.equal(cache.size, 2);
    });

    it("elimina una entrada específica", () => {
        const cache = createEpisodeDiscoveryCache();
        const identity = { tmdbId: "1399", season: 1, episode: 1 };

        cache.set(identity, { sources: [] });
        assert.equal(cache.delete(identity), true);
        assert.equal(cache.get(identity), null);
    });

    it("expira las entradas al vencer el TTL", () => {
        let currentTime = 5000;
        const cache = createEpisodeDiscoveryCache({
            ttlMs: 100,
            now: () => currentTime,
        });
        const identity = { tmdbId: "1399", season: 1, episode: 1 };

        cache.set(identity, { sources: [] });
        assert.ok(cache.get(identity));

        currentTime += 101;
        assert.equal(cache.get(identity), null);
        assert.equal(cache.size, 0);
    });

    it("rechaza datos de caché que no sean objetos", () => {
        const cache = createEpisodeDiscoveryCache();
        assert.throws(
            () => cache.set({ tmdbId: "1399", season: 1, episode: 1 }, []),
            /deben ser un objeto/
        );
    });
});
