
import { useEffect, useRef, useState } from "react"
import Hls, {
    type ErrorData,
    type FragChangedData,
    type FragLoadEmergencyAbortedData,
    type FragParsedData,
    type FragParsingInitSegmentData,
} from "hls.js"
import styles from "./moviePlayer.module.css"
import { TvRegion } from "../TvRegion/TvRegion"
import { useSpatialNavigation } from "@tv-spatial-navigation/react"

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
    embedUrl?: string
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
    title,
    active,
}: MoviePlayerProps) => {
    const videoRef = useRef<HTMLVideoElement | null>(null)
    const playerRef = useRef<HTMLDivElement | null>(null)
    const hlsRef = useRef<Hls | null>(null)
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

    const selectedSource = sources.find(
        source => source.id === selectedSourceId
    )

    const isIframeSource =
        selectedSource?.deliveryType === "iframe" &&
        typeof selectedSource.embedUrl === "string"

        const isCuevanaSource =
        selectedSource?.pluginId === "cuevanapro"
    const [isLoadingSources, setIsLoadingSources] = useState(false)
    const [sourcesReadyForTmdb, setSourcesReadyForTmdb] = useState("")

    const navigation = useSpatialNavigation()

    const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false)
    const [sourceMenuIndex, setSourceMenuIndex] = useState(0)

    const sourceMenuOpenRef = useRef(false)
    const savedNavigationStateRef = useRef<
        ReturnType<typeof navigation.captureState> | null
    >(null)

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
                setSelectedSourceId(availableSources[0].id)
                setSourcesReadyForTmdb(tmdbId)
            } catch (err) {
                if (err instanceof Error && err.name === "AbortError") {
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
            sourcesReadyForTmdb !== tmdbId ||
            isIframeSource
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
                if (err instanceof Error && err.name === "AbortError") {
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
        isIframeSource,
        API_URL,
    ])

    // Configurar la reproducción MP4 o HLS.
    useEffect(() => {
        const video = videoRef.current

        if (!video || !active || !streamUrl || isIframeSource) {
            return
        }

        let hls: Hls | null = null
        let parsingRecoveryAttempts = 0
        
        const MAX_PARSING_RECOVERY_ATTEMPTS = 1

        setIsLoading(true)
        setError(false)

        if (streamFormat === "hls") {
            if (Hls.isSupported()) {
                hls = new Hls({
                    enableWorker: true,
                    debug: false,
                    autoStartLoad: false,
                })
                
                hlsRef.current = hls

                // Registrar eventos antes de iniciar la carga.
                
hls.on(Hls.Events.ERROR, (_event, data: ErrorData) => {
    if (data.fatal) {
        console.error("[HLS ERROR]", {
            type: data.type,
            details: data.details,
            fatal: data.fatal,
            reason: data.reason,
            error: data.error,
            response: data.response,
            frag: data.frag
                ? {
                    url: data.frag.url,
                    start: data.frag.start,
                    duration: data.frag.duration,
                    sn: data.frag.sn,
                    level: data.frag.level,
                    type: data.frag.type,
                }
                : undefined,
            stats: data.frag?.stats,
        })
    }
    

    // PRUEBA EXPERIMENTAL:
    // Saltar un fragmento con errores de parsing en Cuevana Pro.
    if (
        data.fatal &&
        data.details === "fragParsingError" &&
        isCuevanaSource &&
        data.frag &&
        parsingRecoveryAttempts < MAX_PARSING_RECOVERY_ATTEMPTS
    ) {
        parsingRecoveryAttempts++

        const nextStart =
            data.frag.start + data.frag.duration + 0.05

        console.warn("[HLS EXPERIMENTAL RECOVERY]", {
            failedFragment: data.frag.sn,
            failedStart: data.frag.start,
            failedDuration: data.frag.duration,
            nextStart,
            attempt: parsingRecoveryAttempts,
        })

        hls?.startLoad(nextStart)
        return
    }

    if (data.fatal) {
        console.error("[HLS FATAL]", data)
        setError(true)
        setIsLoading(false)
        video.pause()
    }
})


                hls.on(
                    Hls.Events.FRAG_CHANGED,
                    (_event, data: FragChangedData) => {
                        console.info("[HLS FRAG CHANGED]", {
                            start: data.frag.start,
                            duration: data.frag.duration,
                            sn: data.frag.sn,
                        })
                    }
                )

                hls.on(
                    Hls.Events.FRAG_LOAD_EMERGENCY_ABORTED,
                    (_event, data: FragLoadEmergencyAbortedData) => {
                        console.warn("[HLS FRAG ABORTED]", data.frag)
                    }
                )

                hls.on(
                    Hls.Events.FRAG_PARSING_INIT_SEGMENT,
                    (_event, data: FragParsingInitSegmentData) => {
                        console.info("[HLS INIT SEGMENT]", data)
                    }
                )

                hls.on(
                    Hls.Events.FRAG_PARSED,
                    (_event, data: FragParsedData) => {
                        console.info("[HLS FRAG PARSED]", {
                            fragment: data.frag.sn,
                            level: data.frag.level,
                            part: data.part,
                        })
                    }
                )

                hls.loadSource(streamUrl)
                hls.attachMedia(video)
            } else if (
                video.canPlayType("application/vnd.apple.mpegurl") !== ""
            ) {
                video.src = streamUrl
                video.load()
            } else {
                console.error("Este dispositivo no soporta reproducción HLS")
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
                hlsRef.current = null
            }

            video.removeAttribute("src")
            video.load()
        }
    }, [
        active,
        streamUrl,
        streamFormat,
        isIframeSource,
        isCuevanaSource,
    ])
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
            hlsRef.current?.startLoad()
        }
        
        const handlePause = () => {
            setIsPlaying(false)
            hlsRef.current?.stopLoad()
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
        if (!sourceId || sourceId === selectedSourceId) {
            return
        }

        const video = videoRef.current

        pendingSeekRef.current = video?.currentTime ?? 0
        pendingResumeRef.current = Boolean(video && !video.paused)

        const nextSource = sources.find(
            source => source.id === sourceId
        )

        if (nextSource?.deliveryType === "iframe") {
            setStreamUrl(undefined)
            setStreamFormat("mp4")
            setIsLoading(false)
            setIsPlaying(false)
            setError(false)

            pendingSeekRef.current = 0
            pendingResumeRef.current = false

            video?.pause()

            if (video) {
                video.removeAttribute("src")
                video.load()
            }
        }

        setSelectedSourceId(sourceId)
    }

    const openSourceMenu = () => {
        if (sources.length === 0 || isLoadingSources) return

        const currentIndex = sources.findIndex(
            source => source.id === selectedSourceId
        )

        savedNavigationStateRef.current = navigation.captureState()

        navigation.suppress()

        sourceMenuOpenRef.current = true

        setSourceMenuIndex(currentIndex >= 0 ? currentIndex : 0)
        setIsSourceMenuOpen(true)
        setShowControls(true)

        if (controlsTimerRef.current) {
            clearTimeout(controlsTimerRef.current)
        }

        window.dispatchEvent(
            new CustomEvent("drmovies:source-menu-state", {
                detail: { open: true },
            })
        )
    }

    const closeSourceMenu = () => {
        if (!sourceMenuOpenRef.current) return

        sourceMenuOpenRef.current = false
        setIsSourceMenuOpen(false)

        window.dispatchEvent(
            new CustomEvent("drmovies:source-menu-state", {
                detail: { open: false },
            })
        )

        navigation.resume()

        if (savedNavigationStateRef.current) {
            navigation.restoreState(savedNavigationStateRef.current)
            savedNavigationStateRef.current = null
        }

        resetControlsTimer()
    }

    const confirmSourceSelection = () => {
        const source = sources[sourceMenuIndex]

        if (!source) return

        closeSourceMenu()
        changeSource(source.id)
    }

    useEffect(() => {
        const handleExternalBack = () => {
            closeSourceMenu()
        }

        window.addEventListener(
            "drmovies:source-menu-back",
            handleExternalBack
        )

        return () => {
            window.removeEventListener(
                "drmovies:source-menu-back",
                handleExternalBack
            )
        }
    }, [])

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
        const container = playerRef.current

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
            if (isPlaying && !sourceMenuOpenRef.current) {
                setShowControls(false)
            }
        }, 3000)
    }

    useEffect(() => {
        const handleSourceMenuKeyDown = (event: KeyboardEvent) => {
            if (!sourceMenuOpenRef.current) return

            const handledKeys = [
                "ArrowUp",
                "ArrowDown",
                "Enter",
                "Escape",
            ]

            if (!handledKeys.includes(event.key)) return

            event.preventDefault()
            event.stopPropagation()
            event.stopImmediatePropagation()

            if (event.key === "ArrowDown") {
                setSourceMenuIndex(index =>
                    Math.min(index + 1, sources.length - 1)
                )
            }

            if (event.key === "ArrowUp") {
                setSourceMenuIndex(index =>
                    Math.max(index - 1, 0)
                )
            }

            if (event.key === "Enter") {
                confirmSourceSelection()
            }

            if (event.key === "Escape") {
                closeSourceMenu()
            }
        }

        window.addEventListener(
            "keydown",
            handleSourceMenuKeyDown,
            true
        )

        return () => {
            window.removeEventListener(
                "keydown",
                handleSourceMenuKeyDown,
                true
            )
        }
    }, [sources, sourceMenuIndex, selectedSourceId])

    return (
        <div className={styles.container}>
            <div
                ref={playerRef}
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
                    style={{
                        display: isIframeSource ? "none" : "block",
                    }}
                />

                {isIframeSource && selectedSource?.embedUrl && (
                    <iframe
                        className={styles.embedFrame}
                        src={selectedSource.embedUrl}
                        title={`Reproductor de ${title}`}
                        allow="autoplay; fullscreen; picture-in-picture"
                        allowFullScreen
                    />
                )}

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
                        {!isIframeSource && (
                            <>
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
                            </>
                        )}

                        <button
                            type="button"
                            className={styles.sourceSelector}
                            onClick={() => {
                                if (isSourceMenuOpen) {
                                    closeSourceMenu()
                                } else {
                                    openSourceMenu()
                                }
                            }}
                            disabled={isLoadingSources || sources.length === 0}
                            aria-label="Seleccionar calidad y proveedor"
                            aria-expanded={isSourceMenuOpen}
                            data-tv-focusable
                        >
                            <i className="bi bi-sliders"></i>
                            {" "}
                            {selectedSource
                                ? `${selectedSource.quality} · ${selectedSource.pluginName}`
                                : "Servidores"}
                            <i className="bi bi-chevron-down"></i>
                        </button>

                        {isSourceMenuOpen && (
                            <div
                                className={styles.sourceMenu}
                                role="listbox"
                                aria-label="Fuentes disponibles"
                            >
                                <div className={styles.sourceMenuTitle}>
                                    Elegir servidor y calidad
                                </div>

                                {sources.map((source, index) => (
                                    <button
                                        key={source.id}
                                        type="button"
                                        role="option"
                                        aria-selected={source.id === selectedSourceId}
                                        className={`${styles.sourceOption} ${
                                            index === sourceMenuIndex
                                                ? styles.sourceOptionFocused
                                                : ""
                                        }`}
                                        onMouseEnter={() => setSourceMenuIndex(index)}
                                        onClick={() => {
                                            setSourceMenuIndex(index)
                                            closeSourceMenu()
                                            changeSource(source.id)
                                        }}
                                    >
                                        <span>
                                            {source.quality} · {source.pluginName}
                                            <small>
                                                {source.language} · {source.format}
                                            </small>
                                        </span>

                                        {source.id === selectedSourceId && (
                                            <i className="bi bi-check-circle-fill"></i>
                                        )}
                                    </button>
                                ))}

                                <div className={styles.sourceMenuHint}>
                                    ↑ ↓ Navegar · OK Seleccionar · Atrás Cerrar
                                </div>
                            </div>
                        )}

                        {!isIframeSource && (
                            <>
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
                            </>
                        )}
                    </TvRegion>
                )}
            </div>
        </div>
    )
}