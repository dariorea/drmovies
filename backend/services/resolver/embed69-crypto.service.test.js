import test from "node:test";
import assert from "node:assert/strict";

import {
    createHash,
    createCipheriv,
} from "node:crypto";

import {
    decryptEmbed69Link,
} from "./embed69-crypto.service.js";

const challenge = "ff2898d4847afd39a2b4bef7fd23cc1e";
const salt = "6d07665b9850a0db";
const iv = Buffer.from("00112233445566778899aabbccddeeff", "hex");

function encryptFixture(value, currentChallenge = challenge) {
    const key = createHash("sha256")
        .update(currentChallenge + salt, "utf8")
        .digest();

    const cipher = createCipheriv("aes-256-cbc", key, iv);

    const encrypted = Buffer.concat([
        cipher.update(value, "utf8"),
        cipher.final(),
    ]);

    return Buffer.concat([iv, encrypted]).toString("base64");
}

test("Embed69 crypto", async (t) => {
    await t.test("descifra un enlace AES-256-CBC", () => {
        const expected = "https://morencius.com/embed/example123";
        const encrypted = encryptFixture(expected);

        assert.equal(
            decryptEmbed69Link(encrypted, { challenge, salt }),
            expected,
        );
    });

    await t.test("elimina backticks y espacios exteriores", () => {
        const expected = "`https://example.com/video`";
        const encrypted = encryptFixture(expected);

        assert.equal(
            decryptEmbed69Link(encrypted, { challenge, salt }),
            "https://example.com/video",
        );
    });

    await t.test("rechaza un challenge inválido", () => {
        const encrypted = encryptFixture("https://example.com");

        assert.throws(
            () => decryptEmbed69Link(encrypted, {
                challenge: "invalid",
                salt,
            }),
            /Challenge de Embed69 inválido/,
        );
    });

    await t.test("rechaza un salt inválido", () => {
        const encrypted = encryptFixture("https://example.com");

        assert.throws(
            () => decryptEmbed69Link(encrypted, {
                challenge,
                salt: "invalid",
            }),
            /Salt de Embed69 inválido/,
        );
    });

    await t.test("rechaza un contenido Base64 inválido", () => {
        assert.throws(
            () => decryptEmbed69Link("no es base64", {
                challenge,
                salt,
            }),
            /Enlace cifrado de Embed69 inválido/,
        );
    });

    await t.test("detecta una clave incorrecta", () => {
        const encrypted = encryptFixture("https://example.com");

        assert.throws(
            () => decryptEmbed69Link(encrypted, {
                challenge: "00000000000000000000000000000000",
                salt,
            }),
            { code: "EMBED69_DECRYPT_FAILED" },
        );
    });
});
