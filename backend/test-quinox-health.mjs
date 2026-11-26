
import { quinoxPlugin } from "./plugins/providers/quinox.plugin.js";

import {
    getOrCreateSource,
} from "./services/sources/source-store.service.js";

import {
    checkSourceHealth,
} from "./services/sources/source-health.service.js";

const tmdbId = process.argv[2] || "969681";

const controller = new AbortController();

const timeout = setTimeout(() => {
    controller.abort();
    console.log("\nTiempo máximo de descubrimiento alcanzado.");
}, 35000);

function getHostname(url) {
    try {
        return new URL(url).hostname;
    } catch {
        return "URL inválida";
    }
}

async function main() {
    console.log("====================================");
    console.log(" PRUEBA QUINOX + SOURCE HEALTH");
    console.log("====================================");
    console.log("TMDB ID:", tmdbId);

    const start = Date.now();

    try {
        console.log("\n1. Descubriendo fuentes...");

        const sources = await quinoxPlugin.searchMovie({
            tmdbId,
            signal: controller.signal,
        });

        clearTimeout(timeout);

        console.log("Fuentes encontradas:", sources.length);

        if (!sources.length) {
            console.log("No hay fuentes para validar.");
            return;
        }

        console.log("\n2. Guardando fuentes...");

        const storedSources = sources.map(source => {
            const result = getOrCreateSource({
                ...source,
                tmdbId: String(tmdbId),
                pluginId: quinoxPlugin.id,
                pluginName: quinoxPlugin.name,
                status: source.requiresProxy
                    ? "proxy_required"
                    : "unverified",
            });

            return {
                id: result.id,
                source: result.source,
                reused: result.reused,
            };
        });

        console.log("Fuentes almacenadas:", storedSources.length);

        console.log("\n3. Comprobando disponibilidad...\n");

        const results = await Promise.all(
            storedSources.map(async (stored, index) => {
                const result = await checkSourceHealth(stored.id);

                return {
                    index: index + 1,
                    hostname: getHostname(stored.source.url),
                    quality: stored.source.quality,
                    language: stored.source.language,
                    format: stored.source.format,
                    reused: stored.reused,
                    ...result,
                };
            })
        );

        for (const result of results) {
            console.log(`FUENTE ${result.index}`);
            console.log("Servidor:", result.hostname);
            console.log("Calidad:", result.quality);
            console.log("Idioma:", result.language);
            console.log("Formato declarado:", result.format);
            console.log("Reutilizada:", result.reused);
            console.log("Estado:", result.status);
            console.log(
                "Formato detectado:",
                result.detectedFormat || "No detectado"
            );
            console.log(
                "HTTP:",
                result.httpStatus ?? "Sin respuesta"
            );
            console.log(
                "Error:",
                result.error || "Ninguno"
            );
            console.log("------------------------------------");
        }

        const available = results.filter(
            result => result.status === "available"
        ).length;

        const unavailable = results.filter(
            result => result.status === "unavailable"
        ).length;

        const proxyRequired = results.filter(
            result => result.status === "proxy_required"
        ).length;

        console.log("\n========== RESUMEN ==========");
        console.log("Total:", results.length);
        console.log("Disponibles:", available);
        console.log("No disponibles:", unavailable);
        console.log("Requieren proxy:", proxyRequired);
        console.log(
            "Tiempo total:",
            ((Date.now() - start) / 1000).toFixed(2),
            "segundos"
        );
    } catch (error) {
        console.error("\nError durante la prueba:", error.message);
    }
}

main();
