
import test from "node:test";
import assert from "node:assert/strict";

import {
    normalizeResolverStreams,
} from "./resolver-normalizer.service.js";

test("normaliza un stream HLS", () => {
    const result = normalizeResolverStreams({
        streams: [{
            url: "https://cdn.example.com/master.m3u8",
            kind: "hls",
            quality: "1080p",
            lang: "es",
            server: "streamwish",
            referer: "https://embed.example.com/",
            headers: [
                {
                    name: "User-Agent",
                    value: "Mozilla/5.0",
                },
            ],
        }],
    }, {
        provider: "Embed69",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].format, "hls");
    assert.equal(result[0].deliveryType, "hls");
    assert.equal(result[0].quality, "1080p");
    assert.equal(result[0].language, "es");
    assert.equal(result[0].provider, "Embed69");
    assert.equal(result[0].headers.Referer,
        "https://embed.example.com/");
});

test("normaliza un stream MP4", () => {
    const result = normalizeResolverStreams({
        streams: [{
            url: "https://cdn.example.com/video.mp4",
            kind: "mp4",
        }],
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].format, "mp4");
    assert.equal(result[0].deliveryType, "file");
    assert.equal(result[0].requiresProxy, true);
});

test("descarta DASH en esta etapa", () => {
    const result = normalizeResolverStreams({
        streams: [{
            url: "https://cdn.example.com/video.mpd",
            kind: "dash",
        }],
    });

    assert.equal(result.length, 0);
});

test("descarta URLs inválidas", () => {
    const result = normalizeResolverStreams({
        streams: [
            { url: "file:///video.mp4", kind: "mp4" },
            { url: "https://user:pass@example.com/video.mp4", kind: "mp4" },
            { url: "https://example.com:8443/video.mp4", kind: "mp4" },
        ],
    });

    assert.equal(result.length, 0);
});

test("descarta headers no permitidos", () => {
    const result = normalizeResolverStreams({
        streams: [{
            url: "https://cdn.example.com/video.mp4",
            kind: "mp4",
            headers: [{
                name: "Cookie",
                value: "session=123",
            }],
        }],
    });

    assert.equal(result.length, 0);
});

test("descarta headers con saltos de línea", () => {
    const result = normalizeResolverStreams({
        streams: [{
            url: "https://cdn.example.com/video.mp4",
            kind: "mp4",
            headers: [{
                name: "Referer",
                value: "https://example.com/\r\nX-Test: injected",
            }],
        }],
    });

    assert.equal(result.length, 0);
});


test("conserva TTL del proveedor en fuentes resueltas", () => {
    const result = normalizeResolverStreams({
        streams: [{
            url: "https://streamtape.com/get_video?id=AbCd1234&token=abcXYZ&stream=1",
            kind: "mp4",
            ttl: 120,
        }],
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].format, "mp4");
    assert.equal(result[0].deliveryType, "file");
    assert.equal(result[0].providerTtl, 120);
});

test("descarta TTL del proveedor fuera del rango permitido", () => {
    const result = normalizeResolverStreams({
        streams: [{
            url: "https://streamtape.com/get_video?id=AbCd1234&token=abcXYZ&stream=1",
            kind: "mp4",
            ttl: 90000,
        }],
    });

    assert.equal(result.length, 1);
    assert.equal("providerTtl" in result[0], false);
});
