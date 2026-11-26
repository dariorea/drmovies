
import { useEffect, useRef, useState } from "react"
import Hls from "hls.js"
import styles from "./moviePlayer.module.css"
import { TvRegion } from "../TvRegion/TvRegion"

interface MoviePlayerProps {
    tmdbId: string
    title: string
    active: boolean
}

interface PlaybackSessionResponse {
    session?: {
        id: string
    }
    source?: {
        format?: string
    }
    error?: string
}

interface MovieSource {
    id: string
    pluginId: string
    pluginName: string
    provider: string
    quality: string
    language: string
    format: string
    status: string
    requiresProxy: boolean
    deliveryType?: string | null
}

interface MovieSourcesResponse {
    tmdbId: string
    sources: MovieSource[]
    plugins?: {
        id: string
        name: string
        status: string
        sourceCount: number
    }[]
    error?: string
}

export const MoviePlayer = ({
    tmdbId,
    active,
}: MoviePlayerProps) => {

    const videoRef = useRef<HTMLVideoElement | null>(null)

    const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const pendingSeekRef = useRef(0)
    const pendingResumeRef = useRef(false)

    const API_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "")

    const [isPlaying, setIsPlaying] = useState(false)
    const [isLoading, setIsLoading] = useState(false)
    const [currentTime, setCurrentTime] = useState(0)
    const [duration, setDuration] = useState(0)
    const [volume, setVolume] = useState(1)
    const [isFullscreen, setIsFullscreen] = useState(false)
    const [error, setError] = useState(false)
    const [showControls, setShowControls] = useState(true)

    const [streamUrl, setStreamUrl] = useState<string | undefined>()
    const [streamFormat, setStreamFormat] = useState("mp4")

    const [sources, setSources] = useState<MovieSource[]>([])
    const [selectedSourceId, setSelectedSourceId] = useState("")
    const [isLoadingSources, setIsLoadingSources] = useState(false)
    const [sourcesReadyForTmdb, setSourcesReadyForTmdb] = useState("")

    // Obtener las fuentes disponibles de la película.
    useEffect(() => {
        const video = videoRef.current

        if (!active) {
            setSources([])
            setSelectedSourceId("")
            setSourcesReadyForTmdb("")
            setIsLoadingSources(false)

            setStreamUrl(undefined)
            setStreamFormat("mp4")

            setIsPlaying(false)
            setIsLoading(false)
            setCurrentTime(0)
            setDuration(0)
            setError(false)

            pendingSeekRef.current = 0
            pendingResumeRef.current = false

            video?.pause()

            if (video) {
                video.removeAttribute("src")
                video.load()
            }

            return
        }

        const controller = new AbortController()

        const loadSources = async () => {
            setSources([])
            setSelectedSourceId("")
            setSourcesReadyForTmdb("")
            setIsLoadingSources(true)

            setStreamUrl(undefined)
            setStreamFormat("mp4")

            setIsLoading(false)
            setError(false)
            setIsPlaying(false)
            setCurrentTime(0)
            setDuration(0)

            pendingSeekRef.current = 0
            pendingResumeRef.current = false

            video?.pause()

            try {
                const response = await fetch(
                    `${API_URL}/api/movies/${encodeURIComponent(tmdbId)}/sources`,
                    {
                        signal: controller.signal,
                    }
                )

                const data: MovieSourcesResponse = await response.json()

                if (!response.ok) {
                    throw new Error(
                        data.error ?? "No se pudieron obtener las fuentes"
                    )
                }

                const availableSources = (data.sources ?? []).filter(
                    source =>
                        typeof source.id === "string" &&
                        source.id.length > 0 &&
                        source.status !== "unavailable"
                )

                if (availableSources.length === 0) {
                    throw new Error("No hay fuentes disponibles para esta película")
                }

                setSources(availableSources)

                // El backend ya devuelve las fuentes ordenadas
                // según el ranking actual.
                setSelectedSourceId(availableSources[0].id)

                setSourcesReadyForTmdb(tmdbId)

            } catch (err) {
                if (
                    err instanceof Error &&
                    err.name === "AbortError"
                ) {
                    return
                }

                console.error("Error obteniendo fuentes:", err)

                setError(true)
            } finally {
                if (!controller.signal.aborted) {
                    setIsLoadingSources(false)
                }
            }
        }

        loadSources()

        return () => {
            controller.abort()
        }
    }, [active, tmdbId, API_URL])

    // Crear una sesión utilizando la fuente seleccionada.
    useEffect(() => {
        if (
            !active ||
            !selectedSourceId ||
            sourcesReadyForTmdb !== tmdbId
        ) {
            return
        }

        const controller = new AbortController()

        const createPlaybackSession = async () => {
            setIsLoading(true)
            setError(false)
            setStreamUrl(undefined)

            try {
                const response = await fetch(
                    `${API_URL}/api/playback/sessions`,
                    {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify({
                            tmdbId,
                            sourceId: selectedSourceId,
                        }),
                        signal: controller.signal,
                    }
                )

                const data: PlaybackSessionResponse =
                    await response.json()

                if (!response.ok) {
                    throw new Error(
                        data.error ?? "No se pudo crear la sesión"
                    )
                }

                if (!data.session?.id) {
                    throw new Error(
                        "El servidor no devolvió un identificador de sesión"
                    )
                }

                setStreamFormat(
                    data.source?.format?.toLowerCase() ?? "mp4"
                )

                setStreamUrl(
                    `${API_URL}/api/playback/sessions/${encodeURIComponent(data.session.id)}/stream`
                )

            } catch (err) {
                if (
                    err instanceof Error &&
                    err.name === "AbortError"
                ) {
                    return
                }

                console.error("Error creando sesión:", err)

                setError(true)
                setIsLoading(false)
            }
        }

        createPlaybackSession()

        return () => {
            controller.abort()
        }
    }, [
        active,
        tmdbId,
        selectedSourceId,
        sourcesReadyForTmdb,
        API_URL,
    ])

    // Configurar la reproducción MP4 o HLS.
    useEffect(() => {
        const video = videoRef.current

        if (!video || !active || !streamUrl) return

        let hls: Hls | null = null

        setIsLoading(true)
        setError(false)

        if (streamFormat === "hls") {

            const supportsNativeHls =
                video.canPlayType("application/vnd.apple.mpegurl") !== ""

            if (supportsNativeHls) {
                video.src = streamUrl
                video.load()

            } else if (Hls.isSupported()) {

                hls = new Hls({
                    enableWorker: true,
                })

                hls.loadSource(streamUrl)
                hls.attachMedia(video)

                hls.on(Hls.Events.ERROR, (_event, data) => {
                    if (data.fatal) {
                        console.error("Error fatal de HLS:", data)

                        setError(true)
                        setIsLoading(false)

                        video.pause()
                    }
                })

            } else {
                console.error(
                    "Este dispositivo no soporta reproducción HLS"
                )

                setError(true)
                setIsLoading(false)
            }

        } else {
            video.src = streamUrl
            video.load()
        }

        return () => {
            video.pause()

            if (hls) {
                hls.destroy()
                hls = null
            }

            video.removeAttribute("src")
            video.load()
        }

    }, [active, streamUrl, streamFormat])

    // Eventos del elemento de video.
    useEffect(() => {
        const video = videoRef.current

        if (!video) return

        const handleLoadedMetadata = () => {
            setDuration(video.duration)

            const pendingTime = pendingSeekRef.current

            if (
                pendingTime > 0 &&
                Number.isFinite(video.duration)
            ) {
                video.currentTime = Math.min(
                    pendingTime,
                    Math.max(0, video.duration - 1)
                )

                pendingSeekRef.current = 0
            }

            setCurrentTime(video.currentTime)
            setIsLoading(false)

            // Si antes del cambio estaba reproduciéndose,
            // intentamos reanudar la nueva fuente.
            if (pendingResumeRef.current) {
                pendingResumeRef.current = false

                video.play().catch(err => {
                    console.error(
                        "No se pudo reanudar la reproducción:",
                        err
                    )
                })
            }
        }

        const handleTimeUpdate = () => {
            setCurrentTime(video.currentTime)
        }

        const handlePlay = () => {
            setIsPlaying(true)
        }

        const handlePause = () => {
            setIsPlaying(false)
        }

        const handleWaiting = () => {
            setIsLoading(true)
        }

        const handlePlaying = () => {
            setIsLoading(false)
        }

        const handleError = () => {
            if (!active) return

            setError(true)
            setIsLoading(false)
        }

        video.addEventListener("loadedmetadata", handleLoadedMetadata)
        video.addEventListener("timeupdate", handleTimeUpdate)
        video.addEventListener("play", handlePlay)
        video.addEventListener("pause", handlePause)
        video.addEventListener("waiting", handleWaiting)
        video.addEventListener("playing", handlePlaying)
        video.addEventListener("error", handleError)

        return () => {
            video.removeEventListener("loadedmetadata", handleLoadedMetadata)
            video.removeEventListener("timeupdate", handleTimeUpdate)
            video.removeEventListener("play", handlePlay)
            video.removeEventListener("pause", handlePause)
            video.removeEventListener("waiting", handleWaiting)
            video.removeEventListener("playing", handlePlaying)
            video.removeEventListener("error", handleError)
        }
    }, [active])

    // Limpiar temporizador.
    useEffect(() => {
        return () => {
            if (controlsTimerRef.current) {
                clearTimeout(controlsTimerRef.current)
            }
        }
    }, [])

    useEffect(() => {
        if (isPlaying) {
            resetControlsTimer()
        } else {
            setShowControls(true)

            if (controlsTimerRef.current) {
                clearTimeout(controlsTimerRef.current)
            }
        }
    }, [isPlaying])

    // Eventos de teclado.
    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const keys = [
                "ArrowUp",
                "ArrowDown",
                "ArrowLeft",
                "ArrowRight",
                "Enter",
                "Escape",
                " ",
            ]

            if (!keys.includes(event.key)) return

            resetControlsTimer()
        }

        window.addEventListener("keydown", handleKeyDown)

        return () => {
            window.removeEventListener("keydown", handleKeyDown)
        }
    }, [isPlaying])

    // Cambiar de proveedor o calidad.
    const changeSource = (sourceId: string) => {
        if (
            !sourceId ||
            sourceId === selectedSourceId
        ) {
            return
        }

        const video = videoRef.current

        // Guardamos la posición y el estado antes del cambio.
        pendingSeekRef.current = video?.currentTime ?? 0
        pendingResumeRef.current = Boolean(video && !video.paused)

        setSelectedSourceId(sourceId)
    }

    const togglePlay = async () => {
        const video = videoRef.current

        if (!video || !streamUrl) return

        try {
            if (video.paused) {
                await video.play()
            } else {
                video.pause()
            }
        } catch (err) {
            console.error("No se pudo reproducir:", err)
        }
    }

    const seek = (seconds: number) => {
        const video = videoRef.current

        if (!video || !Number.isFinite(video.duration)) return

        video.currentTime = Math.max(
            0,
            Math.min(
                video.currentTime + seconds,
                video.duration
            )
        )
    }

    const handleProgress = (
        event: React.ChangeEvent<HTMLInputElement>
    ) => {
        const video = videoRef.current

        if (!video) return

        const time = Number(event.target.value)

        video.currentTime = time
        setCurrentTime(time)
    }

    const handleVolume = (
        event: React.ChangeEvent<HTMLInputElement>
    ) => {
        const video = videoRef.current

        if (!video) return

        const value = Number(event.target.value)

        video.volume = value
        setVolume(value)
    }

    const toggleFullscreen = async () => {
        const container = videoRef.current?.parentElement

        if (!container) return

        try {
            if (!document.fullscreenElement) {
                await container.requestFullscreen()
                setIsFullscreen(true)
            } else {
                await document.exitFullscreen()
                setIsFullscreen(false)
            }
        } catch (err) {
            console.error("No se pudo cambiar pantalla completa:", err)
        }
    }

    const formatTime = (time: number) => {
        if (!Number.isFinite(time)) {
            return "00:00"
        }

        const minutes = Math.floor(time / 60)
        const seconds = Math.floor(time % 60)

        return `${String(minutes).padStart(2, "0")}:${String(
            seconds
        ).padStart(2, "0")}`
    }

    const resetControlsTimer = () => {
        setShowControls(true)

        if (controlsTimerRef.current) {
            clearTimeout(controlsTimerRef.current)
        }

        controlsTimerRef.current = setTimeout(() => {
            if (isPlaying) {
                setShowControls(false)
            }
        }, 3000)
    }

    return (
        <div className={styles.container}>
            <div
                className={styles.player}
                onMouseMove={resetControlsTimer}
                onMouseDown={resetControlsTimer}
                onTouchStart={resetControlsTimer}
                onClick={resetControlsTimer}
            >
                <video
                    ref={videoRef}
                    className={styles.video}
                    playsInline
                />

                {(isLoading || isLoadingSources) && !error && active && (
                    <div className={styles.loading}>
                        <i className="bi bi-arrow-repeat"></i>
                        <span>Cargando...</span>
                    </div>
                )}

                {error && (
                    <div className={styles.error}>
                        <i className="bi bi-exclamation-triangle"></i>
                        <span>
                            No se pudo reproducir la película
                        </span>
                    </div>
                )}

                {!error && (
                    <TvRegion
                        autoScroll={false}
                        id="controls"
                        className={`${styles.controls} ${
                            showControls
                                ? styles.controlsVisible
                                : styles.controlsHidden
                        }`}
                        focusClassName="tv-focused-hero"
                    >
                        <button
                            className={styles.control}
                            onClick={togglePlay}
                            data-tv-focusable
                            disabled={!streamUrl}
                        >
                            <i
                                className={
                                    isPlaying
                                        ? "bi bi-pause-fill"
                                        : "bi bi-play-fill"
                                }
                            ></i>
                        </button>

                        <button
                            className={styles.control}
                            onClick={() => seek(-10)}
                            data-tv-focusable
                        >
                            <i className="bi bi-arrow-counterclockwise"></i>
                        </button>

                        <button
                            className={styles.control}
                            onClick={() => seek(10)}
                            data-tv-focusable
                        >
                            <i className="bi bi-arrow-clockwise"></i>
                        </button>

                        <select
                            className={styles.sourceSelector}
                            value={selectedSourceId}
                            onChange={event =>
                                changeSource(event.target.value)
                            }
                            disabled={
                                isLoadingSources ||
                                sources.length === 0
                            }
                            aria-label="Seleccionar calidad y proveedor"
                            data-tv-focusable
                        >
                            {sources.map(source => (
                                <option
                                    key={source.id}
                                    value={source.id}
                                >
                                    {source.quality} · {source.pluginName} · {source.language}
                                </option>
                            ))}
                        </select>

                        <span className={styles.time}>
                            {formatTime(currentTime)}
                        </span>

                        <input
                            className={styles.progress}
                            type="range"
                            min="0"
                            max={duration || 0}
                            step="0.1"
                            value={currentTime}
                            onChange={handleProgress}
                            data-tv-focusable
                        />

                        <span className={styles.time}>
                            {formatTime(duration)}
                        </span>

                        <i className="bi bi-volume-up"></i>

                        <input
                            className={styles.volume}
                            type="range"
                            min="0"
                            max="1"
                            step="0.01"
                            value={volume}
                            onChange={handleVolume}
                            data-tv-focusable
                        />

                        <button
                            className={styles.control}
                            onClick={toggleFullscreen}
                            data-tv-focusable
                        >
                            <i
                                className={
                                    isFullscreen
                                        ? "bi bi-fullscreen-exit"
                                        : "bi bi-fullscreen"
                                }
                            ></i>
                        </button>
                    </TvRegion>
                )}
            </div>
        </div>
    )
}
