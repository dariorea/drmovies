import { useEffect, useState } from "react";

import { SeriesDynamicPlayer } from "./SeriesDynamicPlayer";
import styles from "./seriesepisodes.module.css";

export interface EpisodeSource {
    id: string;
    pluginId: string;
    pluginName: string;
    provider: string;
    server?: string | null;
    quality: string;
    language: string;
    format: string;
    status: string;
    qualityScore?: number;
    requiresProxy: boolean;
    deliveryType?: string | null;
    resolverId?: string | null;
    embedUrl?: string;
}

interface EpisodeSourcesResponse {
    tmdbId: string;
    season: number;
    episode: number;
    contentType: "episode";
    sources?: EpisodeSource[];
    error?: string;
}

interface Props {
    id: number;
    season: number;
    episode: number;
}

const API_URL = String(import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");
const SUPPORTED_EPISODE_RESOLVERS = new Set(["fastream"]);

function isSessionCompatible(source: EpisodeSource): boolean {
    const format = String(source.format || "").toLowerCase();

    if (format === "resolver") {
        return (
            source.deliveryType === "resolver" &&
            source.requiresProxy === true &&
            typeof source.resolverId === "string" &&
            SUPPORTED_EPISODE_RESOLVERS.has(source.resolverId)
        );
    }

    if (format !== "mp4" && format !== "hls") return false;
    if (source.deliveryType === "iframe" || source.deliveryType === "resolver") return false;

    if (source.requiresProxy) {
        return source.deliveryType === "file" || source.deliveryType === "hls";
    }

    return source.status === "available";
}

export const SeriesPlayback = ({ id, season, episode }: Props) => {
    const [mode, setMode] = useState<"checking" | "dynamic" | "error">("checking");
    const [sources, setSources] = useState<EpisodeSource[]>([]);
    const [error, setError] = useState("");

    useEffect(() => {
        const controller = new AbortController();

        const checkDynamicSources = async () => {
            setMode("checking");
            setSources([]);
            setError("");

            if (
                !API_URL ||
                !Number.isSafeInteger(id) ||
                id <= 0 ||
                !Number.isSafeInteger(season) ||
                season < 0 ||
                !Number.isSafeInteger(episode) ||
                episode < 1
            ) {
                setError("La configuración o identidad del episodio no es válida.");
                setMode("error");
                return;
            }

            try {
                const response = await fetch(
                    `${API_URL}/series/${encodeURIComponent(id)}/episodes/${season}/${episode}/sources`,
                    {
                        headers: { Accept: "application/json" },
                        signal: controller.signal,
                    }
                );

                const data = await response.json() as EpisodeSourcesResponse;

                if (!response.ok) {
                    throw new Error(data.error || `HTTP ${response.status}`);
                }

                const availableSources = Array.isArray(data.sources)
                    ? data.sources.filter(isSessionCompatible)
                    : [];

                if (availableSources.length === 0) {
                    throw new Error(
                        "No hay fuentes compatibles disponibles para este episodio."
                    );
                }

                setSources(availableSources);
                setMode("dynamic");
            } catch (requestError) {
                if (
                    requestError instanceof Error &&
                    requestError.name === "AbortError"
                ) {
                    return;
                }

                const message = requestError instanceof Error
                    ? requestError.message
                    : "No se pudieron consultar las fuentes del episodio.";

                console.warn("[SERIES PLAYBACK] Falló el descubrimiento de episodios:", message);
                setError(message);
                setMode("error");
            }
        };

        void checkDynamicSources();
        return () => controller.abort();
    }, [id, season, episode]);

    if (mode === "checking") {
        return (
            <div className={styles.reproductor}>
                <div className={styles.titleContainer}>
                    <h2>Temporada {season} · Episodio {episode}</h2>
                </div>
                <p>Buscando fuentes disponibles...</p>
            </div>
        );
    }

    if (mode === "dynamic") {
        return (
            <SeriesDynamicPlayer
                key={`${id}-${season}-${episode}`}
                id={id}
                season={season}
                episode={episode}
                sources={sources}
            />
        );
    }

    return (
        <div className={styles.reproductor}>
            <div className={styles.titleContainer}>
                <h2>Temporada {season} · Episodio {episode}</h2>
            </div>
            <div className={styles.error} role="alert">
                <i className="bi bi-exclamation-triangle" />
                <span>{error || "No se encontraron fuentes para este episodio."}</span>
            </div>
        </div>
    );
};
