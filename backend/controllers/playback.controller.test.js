import test from "node:test";
import assert from "node:assert/strict";

import {
    getOrCreateEpisodeSource,
} from "../services/sources/episode-source-store.service.js";
import {
    getPlaybackSession,
    deletePlaybackSession,
} from "../services/sources/playback-session.service.js";
import {
    createSession,
} from "./playback.controller.js";

const APPROVAL_ENV = "DRMOVIES_APPROVED_EPISODE_PLAYBACK_PLUGINS";

function createResponse() {
    return {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
}

function createStoredEpisodeSource() {
    return getOrCreateEpisodeSource({
        tmdbId: "1399",
        season: 1,
        episode: 4,
        pluginId: "controller-approved-test",
        pluginName: "Proveedor de prueba autorizado",
        provider: "Proveedor de prueba autorizado",
        server: "Test HLS",
        url: "https://media.example.test/1399-s1e4.m3u8",
        format: "hls",
        deliveryType: "hls",
        language: "Latino",
        quality: "720p",
        requiresProxy: true,
        status: "proxy_required",
    });
}

test("POST de sesiones crea una sesión de episodio con metadatos", async () => {
    const previous = process.env[APPROVAL_ENV];
    process.env[APPROVAL_ENV] = "controller-approved-test";

    let sessionId;
    try {
        const source = createStoredEpisodeSource();
        const req = {
            body: {
                contentType: "episode",
                tmdbId: "1399",
                season: 1,
                episode: 4,
                sourceId: source.id,
            },
        };
        const res = createResponse();

        await createSession(req, res);

        assert.equal(res.statusCode, 201);
        assert.equal(res.body.session.contentType, "episode");
        assert.equal(res.body.session.tmdbId, "1399");
        assert.equal(res.body.session.season, 1);
        assert.equal(res.body.session.episode, 4);
        assert.equal(res.body.session.sourceId, source.id);
        assert.equal(res.body.source.contentType, "episode");
        assert.equal(res.body.source.provider, "Proveedor de prueba autorizado");
        assert.equal(res.body.source.format, "hls");

        sessionId = res.body.session.id;
        assert.equal(getPlaybackSession(sessionId)?.contentType, "episode");
    } finally {
        if (sessionId) deletePlaybackSession(sessionId);
        if (previous === undefined) delete process.env[APPROVAL_ENV];
        else process.env[APPROVAL_ENV] = previous;
    }
});

test("POST de sesiones rechaza la reproducción de un proveedor no aprobado", async () => {
    const previous = process.env[APPROVAL_ENV];
    delete process.env[APPROVAL_ENV];

    try {
        const source = createStoredEpisodeSource();
        const req = {
            body: {
                contentType: "episode",
                tmdbId: "1399",
                season: 1,
                episode: 4,
                sourceId: source.id,
            },
        };
        const res = createResponse();

        await createSession(req, res);

        assert.equal(res.statusCode, 403);
        assert.equal(res.body.code, "EPISODE_PLAYBACK_NOT_APPROVED");
    } finally {
        if (previous === undefined) delete process.env[APPROVAL_ENV];
        else process.env[APPROVAL_ENV] = previous;
    }
});

test("POST de sesiones mantiene el valor predeterminado de películas", async () => {
    const req = { body: { tmdbId: "not-a-number" } };
    const res = createResponse();

    await createSession(req, res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, "Debés proporcionar un TMDB ID válido");
});
