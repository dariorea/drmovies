import test from "node:test";
import assert from "node:assert/strict";

import {
    createStreamtapeExtractor,
    streamtapeExtractor,
    streamtapeInternals,
} from "./streamtape.extractor.js";

const {
    extractElementAssignments,
    normalizeVideoUrl,
    getVideoLink,
} = streamtapeInternals;

function response(statusCode, body = "", headers = {}) {
    return { statusCode, body, headers };
}

const EMBED_URL = "https://streamtape.com/e/AbCd1234";
const VIDEO_URL =
    "https://streamtape.com/get_video?id=AbCd1234&token=abcXYZ&expires=1893456000&stream=1";

test("reconoce embeds StreamTape oficiales y aliases soportados", () => {
    for (const host of streamtapeInternals.STREAMTAPE_HOSTS) {
        assert.equal(
            streamtapeExtractor.match(`https://${host}/e/AbCd1234`),
            true,
            `No reconoció ${host}`
        );
    }

    assert.equal(
        streamtapeExtractor.match("https://www.streamtape.com/v/AbCd1234/"),
        true
    );

    assert.equal(
        streamtapeExtractor.match("https://notstreamtape.com/e/AbCd1234"),
        false
    );
    assert.equal(
        streamtapeExtractor.match("http://streamtape.com/e/AbCd1234"),
        false
    );
    assert.equal(
        streamtapeExtractor.match("https://streamtape.com:8443/e/AbCd1234"),
        false
    );
    assert.equal(
        streamtapeExtractor.match("https://user@streamtape.com/e/AbCd1234"),
        false
    );
    assert.equal(
        streamtapeExtractor.match("https://streamtape.com/e/AbCd1234?redirect=example.com"),
        false
    );
    assert.equal(
        streamtapeExtractor.match("https://streamtape.com/watch/AbCd1234"),
        false
    );
});

test("extrae asignaciones y evalúa concatenación con substring de forma segura", () => {
    const html = `
        <script>
            document.getElementById('botlink').innerHTML =
                ('//streamtape.com/get_video?id=AbCd1234&token=abcXYZ&expires=1893456000')
                + ('&stream=1').substring(0, 0);
        </script>
    `;

    const assignments = extractElementAssignments(html);

    assert.equal(assignments.length, 1);
    assert.equal(assignments[0].elementId, "botlink");
    assert.match(assignments[0].value, /get_video\?id=AbCd1234/);
});

test("soporta slice y substr al reconstruir los enlaces", () => {
    const sliceHtml = `
        <script>
            document.getElementById('botlink').innerHTML =
                ('x//streamtape.com/get_video?id=AbCd1234&token=sliceToken').slice(1);
        </script>
    `;
    const sliceLink = getVideoLink(sliceHtml, EMBED_URL);

    assert.ok(sliceLink);
    assert.match(sliceLink.url, /token=sliceToken/);

    const substrHtml = `
        <script>
            document.getElementById('norobotlink').innerHTML =
                ('xx//streamtape.com/get_video?id=AbCd1234&token=substrToken').substr(2);
        </script>
    `;
    const substrLink = getVideoLink(substrHtml, EMBED_URL);

    assert.ok(substrLink);
    assert.equal(substrLink.elementId, "norobotlink");
    assert.match(substrLink.url, /token=substrToken/);
});

test("reconstruye enlaces con concatenaciones y varios substring encadenados", () => {
    const html = `
        <script>
            document.getElementById('botlink').innerHTML =
                '//str' + ('xcdeamtape.com/get_video?id=AbCd1234&token=abcXYZ').substring(2).substring(1);
        </script>
    `;

    const link = getVideoLink(html, EMBED_URL);

    assert.ok(link);
    assert.equal(
        link.url,
        "https://streamtape.com/get_video?id=AbCd1234&token=abcXYZ&stream=1"
    );
});

test("evalúa fragmentos JavaScript acotados sin ejecutar código remoto", () => {
    const html = `
        <script>
            document.getElementById("robotlink").innerHTML =
                ('x//streamtape.com/get_video?id=AbCd1234&token=abcXYZ&expires=1893456000').substring(1);
        </script>
    `;

    const link = getVideoLink(html, EMBED_URL);

    assert.ok(link);
    assert.equal(link.elementId, "robotlink");
    assert.equal(
        link.url,
        "https://streamtape.com/get_video?id=AbCd1234&token=abcXYZ&expires=1893456000&stream=1"
    );
});

test("prioriza elementos del reproductor y descarta enlaces señuelo", () => {
    const html = `
        <script>
            document.getElementById('ideoolink').innerHTML =
                '//fake-streamtape.example/get_video?id=bad&token=decoy';
            document.getElementById('botlink').innerHTML =
                '//streamtape.com/get_video?id=AbCd1234&token=botToken&expires=1893456000';
            document.getElementById('robotlink').innerHTML =
                '//streamtape.com/get_video?id=AbCd1234&token=robotToken&expires=1893456000';
        </script>
    `;

    const link = getVideoLink(html, EMBED_URL);

    assert.ok(link);
    assert.equal(link.elementId, "botlink");
    assert.match(link.url, /token=botToken/);
});

test("rechaza expresiones que requieren ejecutar JavaScript arbitrario", () => {
    const html = `
        <script>
            document.getElementById('botlink').innerHTML =
                window.location.href + '/get_video?id=AbCd1234&token=abcXYZ';
            document.getElementById('robotlink').innerHTML =
                makeVideoUrl();
        </script>
    `;

    assert.equal(getVideoLink(html, EMBED_URL), null);
});

test("normaliza URL relativa/protocol-relative y exige id y token", () => {
    assert.equal(
        normalizeVideoUrl(
            "//streamtape.com/get_video?id=AbCd1234&token=abcXYZ",
            EMBED_URL
        ),
        "https://streamtape.com/get_video?id=AbCd1234&token=abcXYZ&stream=1"
    );

    assert.equal(
        normalizeVideoUrl(
            "//streamtape.com/get_video?id=AbCd1234",
            EMBED_URL
        ),
        null
    );

    assert.equal(
        normalizeVideoUrl(
            "//attacker.example/get_video?id=AbCd1234&token=abcXYZ",
            EMBED_URL
        ),
        null
    );
});

test("resuelve una fuente MP4 y conserva Referer, User-Agent y TTL", async () => {
    const calls = [];
    const extractor = createStreamtapeExtractor({
        request: async (url, options) => {
            calls.push({ url, options });

            if (url === EMBED_URL) {
                return response(
                    200,
                    `
                        <script>
                            document.getElementById('robotlink').innerHTML =
                                '//streamtape.com/get_video?id=AbCd1234&token=abcXYZ&expires=1893456000';
                        </script>
                    `
                );
            }

            return response(404);
        },
    });

    const result = await extractor.resolve(EMBED_URL);

    assert.equal(result.error, null);
    assert.equal(result.streams.length, 1);
    assert.equal(result.streams[0].kind, "mp4");
    assert.equal(result.streams[0].server, "StreamTape");
    assert.equal(result.streams[0].url, VIDEO_URL);
    assert.equal(result.streams[0].referer, EMBED_URL);
    assert.equal(result.streams[0].headers[0].name, "User-Agent");
    assert.ok(result.streams[0].ttl > 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.redirect, "manual");
    assert.equal(calls[0].options.headers.Referer, EMBED_URL);
});

test("sigue redirecciones únicamente hacia embeds StreamTape válidos", async () => {
    const redirected = "https://www.streamtape.com/e/AbCd1234";
    const calls = [];

    const extractor = createStreamtapeExtractor({
        request: async url => {
            calls.push(url);

            if (url === EMBED_URL) {
                return response(302, "", {
                    location: redirected,
                });
            }

            return response(
                200,
                `
                    <script>
                        document.getElementById('botlink').innerHTML =
                            '//streamtape.com/get_video?id=AbCd1234&token=abcXYZ';
                    </script>
                `
            );
        },
    });

    const result = await extractor.resolve(EMBED_URL);

    assert.equal(result.error, null);
    assert.deepEqual(calls, [EMBED_URL, redirected]);
    assert.equal(result.streams[0].referer, redirected);
});

test("rechaza redirecciones hacia dominios externos", async () => {
    const extractor = createStreamtapeExtractor({
        request: async () => response(302, "", {
            location: "https://attacker.example/e/AbCd1234",
        }),
    });

    const result = await extractor.resolve(EMBED_URL);

    assert.deepEqual(result.streams, []);
    assert.equal(result.error, "redirect_rejected");
});

test("detecta challenges y respuestas bloqueadas", async t => {
    await t.test("challenge del navegador", async () => {
        const extractor = createStreamtapeExtractor({
            request: async () => response(
                200,
                "<html><title>Just a moment...</title></html>"
            ),
        });

        const result = await extractor.resolve(EMBED_URL);
        assert.equal(result.error, "needs_browser");
    });

    await t.test("HTTP 403", async () => {
        const extractor = createStreamtapeExtractor({
            request: async () => response(403),
        });

        const result = await extractor.resolve(EMBED_URL);
        assert.equal(result.error, "blocked");
    });
});

test("rechaza embeds inválidos antes de realizar solicitudes", async () => {
    let calls = 0;
    const extractor = createStreamtapeExtractor({
        request: async () => {
            calls++;
            return response(200, "");
        },
    });

    const result = await extractor.resolve(
        "https://example.com/e/AbCd1234"
    );

    assert.equal(result.error, "invalid_url");
    assert.equal(calls, 0);
});

test("propaga la cancelación de la resolución", async () => {
    const controller = new AbortController();
    controller.abort();

    const extractor = createStreamtapeExtractor({
        request: async () => response(200, ""),
    });

    await assert.rejects(
        extractor.resolve(EMBED_URL, {
            signal: controller.signal,
        }),
        { code: "RESOLVER_ABORTED" }
    );
});
