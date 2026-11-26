export const testVideoPlugin = {
    id: "test-video",
    name: "Video público de prueba",
    version: "1.0.0",
    enabled: true,
    timeoutMs: 8000,

    allowedHosts: ["media.w3.org"],

    async searchMovie({ tmdbId, signal }) {
        if (signal?.aborted) {
            throw new Error("Búsqueda cancelada");
        }

        return [
            {
                url: "https://media.w3.org/2010/05/sintel/trailer.mp4",
                quality: "720p",
                language: "es",
                format: "mp4",
                provider: "Video de prueba",
                deliveryType: "file",
                requiresProxy: false,
            },
        ];
    },
};