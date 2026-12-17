import test from "node:test";
import assert from "node:assert/strict";

import { registerPlugin } from "../../plugins/core/plugin-registry.js";
import { createSeriesSourceDiscoveryService } from "./series-source-discovery.service.js";
import { createEpisodeSourcesController } from "../../controllers/episode-sources.controller.js";
import { createSession, resolveSession } from "../../controllers/playback.controller.js";
import {
    deletePlaybackSession,
    resolvePlaybackSession,
} from "./playback-session.service.js";

function createResponse() {
    return {
        statusCode: 200,
        body: undefined,
        ended: false,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
        end() {
            this.ended = true;
            return this;
        },
    };
}

test("flujo completo de episodio: plugin → fuentes → sesión → resolución", async () => {
    const pluginId = "integration-episode-fixture";
    const originalApproval = process.env.DRMOVIES_APPROVED_EPISODE_PLAYBACK_PLUGINS;
    const tmdbId = "987654321";
    const season = 1;
    const episode = 2;

    let sessionId = null;

    registerPlugin({
        id: pluginId,
        name: "Proveedor de prueba de episodios",
        enabled: true,
        timeoutMs: 3000,
        async searchEpisode(params) {
            assert.equal(params.tmdbId, tmdbId);
            assert.equal(params.season, season);
            assert.equal(params.episode, episode);
            assert.ok(params.signal instanceof AbortSignal);

            return [{
                url: "https://media.example.invalid/fixture/episode-1-2.m3u8",
                provider: "Proveedor de prueba",
                server: "Fixture HLS",
                quality: "720p",
                language: "Latino",
                format: "hls",
                deliveryType: "hls",
                requiresProxy: true,
                providerTtl: 600,
            }];
        },
    });

    const discovery = createSeriesSourceDiscoveryService({
        normalizeSource: async source => ({
            ...source,
            provider: source.provider || "Proveedor de prueba",
            status: "proxy_required",
            requiresProxy: true,
            format: "hls",
            deliveryType: "hls",
        }),
    });

    const getSources = createEpisodeSourcesController({
        getEpisodeSources: discovery.getEpisodeSources,
    });

    try {
        const getResponse = createResponse();
        await getSources({
            params: {
                id: tmdbId,
                season: String(season),
                episode: String(episode),
            },
            query: {},
        }, getResponse);

        assert.equal(getResponse.statusCode, 200);
        assert.equal(getResponse.body.contentType, "episode");
        assert.equal(getResponse.body.tmdbId, tmdbId);
        assert.equal(getResponse.body.season, season);
        assert.equal(getResponse.body.episode, episode);
        assert.equal(getResponse.body.sources.length, 1);
        assert.equal(getResponse.body.sources[0].pluginId, pluginId);
        assert.equal(getResponse.body.sources[0].status, "proxy_required");

        // Verifica que el control de autorización del backend funciona por defecto.
        delete process.env.DRMOVIES_APPROVED_EPISODE_PLAYBACK_PLUGINS;
        const deniedResponse = createResponse();
        await createSession({
            body: {
                contentType: "episode",
                tmdbId,
                season,
                episode,
                sourceId: getResponse.body.sources[0].id,
            },
        }, deniedResponse);

        assert.equal(deniedResponse.statusCode, 403);
        assert.equal(deniedResponse.body.code, "EPISODE_PLAYBACK_NOT_APPROVED");

        // Solo para esta prueba local: habilita expresamente el plugin fixture.
        process.env.DRMOVIES_APPROVED_EPISODE_PLAYBACK_PLUGINS = pluginId;
        const createResponseValue = createResponse();
        await createSession({
            body: {
                contentType: "episode",
                tmdbId,
                season,
                episode,
                sourceId: getResponse.body.sources[0].id,
            },
        }, createResponseValue);

        assert.equal(createResponseValue.statusCode, 201);
        assert.equal(createResponseValue.body.session.contentType, "episode");
        assert.equal(createResponseValue.body.session.tmdbId, tmdbId);
        assert.equal(createResponseValue.body.session.season, season);
        assert.equal(createResponseValue.body.session.episode, episode);
        sessionId = createResponseValue.body.session.id;

        const resolved = resolvePlaybackSession(sessionId);
        assert.equal(resolved.session.contentType, "episode");
        assert.equal(resolved.source.pluginId, pluginId);
        assert.equal(resolved.source.deliveryType, "hls");

        const resolveResponseValue = createResponse();
        resolveSession({ params: { id: sessionId } }, resolveResponseValue);
        assert.equal(resolveResponseValue.statusCode, 200);
        assert.equal(resolveResponseValue.body.resolved, true);
        assert.equal(resolveResponseValue.body.session.episode, episode);
        assert.equal(resolveResponseValue.body.source.provider, "Proveedor de prueba");
    } finally {
        if (sessionId) deletePlaybackSession(sessionId);
        if (originalApproval === undefined) {
            delete process.env.DRMOVIES_APPROVED_EPISODE_PLAYBACK_PLUGINS;
        } else {
            process.env.DRMOVIES_APPROVED_EPISODE_PLAYBACK_PLUGINS = originalApproval;
        }
    }
});
