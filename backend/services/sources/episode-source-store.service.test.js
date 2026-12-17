import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
    createEpisodeSourceStore,
    normalizeEpisodeIdentity,
} from "./episode-source-store.service.js";

function createSource(overrides = {}) {
    return {
        tmdbId: "1399",
        season: 1,
        episode: 2,
        pluginId: "fixture-provider",
        url: "https://media.example/episode-1-2.m3u8",
        server: "Example CDN",
        quality: "1080p",
        language: "Latino",
        format: "hls",
        deliveryType: "hls",
        resolverId: "fixture-resolver",
        headers: { Referer: "https://example.test/" },
        requiresProxy: true,
        status: "proxy_required",
        ...overrides,
    };
}

describe("episode-source-store.service", () => {
    it("normaliza TMDB, temporada y episodio", () => {
        assert.deepEqual(
            normalizeEpisodeIdentity({ tmdbId: "01399", season: "0", episode: "3" }),
            { tmdbId: "01399", season: 0, episode: 3 }
        );
    });

    it("rechaza identidades de episodio inválidas", () => {
        assert.throws(
            () => normalizeEpisodeIdentity({ tmdbId: "abc", season: 1, episode: 1 }),
            error => error.code === "INVALID_TMDB_ID"
        );
        assert.throws(
            () => normalizeEpisodeIdentity({ tmdbId: "1399", season: -1, episode: 1 }),
            error => error.code === "INVALID_SEASON"
        );
        assert.throws(
            () => normalizeEpisodeIdentity({ tmdbId: "1399", season: 1, episode: 0 }),
            error => error.code === "INVALID_EPISODE"
        );
    });

    it("almacena y recupera una fuente con identidad de episodio", () => {
        const store = createEpisodeSourceStore();
        const saved = store.getOrCreateEpisodeSource(createSource());
        const loaded = store.getStoredEpisodeSource(saved.id);

        assert.equal(saved.reused, false);
        assert.equal(loaded.contentType, "episode");
        assert.equal(loaded.tmdbId, "1399");
        assert.equal(loaded.season, 1);
        assert.equal(loaded.episode, 2);
    });

    it("no mezcla episodios distintos de la misma serie", () => {
        const store = createEpisodeSourceStore();
        const first = store.getOrCreateEpisodeSource(createSource());
        const second = store.getOrCreateEpisodeSource(
            createSource({ episode: 3 })
        );
        const third = store.getOrCreateEpisodeSource(
            createSource({ season: 2, episode: 1 })
        );

        assert.notEqual(first.id, second.id);
        assert.notEqual(first.id, third.id);
        assert.equal(store.size, 3);
    });

    it("reutiliza una fuente idéntica del mismo episodio", () => {
        const store = createEpisodeSourceStore();
        const first = store.getOrCreateEpisodeSource(createSource());
        const second = store.getOrCreateEpisodeSource(createSource());

        assert.equal(first.id, second.id);
        assert.equal(second.reused, true);
    });

    it("mantiene separadas fuentes de plugins distintos", () => {
        const store = createEpisodeSourceStore();
        const first = store.getOrCreateEpisodeSource(createSource());
        const second = store.getOrCreateEpisodeSource(
            createSource({ pluginId: "another-provider" })
        );

        assert.notEqual(first.id, second.id);
    });

    it("respeta el TTL informado por el proveedor", () => {
        let currentTime = 1_000_000;
        const store = createEpisodeSourceStore({
            ttlMs: 60_000,
            now: () => currentTime,
            makeId: () => "episode-source-ttl",
        });

        const saved = store.getOrCreateEpisodeSource(
            createSource({ providerTtl: 10 })
        );

        assert.equal(saved.source.expiresAt, currentTime + 10_000);

        const extended = store.extendStoredEpisodeSourceTTL(
            saved.id,
            120_000
        );
        assert.equal(extended.expiresAt, currentTime + 10_000);

        currentTime += 10_001;
        assert.equal(store.getStoredEpisodeSource(saved.id), null);
        assert.equal(store.size, 0);
    });

    it("no permite que una actualización cambie la identidad del episodio", () => {
        const store = createEpisodeSourceStore();
        const saved = store.getOrCreateEpisodeSource(createSource());
        const updated = store.updateStoredEpisodeSource(saved.id, {
            season: 9,
            episode: 9,
            status: "verified",
        });

        assert.equal(updated.season, 1);
        assert.equal(updated.episode, 2);
        assert.equal(updated.status, "verified");
    });
});
