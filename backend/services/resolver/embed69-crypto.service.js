import {
    createHash,
    createDecipheriv,
} from "node:crypto";

function deriveKey(challenge, salt) {
    if (
        typeof challenge !== "string" ||
        !/^[a-f0-9]{32}$/i.test(challenge)
    ) {
        throw new Error("Challenge de Embed69 inválido");
    }

    if (
        typeof salt !== "string" ||
        !/^[a-f0-9]{16}$/i.test(salt)
    ) {
        throw new Error("Salt de Embed69 inválido");
    }

    return createHash("sha256")
        .update(challenge + salt, "utf8")
        .digest();
}

export function decryptEmbed69Link(
    encryptedLink,
    { challenge, salt } = {},
) {
    if (
        typeof encryptedLink !== "string" ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(encryptedLink) ||
        encryptedLink.length % 4 !== 0
    ) {
        throw new Error("Enlace cifrado de Embed69 inválido");
    }

    const key = deriveKey(challenge, salt);
    const payload = Buffer.from(encryptedLink, "base64");

    if (
        payload.length <= 16 ||
        (payload.length - 16) % 16 !== 0
    ) {
        throw new Error("Contenido cifrado de Embed69 inválido");
    }

    const iv = payload.subarray(0, 16);
    const ciphertext = payload.subarray(16);

    try {
        const decipher = createDecipheriv(
            "aes-256-cbc",
            key,
            iv,
        );

        const plaintext = Buffer.concat([
            decipher.update(ciphertext),
            decipher.final(),
        ]).toString("utf8");

        return plaintext
            .trim()
            .replace(/^`+|`+$/g, "")
            .trim();
    } catch {
        const error = new Error(
            "No se pudo descifrar el enlace de Embed69",
        );
        error.code = "EMBED69_DECRYPT_FAILED";
        throw error;
    }
}
