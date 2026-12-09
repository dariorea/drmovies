import { createCipheriv, createDecipheriv } from "node:crypto";
import { requestText } from "./resolver-client.service.js";

const UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

const KEY_CHARS = [
    "𝕊", "𝔼", "𝕮", "𝚁", "𝔼", "𝚃",
    "𝓚", "𝓔", "𝓨", "𝟙", "𝟚", "𝟛",
];

const SALT_CHARS = ["🔐", "🗝️", "🔑", "🚪", "🛡️", "⚡"];
const DAY_MS = 864e5;
const MAX_PLAYLIST_BYTES = 128 * 1024;

function codePointsHex(values) {
    return values
        .map((value) => value.codePointAt(0).toString(16))
        .join("");
}

export function generateVsembedKey(now = Date.now()) {
    const day = Math.floor(now / DAY_MS);
    return (codePointsHex(KEY_CHARS) + day.toString(16))
        .slice(0, 32)
        .padEnd(32, "0");
}

export function generateVsembedIv(host) {
    const hostname = String(host || "").toLowerCase();
    const hostnameHex = Buffer.from(hostname, "utf8").toString("hex");
    return (codePointsHex(SALT_CHARS) + hostnameHex)
        .slice(0, 32)
        .padEnd(32, "0");
}

export function encryptVsembedId(id, host, now = Date.now()) {
    const cipher = createCipheriv(
        "aes-128-cbc",
        Buffer.from(generateVsembedKey(now), "hex"),
        Buffer.from(generateVsembedIv(host), "hex"),
    );

    return Buffer.concat([
        cipher.update(String(id), "utf8"),
        cipher.final(),
    ]).toString("hex");
}

export function decryptVsembedTracking(value, host, now = Date.now()) {
    if (
        typeof value !== "string" ||
        !/^(?:[a-f0-9]{32})+$/i.test(value)
    ) {
        throw new Error("Invalid VSEmbed tracking payload");
    }

    const decipher = createDecipheriv(
        "aes-128-cbc",
        Buffer.from(generateVsembedKey(now), "hex"),
        Buffer.from(generateVsembedIv(host), "hex"),
    );

    return Buffer.concat([
        decipher.update(Buffer.from(value, "hex")),
        decipher.final(),
    ]).toString("utf8");
}

function isVsembedPage(value) {
    try {
        const url = new URL(value);
        return (
            url.protocol === "https:" &&
            url.hostname.toLowerCase() === "vsembed.com" &&
            !url.username &&
            !url.password &&
            !url.port
        );
    } catch {
        return false;
    }
}



function isAllowedStreamUrl(value) {
    try {
        const url = new URL(value);

        const host = url.hostname.toLowerCase();
        const labels = host.split(".");
        
        const validHostname =
            host.length <= 253 &&
            labels.length >= 2 &&
            labels.every((label) =>
                label.length >= 1 &&
                label.length <= 63 &&
                /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
            );

        return (
            url.protocol === "https:" &&
            !url.username &&
            !url.password &&
            !url.port &&
            validHostname &&
            !/^\d+(?:\.\d+){3}$/.test(host) &&
            !host.endsWith(".localhost") &&
            !host.endsWith(".local") &&
            !host.endsWith(".internal")
        );
    } catch {
        return false;
    }
}






function hasVideoVariant(body, baseUrl) {
    if (typeof body !== "string") return false;

    const lines = body
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

    if (lines[0] !== "#EXTM3U") return false;

    for (let index = 0; index < lines.length; index += 1) {
        if (!lines[index].startsWith("#EXT-X-STREAM-INF:")) continue;

        const uri = lines.slice(index + 1).find(
            (line) => line && !line.startsWith("#"),
        );

        if (!uri) continue;

        try {
            const variant = new URL(uri, baseUrl);

            if (isAllowedStreamUrl(variant.toString())) {
                return true;
            }
        } catch {
            // Ignore malformed variant references.
        }
    }

    return false;
}


function qualityFromMaster(body) {
    const match = String(body || "").match(/RESOLUTION=\d+x(\d+)/i);
    return match ? `${match[1]}p` : "Desconocida";
}


export async function resolveVsembedPage(
    pageUrl,
    {
        signal,
        request = requestText,
        now = Date.now(),
    } = {},
) {
    let stage = "validate-page";

    const fail = (reason) => {
        console.warn("[VSEMBED DEBUG]", {
            stage,
            reason,
        });
        return null;
    };

    if (!isVsembedPage(pageUrl)) return fail("invalid-page");

    if (signal?.aborted) {
        const error = new Error("Resolución cancelada");
        error.code = "RESOLVER_ABORTED";
        throw error;
    }

    const page = new URL(pageUrl);
    const id = decodeURIComponent(
        page.pathname.split("/").filter(Boolean).pop() || "",
    );

    if (!id || id.length > 256) return fail("invalid-embed-id");

    const encryptedId = encryptVsembedId(id, page.hostname, now);
    const trackingUrl = new URL("/api/stream/tracking", page.origin);
    trackingUrl.searchParams.set("c", encryptedId);
    trackingUrl.searchParams.set("ld", "1");

    const pv = page.searchParams.get("pv");
    if (pv) trackingUrl.searchParams.set("pv", pv);

    try {
        stage = "tracking-request";

        const tracking = await request(trackingUrl.toString(), {
            timeoutMs: 5000,
            maxBytes: 16 * 1024,
            signal,
            headers: {
                "User-Agent": UA,
                Accept: "*/*",
                Referer: page.toString(),
                Origin: page.origin,
            },
        });

        if (
            tracking.statusCode < 200 ||
            tracking.statusCode >= 300
        ) {
            return fail(`tracking-http-${tracking.statusCode}`);
        }

        stage = "tracking-header";

        const encryptedPayload =
            tracking.headers?.["x-tracking"] ??
            tracking.headers?.["X-Tracking"];

        if (
            typeof encryptedPayload !== "string" ||
            !encryptedPayload
        ) {
            return fail("missing-x-tracking");
        }

        stage = "decrypt-tracking";

        const payload = JSON.parse(
            decryptVsembedTracking(
                encryptedPayload,
                page.hostname,
                now,
            ),
        );

        stage = "validate-stream-url";

        const streamUrl = payload?.stream?.hls;

if (!isAllowedStreamUrl(streamUrl)) {
    let hostname = null;

    try {
        hostname = new URL(streamUrl).hostname;
    } catch {
        // URL inválida.
    }

    console.warn("[VSEMBED DEBUG] Dominio HLS rechazado:", hostname);
    return fail("stream-url-rejected");
}

        stage = "master-playlist-request";

        const master = await request(streamUrl, {
            timeoutMs: 5000,
            maxBytes: MAX_PLAYLIST_BYTES,
            signal,
            headers: {
                "User-Agent": UA,
                Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, */*",
                Referer: page.toString(),
                Origin: page.origin,
            },
        });

        if (
            master.statusCode < 200 ||
            master.statusCode >= 300
        ) {
            return fail(`master-http-${master.statusCode}`);
        }

        stage = "validate-master-playlist";

        if (!hasVideoVariant(master.body, streamUrl)) {
            return fail("invalid-master-playlist");
        }

        console.info("[VSEMBED DEBUG]", {
            stage: "success",
            quality: qualityFromMaster(master.body),
        });

        return {
            streams: [{
                url: streamUrl,
                kind: "hls",
                quality: qualityFromMaster(master.body),
                lang: "Desconocido",
                server: "streamwish",
                referer: page.toString(),
                headers: {
                    Origin: page.origin,
                    "User-Agent": UA,
                },
            }],
        };
    } catch (error) {
        if (
            error?.code === "RESOLVER_ABORTED" ||
            signal?.aborted
        ) {
            throw error;
        }

        console.warn("[VSEMBED DEBUG]", {
            stage,
            errorName: error?.name,
            errorCode: error?.code,
        });

        return null;
    }
}

