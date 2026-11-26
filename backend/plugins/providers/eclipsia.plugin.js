
const ENC_API = "https://enc-dec.app/api/enc-vidlink";
const VIDLINK_API = "https://vidlink.pro/api/b/movie";

const REQUEST_HEADERS = {
    "User-Agent": "Mozilla/5.0",
    "Referer": "https://vidlink.pro/",
};

async function fetchJson(url, signal) {
    const response = await fetch(url, {
        method: "GET",
        headers: REQUEST_HEADERS,
        signal,
        redirect: "error",
    });

    if (!response.ok) {
        throw new Error(`HTTP_${response.status}`);
    }

    return response.json();
}

export const eclipsiaPlugin = {
    id: "eclipsia",
    name: "Eclipsia",
    version: "0.4.3",
    enabled: true,

    timeoutMs: 15000,

    async searchMovie({ tmdbId, signal }) {
        if (signal?.aborted) {
            throw new Error("Búsqueda cancelada");
        }

        const normalizedId = String(tmdbId);

        if (!/^\d+$/.test(normalizedId)) {
            throw new Error("INVALID_TMDB_ID");
        }

        // 1. Obtener el identificador de Vidlink.
        const encryptedUrl = new URL(ENC_API);
        encryptedUrl.searchParams.set("text", normalizedId);

        const encryptedData = await fetchJson(
            encryptedUrl.toString(),
            signal
        );

        if (
            typeof encryptedData.result !== "string" ||
            !encryptedData.result
        ) {
            throw new Error("ECLIPSIA_ENCRYPTION_FAILED");
        }

        if (signal?.aborted) {
            throw new Error("Búsqueda cancelada");
        }

        // 2. Consultar las fuentes de Vidlink.
        const vidlinkUrl =
            `${VIDLINK_API}/${encodeURIComponent(encryptedData.result)}`;

        const data = await fetchJson(vidlinkUrl, signal);

        if (signal?.aborted) {
            throw new Error("Búsqueda cancelada");
        }

        const stream = data.stream;

        if (!stream || typeof stream !== "object") {
            throw new Error("ECLIPSIA_STREAM_NOT_FOUND");
        }

        const qualities = stream.qualities ?? {};

        const sources = [];

        // 3. Normalizar las calidades encontradas.
        for (const [quality, item] of Object.entries(qualities)) {
            if (
                !item ||
                typeof item.url !== "string" ||
                !item.url.trim() ||
                !/^\d{3,4}$/.test(quality)
            ) {
                continue;
            }
            console.log("[ECLIPSIA] Fuente encontrada:", {
                quality,
                host: (() => {
                    try {
                        return new URL(item.url).hostname;
                    } catch {
                        return "URL inválida";
                    }
                })(),
                requiresProxy: item.requiresProxy,
                deliveryType: stream.deliveryType,
                ttl: stream.TTL,
            });

            sources.push({
                url: item.url.trim(),
                quality: `${quality}p`,
                language: "Desconocido",
                format: "mp4",
                provider: "Eclipsia",

                headers:
                    item.headers &&
                    typeof item.headers === "object" &&
                    !Array.isArray(item.headers)
                        ? item.headers
                        : {},

                requiresProxy: item.requiresProxy === true,
                deliveryType: stream.deliveryType ?? null,
                ttl: stream.TTL ?? null,
            });
        }

        return sources;
    },
};
