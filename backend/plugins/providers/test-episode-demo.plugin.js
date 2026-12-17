const DEMO_HLS_URL = "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8";

function createError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

export const testEpisodeDemoPlugin = {
    id: "test-episode-demo",
    name: "HLS público de demostración",
    version: "1.1.0",
    enabled: true,
    timeoutMs: 8000,

    async searchEpisode({ tmdbId, season, episode, signal } = {}) {
        if (signal?.aborted) {
            throw createError("TEST_EPISODE_ABORTED", "La prueba fue cancelada");
        }

        if (!/^\d+$/.test(String(tmdbId ?? ""))) {
            throw createError("INVALID_TMDB_ID", "TMDB ID inválido");
        }

        if (!Number.isSafeInteger(Number(season)) || Number(season) < 0) {
            throw createError("INVALID_SEASON", "Temporada inválida");
        }

        if (!Number.isSafeInteger(Number(episode)) || Number(episode) < 1) {
            throw createError("INVALID_EPISODE", "Episodio inválido");
        }

        return [{
            url: DEMO_HLS_URL,
            provider: "HLS público de demostración",
            server: "Mux Test Streams",
            quality: "Adaptativa (ABR)",
            language: "Demostración",
            format: "hls",
            deliveryType: "hls",
            requiresProxy: true,
            providerTtl: 600,
        }];
    },
};

export const testEpisodeDemoInternals = {
    DEMO_HLS_URL,
};
