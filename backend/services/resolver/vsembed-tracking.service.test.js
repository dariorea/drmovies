import test from "node:test";
import assert from "node:assert/strict";

import {
    decryptVsembedTracking,
    encryptVsembedId,
    generateVsembedIv,
    generateVsembedKey,
    resolveVsembedPage,
} from "./vsembed-tracking.service.js";

const FIXED_NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const HOST = "vsembed.com";

test("VSEmbed key and IV are derived from the UTC day and hostname", () => {
    assert.equal(
        generateVsembedKey(FIXED_NOW),
        "1d54a1d53c1d56e1d6811d53c1d6831d",
    );

    assert.equal(
        generateVsembedIv(HOST),
        "1f5101f5dd1f5111f6aa1f6e126a1767",
    );
});

test("VSEmbed AES-CBC encrypt/decrypt round trip", () => {
    const encrypted = encryptVsembedId("tviy", HOST, FIXED_NOW);

    assert.equal(encrypted.length, 32);
    assert.equal(
        decryptVsembedTracking(encrypted, HOST, FIXED_NOW),
        "tviy",
    );
});

test("VSEmbed resolver reads tracking header even on HTTP 204", async () => {
    const encrypted = encryptVsembedId("tviy", HOST, FIXED_NOW);
    const payload = {
        stream: {
            hls: "https://s71.hyperlinkvault.online/nvciz2wt/play/j70x/master.txt",
        },
    };

    // Build a valid encrypted tracking response using the public helpers.
    // The service's decrypt path is tested separately; this fixture uses
    // a fixed ciphertext generated from the same AES-128-CBC parameters.
    const { createCipheriv } = await import("node:crypto");
    const cipher = createCipheriv(
        "aes-128-cbc",
        Buffer.from(generateVsembedKey(FIXED_NOW), "hex"),
        Buffer.from(generateVsembedIv(HOST), "hex"),
    );
    const trackingHeader = Buffer.concat([
        cipher.update(JSON.stringify(payload), "utf8"),
        cipher.final(),
    ]).toString("hex");

    const calls = [];
    const request = async (url, options) => {
        calls.push({ url, options });

        if (url.includes("/api/stream/tracking?")) {
            return {
                statusCode: 204,
                headers: { "x-tracking": trackingHeader },
                body: "",
            };
        }

        return {
            statusCode: 200,
            headers: { "content-type": "application/vnd.apple.mpegurl" },
            body: [
                "#EXTM3U",
                '#EXT-X-STREAM-INF:BANDWIDTH=1556679,RESOLUTION=1728x720',
                "index-s720p-v1.txt",
            ].join("\n"),
        };
    };

    const result = await resolveVsembedPage("https://vsembed.com/tviy", {
        request,
        now: FIXED_NOW,
    });

    assert.equal(result.streams.length, 1);
    assert.equal(result.streams[0].url, payload.stream.hls);
    assert.equal(result.streams[0].quality, "720p");
    assert.equal(result.streams[0].kind, "hls");
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /\/api\/stream\/tracking\?/);
    assert.equal(calls[0].options.headers.Referer, "https://vsembed.com/tviy");
});

test("VSEmbed resolver rejects untrusted redirect pages and stream hosts", async () => {
    assert.equal(
        await resolveVsembedPage("https://evil-vsembed.com/tviy", {
            request: async () => {
                throw new Error("must not be called");
            },
            now: FIXED_NOW,
        }),
        null,
    );

    const { createCipheriv } = await import("node:crypto");
    const payload = {
        stream: { hls: "https://attacker.example/master.m3u8" },
    };
    const cipher = createCipheriv(
        "aes-128-cbc",
        Buffer.from(generateVsembedKey(FIXED_NOW), "hex"),
        Buffer.from(generateVsembedIv(HOST), "hex"),
    );
    const trackingHeader = Buffer.concat([
        cipher.update(JSON.stringify(payload), "utf8"),
        cipher.final(),
    ]).toString("hex");

    const result = await resolveVsembedPage("https://vsembed.com/tviy", {
        now: FIXED_NOW,
        request: async () => ({
            statusCode: 204,
            headers: { "x-tracking": trackingHeader },
            body: "",
        }),
    });

    assert.equal(result, null);
});
