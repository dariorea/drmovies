import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
    vimeosExtractor,
    vimeosInternals,
} from "./vimeos.extractor.js";

const EMBED =
    "https://vimeos.net/embed-n1heuxm4500w.html";

const MANIFEST =
    "https://p2.vimeos.zip/hls2/03/00000/weekvmysb61d_,n,h,.urlset/master.m3u8?t=token&s=signature&e=43200&v=123&srv=s10&i=0.0&sp=0&r=e";

const UNPACKED = `
var jws = {
    sources: [{
        file: "${MANIFEST}"
    }]
};
`;

function mockRequest(responses) {
    const calls = [];

    const request = async (url, options) => {
        calls.push({ url, options });

        const response = responses[url];

        if (!response) {
            throw new Error("Unexpected request: " + url);
        }

        return response;
    };

    request.calls = calls;

    return request;
}

describe("vimeos.extractor", () => {
    it("reconoce únicamente embeds válidos", () => {
        assert.equal(vimeosExtractor.match(EMBED), true);

        assert.equal(
            vimeosExtractor.match(
                "https://vimeos.net/otro-video.html"
            ),
            false
        );

        assert.equal(
            vimeosExtractor.match(
                "https://fake-vimeos.net/embed-123.html"
            ),
            false
        );

        assert.equal(
            vimeosExtractor.match(
                "http://vimeos.net/embed-123.html"
            ),
            false
        );
    });

    it("extrae el manifiesto HLS firmado", () => {
        assert.equal(
            vimeosInternals.extractManifestUrl(UNPACKED),
            MANIFEST
        );
    });

    it("acepta el CDN alternativo p3.vimeos.zip", () => {
        const alternate = UNPACKED.replace(
            "p2.vimeos.zip",
            "p3.vimeos.zip"
        );
    
        assert.equal(
            vimeosInternals.extractManifestUrl(alternate),
            MANIFEST.replace("p2.vimeos.zip", "p3.vimeos.zip")
        );
    });
    
    it("rechaza dominios que imitan los CDN de Vimeos", () => {
        const malicious = UNPACKED.replace(
            "p2.vimeos.zip",
            "p3.vimeos.zip.evil.example"
        );
    
        assert.equal(
            vimeosInternals.extractManifestUrl(malicious),
            null
        );
    });
    
    it("rechaza manifiestos de otros dominios", () => {
        const malicious = UNPACKED.replace(
            "p2.vimeos.zip",
            "evil.example"
        );

        assert.equal(
            vimeosInternals.extractManifestUrl(malicious),
            null
        );
    });
    it("detecta una página de desafío de acceso de Vimeos", () => {
        const challenge = `
            <html>
                <form id="playback" action="/embed-test.html">
                    <input type="hidden" name="pg_challenge" value="challenge">
                    <input type="hidden" name="pg_credential" value="credential">
                    <input type="hidden" name="pg_context" value="context">
                </form>
            </html>
        `;

        assert.equal(
            vimeosInternals.isAccessChallenge(challenge),
            true
        );
    });

    it("no confunde una página normal con un desafío", () => {
        const normalPage = `
            <html>
                <script>
                    var player = {};
                </script>
            </html>
        `;

        assert.equal(
            vimeosInternals.isAccessChallenge(normalPage),
            false
        );
    });

    it("devuelve challenge_required cuando Vimeos exige un desafío", async () => {
        const challenge = `
            <html>
                <form id="playback" action="/embed-test.html">
                    <input type="hidden" name="pg_challenge" value="challenge">
                    <input type="hidden" name="pg_credential" value="credential">
                    <input type="hidden" name="pg_context" value="context">
                </form>
            </html>
        `;

        const request = mockRequest({
            [EMBED]: {
                statusCode: 200,
                url: EMBED,
                body: challenge,
            },
        });

        const result = await vimeosExtractor.resolve(EMBED, {
            request,
        });

        assert.equal(result.error, "challenge_required");
        assert.equal(result.streams.length, 0);
        assert.equal(request.calls.length, 1);
    });

    it("resuelve un embed y devuelve HLS con headers", async () => {
        const request = mockRequest({
            [EMBED]: {
                statusCode: 200,
                url: EMBED,
                body: `
                    <html>
                    <script>
                    eval(function(p,a,c,k,e,d){return p}
                    ('0',10,1,'hello'.split('|'),0,{}))
                    </script>
                    </html>
                `,
            },

            [MANIFEST]: {
                statusCode: 200,
                url: MANIFEST,
                body: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nvideo.m3u8",
            },
        });

        const result = await vimeosExtractor.resolve(EMBED, {
            request,
            unpacker: () => UNPACKED,
        });

        assert.equal(result.error, undefined);
        assert.equal(result.streams.length, 1);

        assert.equal(result.streams[0].url, MANIFEST);
        assert.equal(result.streams[0].kind, "hls");
        assert.equal(result.streams[0].server, "vimeos");
        assert.equal(result.streams[0].referer, EMBED);

        assert.deepEqual(result.streams[0].headers, [
            {
                name: "Origin",
                value: "https://vimeos.net",
            },
        ]);

        assert.equal(request.calls.length, 2);
    });

    it("rechaza una respuesta que no contiene un manifiesto HLS", async () => {
        const request = mockRequest({
            [EMBED]: {
                statusCode: 200,
                url: EMBED,
                body: `
                    <script>
                    eval(function(p,a,c,k,e,d){return p}
                    ('0',10,1,'hello'.split('|'),0,{}))
                    </script>
                `,
            },

            [MANIFEST]: {
                statusCode: 200,
                url: MANIFEST,
                body: "<html>Not a manifest</html>",
            },
        });

        const result = await vimeosExtractor.resolve(EMBED, {
            request,
            unpacker: () => UNPACKED,
        });

        assert.equal(result.error, "invalid_manifest");
        assert.equal(result.streams.length, 0);
    });

    it("rechaza una URL de embed inválida", async () => {
        const result = await vimeosExtractor.resolve(
            "https://evil.example/embed-123.html"
        );

        assert.equal(result.error, "invalid_url");
        assert.equal(result.streams.length, 0);
    });
});
