import { useEffect, useRef, useState, type ChangeEvent } from "react";
import shaka from "shaka-player";

import styles from "./seriesepisodes.module.css";
import { TvRegion } from "../TvRegion/TvRegion";
import type { EpisodeSource } from "./SeriesPlayback";

interface Props {
    id: number;
    season: number;
    episode: number;
    sources: EpisodeSource[];
}

interface PlaybackSessionResponse {
    session?: {
        id?: string;
    };
    source?: {
        sourceId?: string;
        format?: string;
        provider?: string;
        quality?: string;
        language?: string;
    };
    error?: string;
    code?: string;
}

const API_URL = String(import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

function getSourceLabel(source: EpisodeSource): string {
    return [
        source.provider || source.pluginName || "Proveedor",
        source.server || "Servidor",
        source.language || "Idioma desconocido",
        source.quality || "Calidad desconocida",
    ].join(" · ");
}

export const SeriesDynamicPlayer = ({
    id,
    season,
    episode,
    sources,
}: Props) => {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const playerContainerRef = useRef<HTMLDivElement | null>(null);
    const [selectedSourceId, setSelectedSourceId] = useState(sources[0]?.id ?? "");
    const [streamUrl, setStreamUrl] = useState<string | null>(null);
    const [streamFormat, setStreamFormat] = useState("mp4");
    const [loadingSession, setLoadingSession] = useState(false);
    const [loadingVideo, setLoadingVideo] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [volume, setVolume] = useState(1);
    const [isFullscreen, setIsFullscreen] = useState(false);

    const selectedSource = sources.find(source => source.id === selectedSourceId);

    useEffect(() => {
        if (!selectedSourceId || !API_URL) {
            setError("No se pudo identificar la fuente o configurar la API.");
            setLoadingSession(false);
            return;
        }

        const controller = new AbortController();
        let createdSessionId: string | null = null;

        const createSession = async () => {
            setLoadingSession(true);
            setLoadingVideo(false);
            setError(null);
            setStreamUrl(null);
            setCurrentTime(0);
            setDuration(0);
            setIsPlaying(false);

            try {
                const response = await fetch(`${API_URL}/api/playback/sessions`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "application/json",
                    },
                    body: JSON.stringify({
                        contentType: "episode",
                        tmdbId: String(id),
                        season,
                        episode,
                        sourceId: selectedSourceId,
                    }),
                    signal: controller.signal,
                });

                const data = await response.json() as PlaybackSessionResponse;

                if (!response.ok) {
                    const message = data.code === "EPISODE_PLAYBACK_NOT_APPROVED"
                        ? "Este proveedor todavía no está autorizado para reproducir episodios."
                        : data.error || `No se pudo crear la sesión (HTTP ${response.status}).`;
                    throw new Error(message);
                }

                const sessionId = data.session?.id;
                if (!sessionId) {
                    throw new Error("El servidor no devolvió un identificador de sesión.");
                }

                createdSessionId = sessionId;
                const format = String(data.source?.format || selectedSource?.format || "mp4")
                    .toLowerCase();

                if (format !== "mp4" && format !== "hls") {
                    throw new Error(`Formato de reproducción no compatible: ${format}.`);
                }

                setStreamFormat(format);
                setStreamUrl(
                    `${API_URL}/api/playback/sessions/${encodeURIComponent(sessionId)}/stream`
                );
            } catch (requestError) {
                if (requestError instanceof Error && requestError.name === "AbortError") {
                    return;
                }

                setError(
                    requestError instanceof Error
                        ? requestError.message
                        : "No se pudo iniciar la reproducción del episodio."
                );
            } finally {
                if (!controller.signal.aborted) {
                    setLoadingSession(false);
                }
            }
        };

        void createSession();

        return () => {
            controller.abort();

            if (createdSessionId) {
                void fetch(
                    `${API_URL}/api/playback/sessions/${encodeURIComponent(createdSessionId)}`,
                    {
                        method: "DELETE",
                        keepalive: true,
                    }
                ).catch(requestError => {
                    console.warn(
                        "[SERIES PLAYBACK] No se pudo cerrar la sesión:",
                        requestError
                    );
                });
            }
        };
    }, [id, season, episode, selectedSourceId, selectedSource?.format]);

    useEffect(() => {
        const video = videoRef.current;
        if (!video || !streamUrl) return;

        let player: shaka.Player | null = null;
        let cancelled = false;

        const handleShakaError = (event: Event) => {
            if (cancelled) return;

            const detail = (event as Event & { detail?: shaka.util.Error }).detail;
            console.error("[SERIES SHAKA ERROR]", detail ?? event);
            setError("No se pudo reproducir esta fuente. Podés probar otra.");
            setLoadingVideo(false);
            video.pause();
        };

        const setup = async () => {
            setLoadingVideo(true);
            setError(null);

            if (streamFormat === "hls") {
                try {
                    shaka.polyfill.installAll();

                    if (!shaka.Player.isBrowserSupported()) {
                        if (video.canPlayType("application/vnd.apple.mpegurl")) {
                            video.src = streamUrl;
                            video.load();
                            return;
                        }

                        throw new Error("Este dispositivo no es compatible con HLS.");
                    }

                    player = new shaka.Player();
                    player.addEventListener("error", handleShakaError);
                    await player.attach(video);

                    if (cancelled) return;
                    await player.load(streamUrl);
                    if (!cancelled) setLoadingVideo(false);
                } catch (setupError) {
                    if (cancelled) return;
                    console.error("[SERIES SHAKA] Error de reproducción:", setupError);
                    setError(
                        setupError instanceof Error
                            ? setupError.message
                            : "No se pudo cargar el video HLS."
                    );
                    setLoadingVideo(false);
                }

                return;
            }

            video.src = streamUrl;
            video.load();
        };

        void setup();

        return () => {
            cancelled = true;
            video.pause();

            if (player) {
                player.removeEventListener("error", handleShakaError);
                void player.destroy().catch(destroyError => {
                    console.warn("[SERIES SHAKA] Error al cerrar:", destroyError);
                });
                player = null;
            } else {
                video.removeAttribute("src");
                video.load();
            }
        };
    }, [streamUrl, streamFormat]);

    useEffect(() => {
        const handleFullscreenChange = () => {
            setIsFullscreen(Boolean(document.fullscreenElement));
        };

        document.addEventListener("fullscreenchange", handleFullscreenChange);
        return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
    }, []);

    const togglePlay = async () => {
        const video = videoRef.current;
        if (!video || !streamUrl) return;

        try {
            if (video.paused) {
                await video.play();
            } else {
                video.pause();
            }
        } catch (playError) {
            console.error("No se pudo reproducir el episodio:", playError);
        }
    };

    const seek = (seconds: number) => {
        const video = videoRef.current;
        if (!video || !Number.isFinite(video.duration)) return;

        video.currentTime = Math.max(0, Math.min(video.currentTime + seconds, video.duration));
    };

    const handleProgress = (event: ChangeEvent<HTMLInputElement>) => {
        const video = videoRef.current;
        if (!video) return;

        const time = Number(event.target.value);
        video.currentTime = time;
        setCurrentTime(time);
    };

    const handleVolume = (event: ChangeEvent<HTMLInputElement>) => {
        const video = videoRef.current;
        if (!video) return;

        const value = Number(event.target.value);
        video.volume = value;
        setVolume(value);
    };

    const toggleFullscreen = async () => {
        const container = playerContainerRef.current;
        if (!container) return;

        try {
            if (!document.fullscreenElement) {
                await container.requestFullscreen();
            } else {
                await document.exitFullscreen();
            }
        } catch (fullscreenError) {
            console.error("No se pudo cambiar pantalla completa:", fullscreenError);
        }
    };

    const formatTime = (time: number) => {
        if (!Number.isFinite(time) || time < 0) return "00:00";
        const minutes = Math.floor(time / 60);
        const seconds = Math.floor(time % 60);
        return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    };

    return (
        <div className={styles.reproductor}>
            <div className={styles.titleContainer}>
                <h2>Temporada {season} · Episodio {episode}</h2>
            </div>

            {sources.length > 1 && (
                <TvRegion id="episode-dynamic-sources" type="form" className={styles.dynamicSourcePicker}>
                    <label htmlFor="series-dynamic-source">Fuente:</label>
                    <select
                        id="series-dynamic-source"
                        data-tv-focusable
                        value={selectedSourceId}
                        onChange={event => setSelectedSourceId(event.target.value)}
                        disabled={loadingSession}
                    >
                        {sources.map(source => (
                            <option key={source.id} value={source.id}>
                                {getSourceLabel(source)}
                            </option>
                        ))}
                    </select>
                </TvRegion>
            )}

            <div ref={playerContainerRef} className={styles.player}>
                <video
                    ref={videoRef}
                    key={`${id}-${season}-${episode}-${selectedSourceId}`}
                    className={styles.video}
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={event => {
                        setDuration(Number.isFinite(event.currentTarget.duration)
                            ? event.currentTarget.duration
                            : 0);
                        setLoadingVideo(false);
                    }}
                    onTimeUpdate={event => setCurrentTime(event.currentTarget.currentTime)}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onWaiting={() => setLoadingVideo(true)}
                    onPlaying={() => setLoadingVideo(false)}
                    onError={() => {
                        if (streamUrl && streamFormat !== "hls") {
                            setError("No se pudo reproducir esta fuente. Probá otra.");
                            setLoadingVideo(false);
                        }
                    }}
                />

                {(loadingSession || loadingVideo) && !error && (
                    <div className={styles.loading}>
                        <i className="bi bi-arrow-repeat" />
                        <span>{loadingSession ? "Preparando sesión..." : "Cargando episodio..."}</span>
                    </div>
                )}

                {error && (
                    <div className={styles.error} role="alert">
                        <i className="bi bi-exclamation-triangle" />
                        <span>{error}</span>
                    </div>
                )}

                {!error && (
                    <TvRegion
                        id="episode-dynamic-controls"
                        className={styles.controls}
                        focusClassName="tv-focused-hero"
                    >
                        <button
                            type="button"
                            className={styles.control}
                            onClick={togglePlay}
                            data-tv-focusable
                            disabled={!streamUrl}
                            aria-label={isPlaying ? "Pausar" : "Reproducir"}
                        >
                            <i className={isPlaying ? "bi bi-pause-fill" : "bi bi-play-fill"} />
                        </button>

                        <button
                            type="button"
                            className={styles.control}
                            onClick={() => seek(-10)}
                            data-tv-focusable
                            disabled={!streamUrl}
                            aria-label="Retroceder 10 segundos"
                        >
                            <i className="bi bi-arrow-counterclockwise" />
                        </button>

                        <button
                            type="button"
                            className={styles.control}
                            onClick={() => seek(10)}
                            data-tv-focusable
                            disabled={!streamUrl}
                            aria-label="Avanzar 10 segundos"
                        >
                            <i className="bi bi-arrow-clockwise" />
                        </button>

                        <span className={styles.time}>{formatTime(currentTime)}</span>
                        <input
                            className={styles.progress}
                            type="range"
                            min="0"
                            max={duration || 0}
                            step="0.1"
                            value={Math.min(currentTime, duration || 0)}
                            onChange={handleProgress}
                            data-tv-focusable
                            disabled={!streamUrl || duration <= 0}
                            aria-label="Progreso del episodio"
                        />
                        <span className={styles.time}>{formatTime(duration)}</span>
                        <i className="bi bi-volume-up" />
                        <input
                            className={styles.volume}
                            type="range"
                            min="0"
                            max="1"
                            step="0.01"
                            value={volume}
                            onChange={handleVolume}
                            data-tv-focusable
                            aria-label="Volumen"
                        />
                        <button
                            type="button"
                            className={styles.control}
                            onClick={toggleFullscreen}
                            data-tv-focusable
                            aria-label={isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
                        >
                            <i className={isFullscreen ? "bi bi-fullscreen-exit" : "bi bi-fullscreen"} />
                        </button>
                    </TvRegion>
                )}
            </div>
        </div>
    );
};
