import test from "node:test";
import assert from "node:assert/strict";

import {
    createResolverDispatcher,
} from "./resolver-dispatcher.service.js";

import {
    vimeosExtractor,
} from "./extractors/vimeos.extractor.js";

import {
    streamtapeExtractor,
} from "./extractors/streamtape.extractor.js";

function createFakeExtractor(overrides = {}) {
    return {
        id: "fake-extractor",
        match: (url) => url.includes("fakehost.test"),
        normalize: (url) => url.trim(),
        async resolve() {
            return {
                streams: [
                    {
                        url: "https://cdn.example.com/master.m3u8",
                        kind: "hls",
                        quality: "1080p",
                        lang: "LAT",
                        server: "fakehost",
                    },
                ],
                error: null,
            };
        },
        ...overrides,
    };
}

test("resolver dispatcher", async (t) => {
    await t.test("rechaza una URL vacía", async () => {
        const dispatcher = createResolverDispatcher({
            extractors: [createFakeExtractor()],
        });

        const result = await dispatcher.resolveEmbed(" ");

        assert.equal(result.error, "invalid_url");
        assert.deepEqual(result.streams, []);
        assert.equal(result.extractorId, null);
    });

    await t.test("detecta un embed no compatible", async () => {
        const dispatcher = createResolverDispatcher({
            extractors: [createFakeExtractor()],
        });

        const result = await dispatcher.resolveEmbed(
            "https://unsupported.test/embed/123",
        );

        assert.equal(result.error, "unsupported_embed");
        assert.deepEqual(result.streams, []);
    });

    await t.test("selecciona el extractor y normaliza el resultado", async () => {
        let receivedUrl = null;
        let receivedSignal = null;

        const controller = new AbortController();

        const extractor = createFakeExtractor({
            normalize(url) {
                return url.trim();
            },
            async resolve(url, options) {
                receivedUrl = url;
                receivedSignal = options.signal;

                return {
                    streams: [
                        {
                            url: "https://cdn.example.com/master.m3u8",
                            kind: "hls",
                            quality: "1080p",
                            lang: "LAT",
                            server: "fakehost",
                        },
                    ],
                    error: null,
                };
            },
        });

        const dispatcher = createResolverDispatcher({
            extractors: [extractor],
        });

        const result = await dispatcher.resolveEmbed(
            " https://fakehost.test/embed/123 ",
            {
                signal: controller.signal,
                provider: "Embed69",
            },
        );

        assert.equal(receivedUrl, "https://fakehost.test/embed/123");
        assert.equal(receivedSignal, controller.signal);
        assert.equal(result.extractorId, "fake-extractor");
        assert.equal(result.error, null);
        assert.equal(result.streams.length, 1);
        assert.equal(result.streams[0].provider, "Embed69");
        assert.equal(result.streams[0].format, "hls");
        assert.equal(result.streams[0].language, "LAT");
        assert.equal(result.streams[0].requiresProxy, true);
    });

    await t.test("descarta streams con formato no compatible", async () => {
        const extractor = createFakeExtractor({
            async resolve() {
                return {
                    streams: [
                        {
                            url: "https://cdn.example.com/video.mpd",
                            kind: "dash",
                        },
                    ],
                };
            },
        });

        const dispatcher = createResolverDispatcher({
            extractors: [extractor],
        });

        const result = await dispatcher.resolveEmbed(
            "https://fakehost.test/embed/123",
        );

        assert.deepEqual(result.streams, []);
    });

    await t.test("conserva el error informado por el extractor", async () => {
        const extractor = createFakeExtractor({
            async resolve() {
                return {
                    streams: [],
                    error: "needs_browser",
                };
            },
        });

        const dispatcher = createResolverDispatcher({
            extractors: [extractor],
        });

        const result = await dispatcher.resolveEmbed(
            "https://fakehost.test/embed/123",
        );

        assert.equal(result.error, "needs_browser");
        assert.deepEqual(result.streams, []);
    });

    await t.test("cancela la resolución si la señal ya está abortada", async () => {
        const controller = new AbortController();
        controller.abort();

        const dispatcher = createResolverDispatcher({
            extractors: [createFakeExtractor()],
        });

        await assert.rejects(
            dispatcher.resolveEmbed(
                "https://fakehost.test/embed/123",
                { signal: controller.signal },
            ),
            { code: "RESOLVER_ABORTED" },
        );
    });

    await t.test("cancela si la señal se aborta durante la resolución", async () => {
        const controller = new AbortController();

        const extractor = createFakeExtractor({
            async resolve() {
                controller.abort();

                return {
                    streams: [
                        {
                            url: "https://cdn.example.com/master.m3u8",
                            kind: "hls",
                        },
                    ],
                };
            },
        });

        const dispatcher = createResolverDispatcher({
            extractors: [extractor],
        });

        await assert.rejects(
            dispatcher.resolveEmbed(
                "https://fakehost.test/embed/123",
                { signal: controller.signal },
            ),
            { code: "RESOLVER_ABORTED" },
        );
    });

    await t.test("integra Vimeos y normaliza su fuente HLS", async () => {
        const embedUrl = "https://vimeos.net/embed-n1heuxm4500w.html";
        const manifestUrl =
            "https://p2.vimeos.zip/hls2/03/00000/asset/master.m3u8?t=1&s=2&e=43200&v=3&srv=4";

        const packedScript = `
            <script>
            eval(function(p,a,c,k,e,d){return p}
            ('0',10,1,'hello'.split('|'),0,{}))
            </script>
        `;

        const requests = [];

        const extractor = {
            ...vimeosExtractor,
            async resolve(url, options) {
                return vimeosExtractor.resolve(url, {
                    ...options,
                    request: async (requestUrl) => {
                        requests.push(requestUrl);

                        if (requestUrl === embedUrl) {
                            return {
                                statusCode: 200,
                                body: packedScript,
                                url: embedUrl,
                            };
                        }

                        if (requestUrl === manifestUrl) {
                            return {
                                statusCode: 200,
                                body: "#EXTM3U\n#EXT-X-ENDLIST",
                                url: manifestUrl,
                            };
                        }

                        throw new Error("Solicitud inesperada");
                    },
                    unpacker: () => `
                        var jws = {
                            sources: [{
                                file: "${manifestUrl}"
                            }]
                        };
                    `,
                });
            },
        };

        const dispatcher = createResolverDispatcher({
            extractors: [extractor],
        });

        const result = await dispatcher.resolveEmbed(embedUrl, {
            provider: "LaMovie",
        });

        assert.equal(result.extractorId, "vimeos");
        assert.equal(result.error, null);
        assert.equal(result.streams.length, 1);

        const stream = result.streams[0];

        assert.equal(stream.url, manifestUrl);
        assert.equal(stream.format, "hls");
        assert.equal(stream.provider, "LaMovie");
        assert.equal(stream.language, "Desconocido");
        assert.equal(stream.requiresProxy, true);
        assert.equal(stream.deliveryType, "hls");

        assert.equal(
            stream.headers.Referer,
            embedUrl,
            "Debe conservar el Referer del embed",
        );

        assert.equal(
            stream.headers.Origin,
            "https://vimeos.net",
            "Debe conservar el Origin de Vimeos",
        );

        assert.deepEqual(requests, [embedUrl, manifestUrl]);
    });

    await t.test("propaga challenge_required de Vimeos", async () => {
        const embedUrl =
            "https://vimeos.net/embed-n1heuxm4500w.html";

        const challengePage = `
            <html>
                <form id="playback">
                    <input name="pg_challenge" value="challenge">
                    <input name="pg_credential" value="credential">
                    <input name="pg_context" value="context">
                </form>
            </html>
        `;

        const extractor = {
            ...vimeosExtractor,
            async resolve(url, options) {
                return vimeosExtractor.resolve(url, {
                    ...options,
                    request: async (requestUrl) => {
                        assert.equal(requestUrl, embedUrl);

                        return {
                            statusCode: 200,
                            body: challengePage,
                            url: embedUrl,
                        };
                    },
                });
            },
        };

        const dispatcher = createResolverDispatcher({
            extractors: [extractor],
        });

        const result = await dispatcher.resolveEmbed(embedUrl, {
            provider: "LaMovie",
        });

        assert.equal(result.extractorId, "vimeos");
        assert.equal(result.error, "challenge_required");
        assert.deepEqual(result.streams, []);
    });

});


test("resolver dispatcher normalizes StreamTape MP4 as an internal file stream", async () => {
    const extractor = {
        ...streamtapeExtractor,
        async resolve(url) {
            return {
                streams: [{
                    url: "https://streamtape.com/get_video?id=AbCd1234&token=abcXYZ&stream=1",
                    kind: "mp4",
                    quality: "Desconocida",
                    lang: "Latino",
                    server: "StreamTape",
                    referer: url,
                    ttl: 180,
                }],
                error: null,
            };
        },
    };

    const dispatcher = createResolverDispatcher({
        extractors: [extractor],
    });

    const result = await dispatcher.resolveEmbed(
        "https://streamtape.com/e/AbCd1234",
        {
            provider: "Cuevana Pro",
            resolverId: "streamtape",
        }
    );

    assert.equal(result.extractorId, "streamtape");
    assert.equal(result.error, null);
    assert.equal(result.streams.length, 1);
    assert.equal(result.streams[0].format, "mp4");
    assert.equal(result.streams[0].deliveryType, "file");
    assert.equal(result.streams[0].requiresProxy, true);
    assert.equal(result.streams[0].provider, "Cuevana Pro");
    assert.equal(result.streams[0].providerTtl, 180);
    assert.equal(
        result.streams[0].headers.Referer,
        "https://streamtape.com/e/AbCd1234"
    );
});
