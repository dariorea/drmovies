export const demoAlphaPlugin = {
    id: "demo-alpha",
    name: "Servidor de prueba Alpha",
    version: "1.0.0",
    enabled: true,
    timeoutMs: 8000,
    allowedHosts: ["example.com"],

    async searchMovie({ tmdbId, signal }) {
        if (signal.aborted) {
            throw new Error("Búsqueda cancelada");
        }

        return [
            {
                url: `https://example.com/demo/${tmdbId}/movie.mp4`,
                quality: "1080p",
                language: "es",
                format: "mp4",
                provider: "Alpha",
            },
        ];
    },
};