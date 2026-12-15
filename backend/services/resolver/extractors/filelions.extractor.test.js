import test from "node:test";
import assert from "node:assert/strict";

import {
    createFileLionsExtractor,
    FILELIONS_HOSTS,
} from "./filelions.extractor.js";

function response(statusCode, body, headers = {}) {
    return { statusCode, body, headers };
}

test("reconoce todos los dominios permitidos con rutas de embed conocidas", () => {
    const extractor = createFileLionsExtractor({
        request: async () => response(404, ""),
        unpacker: () => "",
    });

    for (const host of FILELIONS_HOSTS) {
        assert.equal(
            extractor.match(`https://${host}/v/test123`),
            true,
            `No reconoció ${host}`
        );
    }
});

test("rechaza hosts ajenos, HTTP, credenciales, puertos y rutas desconocidas", () => {
    const extractor = createFileLionsExtractor();

    assert.equal(extractor.match("https://unknown.example/v/test123"), false);
    assert.equal(extractor.match("http://filelions.to/v/test123"), false);
    assert.equal(extractor.match("https://user@filelions.to/v/test123"), false);
    assert.equal(extractor.match("https://filelions.to:8443/v/test123"), false);
    assert.equal(extractor.match("https://filelions.to/watch/test123"), false);
});

test("resuelve una playlist HLS con segmentos multimedia", async () => {
    const calls = [];
    const extractor = createFileLionsExtractor({
        unpacker: () => "",
        request: async url => {
            calls.push(url);

            if (url === "https://filelions.to/v/video123") {
                return response(
                    200,
                    '<script>var links = {"hls4":"https://cdn.example/master.m3u8"};</script>'
                );
            }

            if (url === "https://cdn.example/master.m3u8") {
                return response(
                    200,
                    "#EXTM3U\n#EXTINF:6,\nsegment-001.ts\n#EXT-X-ENDLIST"
                );
            }

            return response(404, "");
        },
    });

    const result = await extractor.resolve(
        "https://filelions.to/v/video123"
    );

    assert.equal(result.error, null);
    assert.equal(result.streams.length, 1);
    assert.equal(result.streams[0].url, "https://cdn.example/master.m3u8");
    assert.equal(result.streams[0].kind, "hls");
    assert.ok(calls.includes("https://cdn.example/master.m3u8"));
});

test("rechaza una playlist compuesta únicamente por imágenes publicitarias", async () => {
    const extractor = createFileLionsExtractor({
        unpacker: () => "",
        request: async url => {
            if (url === "https://filelions.to/v/video123") {
                return response(
                    200,
                    '<script>var links = {"hls4":"https://cdn.example/ads.m3u8"};</script>'
                );
            }

            if (url === "https://cdn.example/ads.m3u8") {
                return response(
                    200,
                    "#EXTM3U\n#EXTINF:6,\nhttps://p16-ad-site-sign-sg.tiktokcdn.com/ad-site-a.image\n#EXT-X-ENDLIST"
                );
            }

            return response(404, "");
        },
    });

    const result = await extractor.resolve(
        "https://filelions.to/v/video123"
    );

    assert.equal(result.streams.length, 0);
    assert.equal(result.error, "no_playable_hls");
});

test("inspecciona variantes hijas de un master HLS", async () => {
    const extractor = createFileLionsExtractor({
        unpacker: () => "",
        request: async url => {
            if (url === "https://filelions.to/v/video123") {
                return response(
                    200,
                    '<script>var links = {"hls4":"https://cdn.example/master.m3u8"};</script>'
                );
            }

            if (url === "https://cdn.example/master.m3u8") {
                return response(
                    200,
                    "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nvariant.m3u8"
                );
            }

            if (url === "https://cdn.example/variant.m3u8") {
                return response(
                    200,
                    "#EXTM3U\n#EXTINF:6,\nsegment-001.ts\n#EXT-X-ENDLIST"
                );
            }

            return response(404, "");
        },
    });

    const result = await extractor.resolve(
        "https://filelions.to/v/video123"
    );

    assert.equal(result.streams.length, 1);
    assert.equal(result.error, null);
});
