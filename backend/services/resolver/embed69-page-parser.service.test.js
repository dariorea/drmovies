import test from "node:test";
import assert from "node:assert/strict";
import {
    createHash,
    createCipheriv,
} from "node:crypto";

import {
    parseEmbed69Page,
} from "./embed69-page-parser.service.js";

const challenge = "ff2898d4847afd39a2b4bef7fd23cc1e";
const salt = "6d07665b9850a0db";
const iv = Buffer.from("00112233445566778899aabbccddeeff", "hex");

function encryptLink(value) {
    const key = createHash("sha256")
        .update(challenge + salt, "utf8")
        .digest();

    const cipher = createCipheriv("aes-256-cbc", key, iv);

    const encrypted = Buffer.concat([
        cipher.update(value, "utf8"),
        cipher.final(),
    ]);

    return Buffer.concat([iv, encrypted]).toString("base64");
}

function createHtml(dataLink) {
    return `
        <script>
            let dataLink = ${JSON.stringify(dataLink)};
            const LINK_CHALLENGE = '${challenge}';
            const LINK_SALT = '${salt}';
        </script>
    `;
}

test("Embed69 page parser", async (t) => {
    await t.test("extrae y descifra VidHide y StreamWish", () => {
        const dataLink = [{
            file_id: 123,
            video_language: "LAT",
            sortedEmbeds: [
                {
                    servername: "vidhide",
                    type: "video",
                    link: encryptLink(
                        "https://morencius.com/embed/example123",
                    ),
                },
                {
                    servername: "streamwish",
                    type: "video",
                    link: encryptLink(
                        "https://playerwish.com/e/example456",
                    ),
                },
            ],
        }];

        const result = parseEmbed69Page(createHtml(dataLink));

        assert.equal(result.embeds.length, 2);

        assert.deepEqual(result.embeds[0], {
            url: "https://morencius.com/embed/example123",
            server: "vidhide",
            language: "Latino",
        });

        assert.deepEqual(result.embeds[1], {
            url: "https://playerwish.com/e/example456",
            server: "streamwish",
            language: "Latino",
        });

        assert.equal(result.challenge, challenge);
        assert.equal(result.salt, salt);
    });

    await t.test("ignora descargas y servidores no soportados", () => {
        const dataLink = [{
            video_language: "ESP",
            sortedEmbeds: [
                {
                    servername: "voe",
                    type: "video",
                    link: encryptLink("https://example.com/video"),
                },
                {
                    servername: "vidhide",
                    type: "download",
                    link: encryptLink(
                        "https://morencius.com/embed/download123",
                    ),
                },
            ],
        }];

        const result = parseEmbed69Page(createHtml(dataLink));

        assert.deepEqual(result.embeds, []);
    });

    await t.test("normaliza los idiomas conocidos", () => {
        const dataLink = [
            {
                video_language: "LAT",
                sortedEmbeds: [{
                    servername: "vidhide",
                    type: "video",
                    link: encryptLink(
                        "https://morencius.com/embed/lat123",
                    ),
                }],
            },
            {
                video_language: "ESP",
                sortedEmbeds: [{
                    servername: "vidhide",
                    type: "video",
                    link: encryptLink(
                        "https://morencius.com/embed/esp123",
                    ),
                }],
            },
            {
                video_language: "SUB",
                sortedEmbeds: [{
                    servername: "vidhide",
                    type: "video",
                    link: encryptLink(
                        "https://morencius.com/embed/sub123",
                    ),
                }],
            },
        ];

        const result = parseEmbed69Page(createHtml(dataLink));

        assert.deepEqual(
            result.embeds.map((embed) => embed.language),
            ["Latino", "Castellano", "Subtitulado"],
        );
    });

    await t.test("rechaza HTML vacío", () => {
        assert.throws(
            () => parseEmbed69Page(""),
            /HTML de Embed69 vacío/,
        );
    });

    await t.test("rechaza HTML sin las claves", () => {
        assert.throws(
            () => parseEmbed69Page(
                "<script>let dataLink = [];</script>",
            ),
            /No se encontraron las claves/,
        );
    });

    await t.test("rechaza dataLink con JSON incompleto", () => {
        const html = `
            <script>
                const LINK_CHALLENGE = '${challenge}';
                const LINK_SALT = '${salt}';
                let dataLink = [{"video_language":"LAT";
            </script>
        `;

        assert.throws(
            () => parseEmbed69Page(html),
        );
    });
});
