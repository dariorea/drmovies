import { useEffect, useRef, useState } from "react"
import shaka from "shaka-player"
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
        sourceId?: string
        format?: string
    }
    fallback?: {
        attemptedSourceIds?: string[]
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

interface ShakaErrorLike {
    code?: number
    data?: unknown[]
    severity?: number
    [key: string]: unknown
}

// Shaka 5.x expone el código y, para BAD_HTTP_STATUS (1001),
// el texto HTTP en data[2]. Solo activamos fallback cuando el backend
// identifica expresamente una playlist vacía o Shaka devuelve 4053.
function isCuevanaEmptyPlaylistError(error: unknown): boolean {
    if (!error || typeof error !== "object") {
        return false
    }

    const shakaError = error as ShakaErrorLike

    if (shakaError.code === 4053) {
        return true
    }

    if (
        shakaError.code !== 1001 ||
        !Array.isArray(shakaError.data)
    ) {
        return false
    }

    const responseText = shakaError.data[2]

    if (typeof responseText !== "string") {
        return false
    }

    try {
        const response = JSON.parse(responseText) as {
            code?: string
        }

        return response.code === "CUEVANA_EMPTY_PLAYLIST"
    } catch {
        return /"code"\s*:\s*"CUEVANA_EMPTY_PLAYLIST"/.test(responseText)
    }
}

export const MoviePlayer = ({
    tmdbId,
    title,
    active,
}: MoviePlayerProps) => {
    const videoRef = useRef<HTMLVideoElement | null>(null)
    const playerRef = useRef<HTMLDivElement | null>(null)
    const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const pendingSeekRef = useRef(0)
    const pendingResumeRef = useRef(false)

    const activeSessionIdRef = useRef<string | null>(null)
    const activeOriginalSourceIdRef = useRef("")
    const activeAttemptedSourceIdsRef = useRef<string[]>([])
    const attemptedSourceIdsRef = useRef<Set<string>>(new Set())
    const handledFallbackSourceIdsRef = useRef<Set<string>>(new Set())
    const fallbackInProgressRef = useRef(false)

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

    const [isLoadingSources, setIsLoadingSources] = useState(false)
    const [sourcesReadyForTmdb, setSourcesReadyForTmdb] = useState("")

    const navigation = useSpatialNavigation()

    const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false)
    const [sourceMenuIndex, setSourceMenuIndex] = useState(0)

    const sourceMenuOpenRef = useRef(false)
    const savedNavigationStateRef = useRef<
        ReturnType<typeof navigation.captureState> | null
    >(null)

    // Ante un error definitivo de playlist vacía, registra todos los
    // candidatos que el backend ya intentó y selecciona el siguiente.
    // Los errores de buffering, timeout o conexión no pasan por aquí.
    const tryAutomaticFallback = (failure: unknown): boolean => {
        if (!active || fallbackInProgressRef.current) {
            return fallbackInProgressRef.current
        }

        const video = videoRef.current
        const position = video?.currentTime ?? currentTime
        const wasPlaying = Boolean(isPlaying || (video && !video.paused))

        const attempted = new Set(attemptedSourceIdsRef.current)

        for (const sourceId of activeAttemptedSourceIdsRef.current) {
            attempted.add(sourceId)
        }

        const failedSourceId = activeOriginalSourceIdRef.current || selectedSourceId

        // Shaka puede informar el mismo 502 desde retry, error y catch.
        // Una fuente agotada solo debe cerrar el fallback una vez.
        if (
            failedSourceId &&
            handledFallbackSourceIdsRef.current.has(failedSourceId)
        ) {
            return true
        }

        if (failedSourceId) {
            attempted.add(failedSourceId)
        }

        attemptedSourceIdsRef.current = attempted

        const nextSource = sources.find(source =>
            source.status !== "unavailable" &&
            source.deliveryType !== "iframe" &&
            !attempted.has(source.id)
        )

        if (!nextSource) {
            if (failedSourceId) {
                handledFallbackSourceIdsRef.current.add(failedSourceId)
            }

            console.error(
                "[PLAYBACK FALLBACK] No quedan fuentes sin probar:",
                {
                    failedSourceId,
                    attemptedSourceIds: [...attempted],
                    failure,
                }
            )

            fallbackInProgressRef.current = false
            setIsLoading(false)
            setError(true)
            video?.pause()
            return true
        }

        pendingSeekRef.current = Math.max(0, position)
        pendingResumeRef.current = wasPlaying

        fallbackInProgressRef.current = true

        console.warn("[PLAYBACK FALLBACK] Probando otro servidor:", {
            failedSourceId,
            nextSourceId: nextSource.id,
            plugin: nextSource.pluginName,
            quality: nextSource.quality,
            excludedSourceIds: [...attempted],
        })

        setError(false)
        setIsLoading(true)
        video?.pause()
        setSelectedSourceId(nextSource.id)

        return true
    }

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

            activeSessionIdRef.current = null
            activeOriginalSourceIdRef.current = ""
            activeAttemptedSourceIdsRef.current = []
            attemptedSourceIdsRef.current = new Set()
            handledFallbackSourceIdsRef.current.clear()
            fallbackInProgressRef.current = false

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

            activeSessionIdRef.current = null
            activeOriginalSourceIdRef.current = ""
            activeAttemptedSourceIdsRef.current = []
            attemptedSourceIdsRef.current = new Set()
            handledFallbackSourceIdsRef.current.clear()
            fallbackInProgressRef.current = false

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

    // Crear una sesión utilizando la fuente seleccionada y excluir
    // los servidores que ya fallaron durante esta reproducción.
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
        let createdSessionId: string | null = null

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
                            excludeSourceIds: [
                                ...attemptedSourceIdsRef.current,
                            ],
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

                createdSessionId = data.session.id
                activeSessionIdRef.current = data.session.id

                activeOriginalSourceIdRef.current =
                    data.source?.sourceId ?? selectedSourceId

                activeAttemptedSourceIdsRef.current =
                    data.fallback?.attemptedSourceIds ?? [selectedSourceId]

                fallbackInProgressRef.current = false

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

                fallbackInProgressRef.current = false
                setError(true)
                setIsLoading(false)
            }
        }

        createPlaybackSession()

        return () => {
            controller.abort()

            if (createdSessionId) {
                if (activeSessionIdRef.current === createdSessionId) {
                    activeSessionIdRef.current = null
                }

                // keepalive permite enviar el cierre al desmontar el reproductor.
                void fetch(
                    `${API_URL}/api/playback/sessions/${encodeURIComponent(createdSessionId)}`,
                    {
                        method: "DELETE",
                        keepalive: true,
                    }
                ).catch(err => {
                    console.warn(
                        "[PLAYBACK SESSION] No se pudo enviar el cierre:",
                        err
                    )
                })
            }
        }
    }, [
        active,
        tmdbId,
        selectedSourceId,
        sourcesReadyForTmdb,
        isIframeSource,
        API_URL,
    ])

    // Configurar la reproducción MP4 o HLS con Shaka Player.
    useEffect(() => {
        const video = videoRef.current

        if (!video || !active || !streamUrl || isIframeSource) {
            return
        }

        let player: shaka.Player | null = null
        let networkingEngine: any = null
        let cancelled = false

        setIsLoading(true)
        setError(false)

        const handleShakaError = (event: Event) => {
            if (cancelled) return

            const shakaError = (
                event as Event & { detail?: shaka.util.Error }
            ).detail

            console.error("[SHAKA PLAYER ERROR]", shakaError ?? event)

            if (
                shakaError &&
                isCuevanaEmptyPlaylistError(shakaError) &&
                tryAutomaticFallback(shakaError)
            ) {
                return
            }

            if (
                !shakaError ||
                shakaError.severity === shaka.util.Error.Severity.CRITICAL
            ) {
                setError(true)
                setIsLoading(false)
                video.pause()
            }
        }

        // Shaka puede reintentar un HTTP 502 antes de emitir el error final.
        // El evento retry conserva el cuerpo de respuesta en error.data[2].
        const handleNetworkingRetry = (event: Event) => {
            if (cancelled) return

            const retryEvent = event as Event & {
                error?: ShakaErrorLike
                preventDefault?: () => void
            }

            if (
                retryEvent.error &&
                isCuevanaEmptyPlaylistError(retryEvent.error)
            ) {
                retryEvent.preventDefault?.()
                tryAutomaticFallback(retryEvent.error)
            }
        }

        const handleLargeGap = (event: Event) => {
            const gapEvent = event as Event & {
                currentTime?: number
                gapSize?: number
            }

            console.warn("[SHAKA LARGE GAP]", {
                currentTime: gapEvent.currentTime,
                gapSize: gapEvent.gapSize,
                videoTime: video.currentTime,
            })
        }

        const handleGapJumped = () => {
            const ranges = Array.from(
                { length: video.buffered.length },
                (_, i) => ({
                    start: Number(video.buffered.start(i).toFixed(3)),
                    end: Number(video.buffered.end(i).toFixed(3)),
                })
            )

            const gaps = ranges.slice(1).map((range, i) => ({
                from: ranges[i].end,
                to: range.start,
                duration: Number(
                    (range.start - ranges[i].end).toFixed(3)
                ),
            }))

            console.warn("[SHAKA GAP JUMPED]", JSON.stringify({
                currentTime: Number(video.currentTime.toFixed(3)),
                ranges,
                gaps,
            }, null, 2))
        }

        const handleStallDetected = () => {
            console.warn("[SHAKA STALL DETECTED]", {
                currentTime: video.currentTime,
                readyState: video.readyState,
                paused: video.paused,
            })
        }

        const handleVideoSeeking = () => {
            console.warn("[VIDEO SEEKING]", {
                currentTime: video.currentTime,
                readyState: video.readyState,
            })
        }

        const setupPlayback = async () => {
            if (streamFormat === "hls") {
                try {
                    shaka.polyfill.installAll()

                    if (!shaka.Player.isBrowserSupported()) {
                        if (
                            video.canPlayType("application/vnd.apple.mpegurl") !== ""
                        ) {
                            video.src = streamUrl
                            video.load()
                            return
                        }

                        throw new Error(
                            "Este dispositivo no es compatible con Shaka Player"
                        )
                    }

                    player = new shaka.Player()
                    networkingEngine = player.getNetworkingEngine()
                    networkingEngine?.addEventListener(
                        "retry",
                        handleNetworkingRetry
                    )

                    player.configure({
                        manifest: {
                            hls: {
                                sequenceMode: true,
                            },
                        },
                    })

                    player.addEventListener("error", handleShakaError)
                    player.addEventListener("largegap", handleLargeGap)
                    player.addEventListener("gapjumped", handleGapJumped)
                    player.addEventListener("stalldetected", handleStallDetected)

                    video.addEventListener("seeking", handleVideoSeeking)

                    await player.attach(video)

                    if (cancelled) {
                        return
                    }

                    await player.load(streamUrl)

                    if (!cancelled) {
                        console.info("[SHAKA] Manifiesto HLS cargado correctamente")
                    }

                } catch (err) {
                    if (cancelled) {
                        return
                    }

                    console.error("[SHAKA] No se pudo cargar el stream:", err)

                    if (isCuevanaEmptyPlaylistError(err) && tryAutomaticFallback(err)) {
                        return
                    }

                    setError(true)
                    setIsLoading(false)
                    video.pause()
                }

                return
            }

            // MP4 directo: se mantiene la reproducción nativa del navegador.
            video.src = streamUrl
            video.load()
        }

        void setupPlayback()

        return () => {
            cancelled = true
            video.pause()

            if (networkingEngine) {
                networkingEngine.removeEventListener(
                    "retry",
                    handleNetworkingRetry
                )
                networkingEngine = null
            }

            if (player) {
                player.removeEventListener("error", handleShakaError)
                player.removeEventListener("largegap", handleLargeGap)
                player.removeEventListener("gapjumped", handleGapJumped)
                player.removeEventListener("stalldetected", handleStallDetected)

                video.removeEventListener("seeking", handleVideoSeeking)

                void player.destroy().catch(err => {
                    console.warn("[SHAKA] Error al destruir el reproductor:", err)
                })

                player = null
            } else {
                video.removeAttribute("src")
                video.load()
            }
        }
    }, [
        active,
        streamUrl,
        streamFormat,
        isIframeSource,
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
            if (!active || fallbackInProgressRef.current) return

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

    // Cambiar de proveedor o calidad manualmente.
    const changeSource = (sourceId: string) => {
        if (!sourceId || sourceId === selectedSourceId) {
            return
        }

        const video = videoRef.current

        pendingSeekRef.current = video?.currentTime ?? 0
        pendingResumeRef.current = Boolean(video && !video.paused)

        // Una selección manual inicia un nuevo ciclo de intentos.
        attemptedSourceIdsRef.current = new Set()
        handledFallbackSourceIdsRef.current.clear()
        activeAttemptedSourceIdsRef.current = []
        activeOriginalSourceIdRef.current = sourceId
        fallbackInProgressRef.current = false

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
                        <span>
                            {fallbackInProgressRef.current
                                ? "Probando otro servidor..."
                                : "Cargando..."}
                        </span>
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
