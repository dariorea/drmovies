
import test from "node:test";
import assert from "node:assert/strict";

import {
    streamwishInternals,
} from "./streamwish.extractor.js";

const {
    idOf,
    candidates,
    extractPackedScript,
    playerLinks,
    inFamily,
    probeMasters,
    tryPage,
    resolve,
} = streamwishInternals;

test("streamwish extractor helpers", async (t) => {
    await t.test("idOf extrae el ID del embed", () => {
        assert.equal(
            idOf("https://streamwish.to/e/abc123"),
            "abc123",
        );

        assert.equal(
            idOf("https://streamwish.to/e/abc123.html"),
            "abc123",
        );

        assert.equal(
            idOf("https://streamwish.to/e/abc123/"),
            "abc123",
        );

        assert.equal(idOf("not-a-url"), null);
    });

    await t.test("candidates genera mirrors de StreamWish", () => {
        const result = candidates(
            "https://streamwish.to/e/abc123",
        );

        assert.ok(result.length > 0);
        assert.ok(result.length <= 4);

        assert.ok(
            result.includes("https://streamwish.to/e/abc123"),
        );

        assert.ok(
            result.every((url) => {
                const parsed = new URL(url);

                return (
                    parsed.protocol === "https:" &&
                    parsed.pathname.endsWith("/e/abc123")
                );
            }),
        );
    });

    await t.test("candidates genera mirrors de VidHide", () => {
        const result = candidates(
            "https://vidhide.com/v/xyz789",
        );

        assert.ok(result.length > 0);
        assert.ok(result.length <= 4);

        assert.ok(
            result.includes("https://vidhide.com/v/xyz789"),
        );

        assert.ok(
            result.every((url) => {
                const parsed = new URL(url);

                return (
                    parsed.protocol === "https:" &&
                    parsed.pathname.endsWith("/v/xyz789")
                );
            }),
        );
    });

    await t.test("extractPackedScript encuentra código P.A.C.K.E.R.", () => {
        const html = `
            <html>
                <body>
                    <script>
                        console.log("normal");
                    </script>

                    <script type="text/javascript">
                        eval(function(p,a,c,k,e,d){
                            return p;
                        }("0",62,1,"x".split("|"),0,{}))
                    </script>
                </body>
            </html>
        `;

        const result = extractPackedScript(html);

        assert.ok(result);
        assert.match(result, /eval\s*\(/);
        assert.match(result, /function\s*\(/);
    });

    await t.test("extractPackedScript devuelve null si no encuentra un packer", () => {
        const html = `
            <html>
                <script>
                    console.log("sin packer");
                </script>
            </html>
        `;

        assert.equal(extractPackedScript(html), null);
    });

    await t.test("playerLinks extrae enlaces HLS", () => {
        const html = `
            var player = {
                hls4: "https:\\/\\/cdn.example.com\\/video.m3u8",
                hls3: "https://cdn.example.com/video.m3u8",
                hls2: "https://cdn.example.com/backup.m3u8"
            };
        `;

        const result = playerLinks(html);

        assert.ok(result.length >= 1);

        assert.ok(
            result.every((url) => url.startsWith("https://")),
        );

        assert.ok(
            result.some((url) =>
                url.includes("video.m3u8"),
            ),
        );

        assert.ok(
            result.some((url) =>
                url.includes("backup.m3u8"),
            ),
        );
    });

    await t.test("playerLinks ignora enlaces HTTP", () => {
        const html = `
            var player = {
                hls4: "http://cdn.example.com/video.m3u8"
            };
        `;

        const result = playerLinks(html);

        assert.equal(result.length, 0);
    });

    await t.test("inFamily acepta mirrors exactos", () => {
        assert.equal(
            inFamily("https://vibuxer.com/e/abc123"),
            true,
        );

        assert.equal(
            inFamily("https://iplayerhls.com/e/abc123"),
            true,
        );
    });

    await t.test("inFamily rechaza dominios parecidos", () => {
        assert.equal(
            inFamily("https://evilstreamwish.com/e/abc123"),
            false,
        );

        assert.equal(
            inFamily("https://vibuxer.com.evil.test/e/abc123"),
            false,
        );

        assert.equal(
            inFamily("https://fake-vibuxer.com/e/abc123"),
            false,
        );
    });

    await t.test("inFamily acepta el dominio original exacto", () => {
        assert.equal(
            inFamily(
                "https://streamwish.to/e/abc123",
                "streamwish.to",
            ),
            true,
        );

        assert.equal(
            inFamily(
                "https://evilstreamwish.com/e/abc123",
                "streamwish.to",
            ),
            false,
        );
    });
});

test("probeMasters clasifica respuestas HTTP", async (t) => {
    const urls = [
        "https://cdn.example.com/one.m3u8",
        "https://cdn.example.com/two.m3u8",
    ];

    await t.test("todos los servidores rechazan la petición", async () => {
        const result = await probeMasters(
            urls,
            "https://vidhide.com/embed/test",
            undefined,
            async () => ({
                statusCode: 403,
                body: "",
            }),
        );

        assert.equal(result.refused, true);
        assert.equal(result.failing, false);
        assert.equal(result.hasWorking, false);
    });

    await t.test("distingue errores temporales 5xx", async () => {
        const result = await probeMasters(
            urls,
            "https://vidhide.com/embed/test",
            undefined,
            async () => ({
                statusCode: 503,
                body: "",
            }),
        );

        assert.equal(result.refused, true);
        assert.equal(result.failing, true);
        assert.equal(result.hasWorking, false);
    });

    await t.test("detecta errores temporales mezclados con rechazos", async () => {
        let calls = 0;

        const result = await probeMasters(
            urls,
            "https://vidhide.com/embed/test",
            undefined,
            async () => {
                calls++;

                return {
                    statusCode: calls === 1 ? 403 : 503,
                    body: "",
                };
            },
        );

        assert.equal(result.refused, true);
        assert.equal(result.failing, true);
        assert.equal(result.hasWorking, false);
    });

    await t.test("reconoce una playlist HLS con segmentos reales", async () => {
        const playlistUrl = "https://cdn.example.com/master.m3u8";

        const request = async () => ({
            statusCode: 200,
            body: [
                "#EXTM3U",
                "#EXT-X-VERSION:3",
                "#EXT-X-TARGETDURATION:10",
                "#EXTINF:10.0,",
                "https://cdn.example.com/segment-001",
                "#EXT-X-ENDLIST",
            ].join("\n"),
            headers: {},
        });

        const result = await probeMasters(
            [playlistUrl],
            "https://streamwish.to/e/test123",
            undefined,
            request,
        );

        assert.equal(result.hasWorking, true);
    });

    await t.test("rechaza una playlist formada únicamente por imágenes publicitarias de TikTok", async () => {
        const playlistUrl = "https://vibuxer.com/stream/test/index.m3u8";

        const request = async () => ({
            statusCode: 200,
            body: [
                "#EXTM3U",
                "#EXT-X-VERSION:3",
                "#EXT-X-TARGETDURATION:15",
                "#EXTINF:15.0,",
                "https://p19-ad-site-sign-sg.tiktokcdn.com/ad-site-test.image",
                "#EXTINF:15.0,",
                "https://p16-ad-site-sign-sg.tiktokcdn.com/ad-site-test.image",
                "#EXT-X-ENDLIST",
            ].join("\n"),
            headers: {},
        });

        const result = await probeMasters(
            [playlistUrl],
            "https://streamwish.to/e/test123",
            undefined,
            request,
        );

        assert.equal(result.hasWorking, false);
    });

    await t.test("reconoce un master HLS con una variante reproducible", async () => {
        const playlistUrl = "https://cdn.example.com/master.m3u8";

        const request = async () => ({
            statusCode: 200,
            body: [
                "#EXTM3U",
                "#EXT-X-VERSION:3",
                "#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720",
                "https://cdn.example.com/720p/index.m3u8",
            ].join("\n"),
            headers: {},
        });

        const result = await probeMasters(
            [playlistUrl],
            "https://streamwish.to/e/test123",
            undefined,
            request,
        );

        assert.equal(result.hasWorking, true);
    });
});

test("tryPage clasifica embeds y playlists", async (t) => {
    const embedUrl = "https://streamwish.to/e/test123";
    const playlistUrl = "https://cdn.example.com/master.m3u8";

    const html = `
        <html>
            <script>
                eval(function(p,a,c,k,e,d){
                    return p;
                }("0",62,1,"x".split("|"),0,{}))
            </script>
        </html>
    `;

    const unpacker = () => `
        var player = {
            hls4: "${playlistUrl}"
        };
    `;

    function createRequest(embedStatus, playlistStatus) {
        return async (url) => {
            if (url === embedUrl) {
                return {
                    statusCode: embedStatus,
                    body: html,
                    headers: {},
                };
            }

            return {
                statusCode: playlistStatus,
                body: playlistStatus === 200
                ? [
                    "#EXTM3U",
                    "#EXT-X-VERSION:3",
                    "#EXT-X-TARGETDURATION:10",
                    "#EXTINF:10.0,",
                    "https://cdn.example.com/segment-001",
                    "#EXT-X-ENDLIST",
                ].join("\n")
                : "",
                headers: {},
            };
        };
    }

    await t.test("embed rechazado devuelve blocked", async () => {
        const result = await tryPage(
            embedUrl,
            undefined,
            createRequest(403, 200),
            unpacker,
        );

        assert.equal(result, "blocked");
    });

    await t.test("error temporal del embed devuelve failing", async () => {
        const result = await tryPage(
            embedUrl,
            undefined,
            createRequest(503, 200),
            unpacker,
        );

        assert.equal(result, "failing");
    });

    await t.test("playlist rechazada devuelve broken", async () => {
        const result = await tryPage(
            embedUrl,
            undefined,
            createRequest(200, 403),
            unpacker,
        );

        assert.equal(result, "broken");
    });

    await t.test("error temporal de playlist devuelve failing", async () => {
        const result = await tryPage(
            embedUrl,
            undefined,
            createRequest(200, 503),
            unpacker,
        );

        assert.equal(result, "failing");
    });

    await t.test("playlist válida devuelve streams HLS", async () => {
        const result = await tryPage(
            embedUrl,
            undefined,
            createRequest(200, 200),
            unpacker,
        );

        assert.equal(result.streams.length, 1);
        assert.equal(result.streams[0].url, playlistUrl);
        assert.equal(result.streams[0].kind, "hls");
        assert.equal(result.streams[0].server, "streamwish");
        assert.equal(
            result.streams[0].referer,
            embedUrl,
        );
    });
});

test("resolve continúa probando mirrors y clasifica el resultado final", async (t) => {
    const embedUrl = "https://streamwish.to/e/test123";
    const playlistUrl = "https://cdn.example.com/master.m3u8";

    const html = `
        <script>
            eval(function(p,a,c,k,e,d){
                return p;
            }("0",62,1,"x".split("|"),0,{}))
        </script>
    `;

    const unpacker = () => `
        var player = {
            hls4: "${playlistUrl}"
        };
    `;

    const pages = candidates(embedUrl);

    function createRequest(failedPages = new Map()) {
        return async (url) => {
            const status = failedPages.get(url);

            if (status) {
                return {
                    statusCode: status,
                    body: "",
                    headers: {},
                };
            }

            if (url === playlistUrl) {
                return {
                    statusCode: 200,
                    body: [
                        "#EXTM3U",
                        "#EXT-X-VERSION:3",
                        "#EXT-X-TARGETDURATION:10",
                        "#EXTINF:10.0,",
                        "https://cdn.example.com/segment-001",
                        "#EXT-X-ENDLIST",
                    ].join("\n"),
                    headers: {},
                };
            }

            return {
                statusCode: 200,
                body: html,
                headers: {},
            };
        };
    }

    await t.test("continúa después de un mirror con error temporal", async () => {
        const failed = new Map([[pages[0], 503]]);

        const result = await resolve(embedUrl, {
            request: createRequest(failed),
            unpacker,
        });

        assert.equal(result.error, undefined);
        assert.ok(result.streams.length > 0);
    });

    await t.test("continúa después de un mirror con playlist rechazada", async () => {
        const failed = new Map([[pages[0], 403]]);

        const result = await resolve(embedUrl, {
            request: createRequest(failed),
            unpacker,
        });

        assert.equal(result.error, undefined);
        assert.ok(result.streams.length > 0);
    });

    await t.test("clasifica todos los mirrors con error temporal", async () => {
        const failed = new Map(
            pages.map((page) => [page, 503]),
        );

        const result = await resolve(embedUrl, {
            request: createRequest(failed),
            unpacker,
        });

        assert.equal(result.error, "unavailable");
        assert.deepEqual(result.streams, []);
    });

    await t.test("clasifica todos los mirrors bloqueados", async () => {
        const failed = new Map(
            pages.map((page) => [page, 403]),
        );

        const result = await resolve(embedUrl, {
            request: createRequest(failed),
            unpacker,
        });

        assert.equal(result.error, "needs_browser");
        assert.deepEqual(result.streams, []);
    });
});

test("resolve clasifica embeds eliminados e indeterminados", async (t) => {
    const embedUrl = "https://streamwish.to/e/test123";
    const pages = candidates(embedUrl);

    async function requestWithBody(body) {
        return async () => ({
            statusCode: 200,
            body,
            headers: {},
        });
    }

    await t.test("todos los mirrors eliminados devuelven dead", async () => {
        const request = await requestWithBody("File was deleted");

        const result = await resolve(embedUrl, { request });

        assert.equal(result.error, "dead");
        assert.deepEqual(result.streams, []);
    });

    await t.test("página temporalmente no disponible no devuelve dead", async () => {
        const request = await requestWithBody(
            "This video is temporarily not available",
        );

        const result = await resolve(embedUrl, { request });

        assert.equal(result.error, "unavailable");
        assert.deepEqual(result.streams, []);
    });

    await t.test("página desconocida devuelve unavailable", async () => {
        const request = await requestWithBody(
            "<html><body>Unexpected player response</body></html>",
        );

        const result = await resolve(embedUrl, { request });

        assert.equal(result.error, "unavailable");
        assert.deepEqual(result.streams, []);
    });
});