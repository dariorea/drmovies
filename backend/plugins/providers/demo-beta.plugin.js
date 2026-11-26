
export const demoBetaPlugin = {
    id: "demo-beta",
    name: "Servidor de prueba Beta",
    version: "1.0.0",
    enabled: true,
    timeoutMs: 8000,

    allowedHosts: ["test-streams.mux.dev"],

    async searchMovie({ signal }) {
        if (signal.aborted) {
            throw new Error("Búsqueda cancelada");
        }

        return [
            {
                url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
                quality: "1080p",
                language: "en",
                format: "hls",
                provider: "Mux - HLS Test",
            },
        ];
    },
};



//1
//curl http://localhost:3000/api/movies/550/sources
//
//2
//curl -X POST http://localhost:3000/api/playback/sessions \
//-H "Content-Type: application/json" \
//-d '{"sourceId":"3c2e7024-4fe8-4767-acd5-545f241ce70a"}'
//
//3
//curl http://localhost:3000/api/playback/sessions/bb3c56a3-bffc-41ee-a7aa-ec7d7666bcc7/resolve

//curl http://localhost:3000/api/movies/sources/e4294e95-1133-44d0-be67-0c229eac51dc/check