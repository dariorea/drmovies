import test from "node:test";
import assert from "node:assert/strict";

import {
    fastreamExtractor,
    fastreamInternals,
} from "./fastream.extractor.js";

import {
    createResolverDispatcher,
} from "../resolver-dispatcher.service.js";

import {
    sourceValidatorInternals,
} from "../../sources/source-validator.service.js";

const EMBED_URL = "https://fastream.to/embed-AbCd1234.html";
const MANIFEST_URL = "https://cdn.example.net/hls/master.m3u8?token=sample";
const SERIESMETRO_REFERER = "https://www3.seriesmetro.net/";

function packedPage() {
    return `<!doctype html><script>eval(function(p,a,c,k,e,d){return p;}('x',62,1,'x'.split('|'),0,{}))</script>`;
}

test("Fastream extractor recognizes only supported embed URLs", () => {
    assert.equal(fastreamExtractor.match(EMBED_URL), true);
    assert.equal(fastreamExtractor.match("http://fastream.to/embed-AbCd1234.html"), false);
    assert.equal(fastreamExtractor.match("https://evil.example/embed-AbCd1234.html"), false);
    assert.equal(fastreamExtractor.match("https://fastream.to/watch/AbCd1234"), true);
    assert.equal(fastreamExtractor.match("https://fastream.to/embed-AbCd1234.html?token=x"), true);
    assert.equal(fastreamExtractor.match("https://fastream.to/"), false);
    assert.equal(fastreamExtractor.match("https://fastream.to/embed-AbCd1234.html#fragment"), false);
});

test("Fastream extractor unpacks the HLS URL and verifies its manifest", async () => {
    const requests = [];

    const result = await fastreamExtractor.resolve(EMBED_URL, {
        referer: SERIESMETRO_REFERER,
        unpacker: () => `file:"${MANIFEST_URL}"`,
        request: async (url, options) => {
            requests.push({ url, options });

            if (url === EMBED_URL) {
                return {
                    statusCode: 200,
                    body: packedPage(),
                    url: EMBED_URL,
                };
            }

            assert.equal(url, MANIFEST_URL);

            return {
                statusCode: 200,
                body: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nvideo.m3u8\n",
                url: MANIFEST_URL,
            };
        },
    });

    assert.equal(requests.length, 2);
    assert.equal(requests[0].options.headers.Referer, SERIESMETRO_REFERER);
    assert.equal(requests[1].options.headers.Referer, fastreamInternals.FASTREAM_ORIGIN);

    assert.equal(result.error, null);
    assert.equal(result.streams.length, 1);
    assert.equal(result.streams[0].url, MANIFEST_URL);
    assert.equal(result.streams[0].kind, "hls");
    assert.equal(result.streams[0].quality, "1080p");
    assert.equal(result.streams[0].server, "Fastream");
    assert.equal(result.streams[0].referer, fastreamInternals.FASTREAM_ORIGIN);
});

test("Fastream extractor rejects pages without a media manifest", async () => {
    const result = await fastreamExtractor.resolve(EMBED_URL, {
        unpacker: () => "player is initializing",
        request: async () => ({
            statusCode: 200,
            body: packedPage(),
            url: EMBED_URL,
        }),
    });

    assert.deepEqual(result.streams, []);
    assert.equal(result.error, "unsupported_manifest");
});

test("Fastream extractor rejects invalid HLS manifests", async () => {
    const result = await fastreamExtractor.resolve(EMBED_URL, {
        unpacker: () => `file:"${MANIFEST_URL}"`,
        request: async url => ({
            statusCode: 200,
            body: url === EMBED_URL ? packedPage() : "not an HLS playlist",
            url,
        }),
    });

    assert.deepEqual(result.streams, []);
    assert.equal(result.error, "invalid_manifest");
});

test("Fastream resolver is accepted by source validation only for its embed URL", () => {
    const valid = new URL(EMBED_URL);
    const invalidHost = new URL("https://fastream-fake.to/embed-AbCd1234.html");
    const invalidPath = new URL("https://fastream.to/");

    assert.equal(
        sourceValidatorInternals.validateResolverUrl(
            "fastream",
            valid,
            "fastream.to"
        ),
        true
    );
    assert.equal(
        sourceValidatorInternals.validateResolverUrl(
            "fastream",
            invalidHost,
            "fastream-fake.to"
        ),
        false
    );
    assert.equal(
        sourceValidatorInternals.validateResolverUrl(
            "fastream",
            invalidPath,
            "fastream.to"
        ),
        false
    );
});

test("dispatcher forwards the parent-page referer to the Fastream extractor", async () => {
    let receivedReferer = null;

    const extractor = {
        ...fastreamExtractor,
        async resolve(url, options) {
            receivedReferer = options.referer;

            return {
                streams: [{
                    url: MANIFEST_URL,
                    kind: "hls",
                    quality: "1080p",
                    lang: "Desconocido",
                    server: "Fastream",
                    referer: fastreamInternals.FASTREAM_ORIGIN,
                }],
                error: null,
            };
        },
    };

    const dispatcher = createResolverDispatcher({
        extractors: [extractor],
    });

    const result = await dispatcher.resolveEmbed(EMBED_URL, {
        provider: "SeriesMetro",
        resolverId: "fastream",
        referer: SERIESMETRO_REFERER,
    });

    assert.equal(receivedReferer, SERIESMETRO_REFERER);
    assert.equal(result.extractorId, "fastream");
    assert.equal(result.streams.length, 1);
    assert.equal(result.streams[0].format, "hls");
    assert.equal(result.streams[0].requiresProxy, true);
});
