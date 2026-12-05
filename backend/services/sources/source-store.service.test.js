
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
    getOrCreateSource,
    getStoredSource,
    extendStoredSourceTTL,
} from "./source-store.service.js";

function createSource(overrides = {}) {
    return {
        tmdbId: "12345",
        pluginId: "test-plugin",
        url: "https://example.com/video.m3u8",
        server: "streamwish",
        quality: "1080p",
        language: "lat",
        format: "hls",
        headers: {},
        requiresProxy: true,
        status: "proxy_required",
        ...overrides,
    };
}

describe("source-store.service", () => {
    it("separa fuentes de servidores diferentes", () => {
        const first = getOrCreateSource(
            createSource({ tmdbId: "test-server-1" })
        );

        const second = getOrCreateSource(
            createSource({
                tmdbId: "test-server-1",
                server: "vidhide",
            })
        );

        assert.notEqual(first.id, second.id);
        assert.equal(first.reused, false);
        assert.equal(second.reused, false);
    });

    it("separa fuentes de calidades diferentes", () => {
        const first = getOrCreateSource(
            createSource({ tmdbId: "test-quality-1" })
        );

        const second = getOrCreateSource(
            createSource({
                tmdbId: "test-quality-1",
                quality: "720p",
            })
        );

        assert.notEqual(first.id, second.id);
    });

    it("separa fuentes de idiomas diferentes", () => {
        const first = getOrCreateSource(
            createSource({ tmdbId: "test-language-1" })
        );

        const second = getOrCreateSource(
            createSource({
                tmdbId: "test-language-1",
                language: "esp",
            })
        );

        assert.notEqual(first.id, second.id);
    });

    it("reutiliza una fuente idéntica", () => {
        const source = createSource({
            tmdbId: "test-reuse-unique",
        });

        const first = getOrCreateSource(source);
        const second = getOrCreateSource(source);

        assert.equal(first.id, second.id);
        assert.equal(first.reused, false);
        assert.equal(second.reused, true);
    });

    it("limita la extensión al vencimiento del proveedor", () => {
        const result = getOrCreateSource(
            createSource({
                tmdbId: "test-ttl-unique",
                providerTtl: 60,
            })
        );

        const stored = getStoredSource(result.id);

        assert.ok(stored);
        assert.ok(stored.providerExpiresAt);

        assert.ok(
            stored.expiresAt <= stored.providerExpiresAt
        );

        const extended = extendStoredSourceTTL(
            result.id,
            30 * 60 * 1000
        );

        assert.ok(extended);

        assert.ok(
            extended.expiresAt <= extended.providerExpiresAt
        );
    });
});
