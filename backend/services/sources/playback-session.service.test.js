import test from "node:test";
import assert from "node:assert/strict";

import {
    getOrCreateEpisodeSource,
} from "./episode-source-store.service.js";
import {
    saveSource,
} from "./source-store.service.js";
import {
    createEpisodePlaybackSession,
    createPlaybackSession,
    deletePlaybackSession,
    getPlaybackSession,
    resolvePlaybackSession,
} from "./playback-session.service.js";

const APPROVAL_ENV = "DRMOVIES_APPROVED_EPISODE_PLAYBACK_PLUGINS";

function withApprovedEpisodePlugin(pluginId, callback) {
    const previous = process.env[APPROVAL_ENV];
    process.env[APPROVAL_ENV] = pluginId;

    try {
        return callback();
    } finally {
        if (previous === undefined) delete process.env[APPROVAL_ENV];
        else process.env[APPROVAL_ENV] = previous;
    }
}

function saveEpisodeSource(overrides = {}) {
    return getOrCreateEpisodeSource({
        tmdbId: "1399",
        season: 1,
        episode: 2,
        pluginId: "test-approved-episode",
        pluginName: "Proveedor de prueba autorizado",
        provider: "Proveedor de prueba autorizado",
        server: "Test HLS",
        url: "https://media.example.test/episode-1399-1-2.m3u8",
        format: "hls",
        deliveryType: "hls",
        language: "Latino",
        quality: "720p",
        requiresProxy: true,
        status: "proxy_required",
        ...overrides,
    });
}

test("crea una sesión de episodio con identidad independiente", () => {
    withApprovedEpisodePlugin("test-approved-episode", () => {
        const stored = saveEpisodeSource();
        const session = createEpisodePlaybackSession({
            sourceId: stored.id,
            tmdbId: "1399",
            season: 1,
            episode: 2,
        });

        assert.equal(session.contentType, "episode");
        assert.equal(session.tmdbId, "1399");
        assert.equal(session.season, 1);
        assert.equal(session.episode, 2);
        assert.equal(session.sourceId, stored.id);
        assert.equal(session.pluginId, "test-approved-episode");
        assert.equal(session.playbackMode, "internal_proxy");

        deletePlaybackSession(session.id);
    });
});

test("rechaza fuentes de episodios cuyo proveedor no está aprobado", () => {
    const stored = saveEpisodeSource();
    const previous = process.env[APPROVAL_ENV];
    delete process.env[APPROVAL_ENV];

    try {
        assert.throws(
            () => createEpisodePlaybackSession({
                sourceId: stored.id,
                tmdbId: "1399",
                season: 1,
                episode: 2,
            }),
            error => error.message === "EPISODE_PLAYBACK_NOT_APPROVED"
        );
    } finally {
        if (previous === undefined) delete process.env[APPROVAL_ENV];
        else process.env[APPROVAL_ENV] = previous;
    }
});

test("rechaza una fuente asociada a otro capítulo", () => {
    withApprovedEpisodePlugin("test-approved-episode", () => {
        const stored = saveEpisodeSource();

        assert.throws(
            () => createEpisodePlaybackSession({
                sourceId: stored.id,
                tmdbId: "1399",
                season: 1,
                episode: 3,
            }),
            error => error.message === "SOURCE_EPISODE_MISMATCH"
        );
    });
});

test("resuelve una sesión de episodio usando el almacén de episodios", () => {
    withApprovedEpisodePlugin("test-approved-episode", () => {
        const stored = saveEpisodeSource();
        const session = createEpisodePlaybackSession({
            sourceId: stored.id,
            tmdbId: "1399",
            season: 1,
            episode: 2,
        });

        const resolved = resolvePlaybackSession(session.id);
        assert.equal(resolved.session.contentType, "episode");
        assert.equal(resolved.source.tmdbId, "1399");
        assert.equal(resolved.source.season, 1);
        assert.equal(resolved.source.episode, 2);
        assert.equal(resolved.source.pluginId, "test-approved-episode");

        deletePlaybackSession(session.id);
    });
});

test("vuelve a comprobar la aprobación del proveedor al resolver la sesión", () => {
    const stored = saveEpisodeSource();
    const previous = process.env[APPROVAL_ENV];
    process.env[APPROVAL_ENV] = "test-approved-episode";

    let session;
    try {
        session = createEpisodePlaybackSession({
            sourceId: stored.id,
            tmdbId: "1399",
            season: 1,
            episode: 2,
        });

        process.env[APPROVAL_ENV] = "another-provider";

        assert.throws(
            () => resolvePlaybackSession(session.id),
            error => error.message === "EPISODE_PLAYBACK_NOT_APPROVED"
        );
    } finally {
        if (session) deletePlaybackSession(session.id);
        if (previous === undefined) delete process.env[APPROVAL_ENV];
        else process.env[APPROVAL_ENV] = previous;
    }
});

test("mantiene compatible el ciclo de sesiones de películas", () => {
    const sourceId = saveSource({
        tmdbId: "550",
        pluginId: "movie-test",
        provider: "Movie test",
        url: "https://media.example.test/movie.mp4",
        format: "mp4",
        deliveryType: "file",
        requiresProxy: true,
        status: "proxy_required",
    });

    const session = createPlaybackSession(sourceId);
    const resolved = resolvePlaybackSession(session.id);

    assert.equal(session.contentType, "movie");
    assert.equal(resolved.source.tmdbId, "550");
    assert.equal(getPlaybackSession(session.id).contentType, "movie");

    deletePlaybackSession(session.id);
});
