
import { quinoxPlugin } from "./plugins/providers/quinox.plugin.js";

const tmdbId = process.argv[2] || "969681";

const controller = new AbortController();

const timeout = setTimeout(() => {
    console.log("\nTiempo máximo de prueba alcanzado.");
    controller.abort();
}, 35000);

async function main() {
    const start = Date.now();

    console.log("====================================");
    console.log(" PRUEBA DEL ADAPTADOR QUINOX");
    console.log("====================================");
    console.log("Plugin:", quinoxPlugin.name);
    console.log("TMDB ID:", tmdbId);
    console.log("Consultando fuentes...\n");

    try {
        const sources = await quinoxPlugin.searchMovie({
            tmdbId,
            signal: controller.signal,
        });

        console.log("\n========== RESULTADO ==========");
        console.log(
            "Tiempo:",
            ((Date.now() - start) / 1000).toFixed(2),
            "segundos"
        );

        console.log("Fuentes recibidas:", sources.length);

        sources.forEach((source, index) => {
            let hostname = "URL inválida";

            try {
                hostname = new URL(source.url).hostname;
            } catch {}

            console.log(`\nFUENTE ${index + 1}`);
            console.log("Proveedor:", source.provider);
            console.log("Calidad:", source.quality);
            console.log("Formato:", source.format);
            console.log("Idioma:", source.language);
            console.log("Servidor:", hostname);
            console.log(
                "Delivery:",
                source.deliveryType
            );
            console.log(
                "Requiere proxy:",
                source.requiresProxy
            );
            console.log(
                "Headers:",
                Object.keys(source.headers).join(", ") || "Ninguno"
            );
        });

        console.log("\n====================================");
        console.log("Prueba completada.");
    } catch (error) {
        console.error("\nError:", error.message);
    } finally {
        clearTimeout(timeout);
    }
}

main();
