import {
    decryptEmbed69Link,
} from "./embed69-crypto.service.js";

import {
    streamwishExtractor,
} from "./extractors/streamwish.extractor.js";

const SUPPORTED_SERVERS = new Set([
    "vidhide",
    "streamwish",
]);

const LANGUAGES = {
    LAT: "Latino",
    ESP: "Castellano",
    SUB: "Subtitulado",
};

function extractDataLink(html) {
    const assignment = /\b(?:let|var|const)\s+dataLink\s*=\s*/.exec(html);

    if (!assignment) {
        throw new Error("No se encontró dataLink en Embed69");
    }

    const start = assignment.index + assignment[0].length;

    if (html[start] !== "[") {
        throw new Error("El formato de dataLink no es válido");
    }

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < html.length; i++) {
        const char = html[i];

        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (char === "\\") {
                escaped = true;
            } else if (char === '"') {
                inString = false;
            }

            continue;
        }

        if (char === '"') {
            inString = true;
        } else if (char === "[") {
            depth++;
        } else if (char === "]") {
            depth--;

            if (depth === 0) {
                return JSON.parse(html.slice(start, i + 1));
            }
        }
    }

    throw new Error("El array dataLink está incompleto");
}

function extractKey(html, name) {
    const expression = new RegExp(
        `\\bconst\\s+${name}\\s*=\\s*(['"])([a-f0-9]+)\\1`,
        "i",
    );

    const match = expression.exec(html);

    return match?.[2] ?? null;
}

function normalizeLanguage(value) {
    const language = String(value || "").toUpperCase();

    return LANGUAGES[language] ?? "Desconocido";
}

function normalizeEmbedUrl(value) {
    let url;

    try {
        url = new URL(value);
    } catch {
        return null;
    }

    if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.port
    ) {
        return null;
    }

    const normalized = url.toString();

    if (!streamwishExtractor.match(normalized)) {
        return null;
    }

    return normalized;
}

export function parseEmbed69Page(html) {
    if (typeof html !== "string" || !html.trim()) {
        throw new Error("HTML de Embed69 vacío o inválido");
    }

    const challenge = extractKey(html, "LINK_CHALLENGE");
    const salt = extractKey(html, "LINK_SALT");

    if (!challenge || !salt) {
        throw new Error("No se encontraron las claves de Embed69");
    }

    const dataLink = extractDataLink(html);

    if (!Array.isArray(dataLink)) {
        throw new Error("dataLink no contiene un array");
    }

    const embeds = [];

    for (const file of dataLink) {
        if (!file || !Array.isArray(file.sortedEmbeds)) {
            continue;
        }

        const language = normalizeLanguage(file.video_language);

        for (const entry of file.sortedEmbeds) {
            if (
                !entry ||
                entry.type !== "video" ||
                typeof entry.link !== "string"
            ) {
                continue;
            }

            const server = String(
                entry.servername || "",
            ).toLowerCase();

            if (!SUPPORTED_SERVERS.has(server)) {
                continue;
            }

            try {
                const decrypted = decryptEmbed69Link(
                    entry.link,
                    { challenge, salt },
                );

                const url = normalizeEmbedUrl(decrypted);

                if (!url) {
                    continue;
                }

                embeds.push({
                    url,
                    server,
                    language,
                });
            } catch {
                // Una entrada inválida no debe impedir procesar las demás.
            }
        }
    }

    return {
        embeds,
        challenge,
        salt,
    };
}
