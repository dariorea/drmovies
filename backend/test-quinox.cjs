
const { getStreams } = require(
    "./plugins/providers/quinox.scraper.cjs"
);

const tmdbId = process.argv[2] || "550";
const controller = new AbortController();

console.log("====================================");
console.log(" PRUEBA DE QUINOX");
console.log("====================================");
console.log("TMDB ID:", tmdbId);
console.log("Tipo: película");
console.log("Consultando servidores de VidNest...\n");

const timeout = setTimeout(() => {
    console.log("\nTiempo máximo de prueba alcanzado.");
    controller.abort();
}, 35000);

async function main() {
    const start = Date.now();

    try {
        const streams = await getStreams(
            tmdbId,
            "movie",
            null,
            null,
            { signal: controller.signal }
        );

        console.log("\n========== RESULTADO ==========");
        console.log("Tiempo:", ((Date.now() - start) / 1000).toFixed(2), "segundos");
        console.log("Fuentes encontradas:", streams.length);

        streams.forEach((stream, index) => {
            let hostname = "URL inválida";

            try {
                hostname = new URL(stream.url).hostname;
            } catch {}

            console.log(`\nFUENTE ${index + 1}`);
            console.log("Nombre:", stream.name.replace(/[\u200B\uFEFF]/g, ""));
            console.log("Calidad:", stream.quality);
            console.log("Formato:", stream.format);
            console.log("Idioma:", stream.language || "No especificado");
            console.log("Servidor:", hostname);
            console.log("Subtítulos:", stream.subtitles?.length || 0);
        });

        console.log("\n====================================");

        if (streams.length === 0) {
            console.log("No se encontraron fuentes.");
        } else {
            console.log("Prueba completada.");
        }
    } catch (error) {
        console.error("Error durante la prueba:", error.message);
    } finally {
        clearTimeout(timeout);
    }
}

main();
