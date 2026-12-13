import { spawn, spawnSync } from "node:child_process";
import {
    mkdtemp,
    readFile,
    rm,
    stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
    getPlaybackSession,
} from "./playback-session.service.js";

const NORMALIZER_PREFIX = "drmovies-cuevana-";
const READY_TIMEOUT_MS = 45000;
const POLL_INTERVAL_MS = 150;
const CLEANUP_INTERVAL_MS = 60000;
const MAX_LOG_BYTES = 12000;
const TERMINATE_GRACE_MS = 3000;

const sessions = new Map();
const pendingStarts = new Map();
const failedSessions = new Map();

let cachedHlsDemuxerOptions = null;

function createNormalizerError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function isEmptyPlaylist(stderr) {
    return /empty playlist/i.test(String(stderr ?? ""));
}

function getNormalizerErrorCode(error, stderr) {
    if (
        error?.code === "CUEVANA_EMPTY_PLAYLIST" ||
        isEmptyPlaylist(stderr)
    ) {
        return "CUEVANA_EMPTY_PLAYLIST";
    }

    const knownCodes = new Set([
        "CUEVANA_NORMALIZER_BUSY",
        "CUEVANA_NORMALIZER_START_TIMEOUT",
        "CUEVANA_NORMALIZER_EXITED_EARLY",
        "CUEVANA_NORMALIZER_FAILED",
        "CUEVANA_SESSION_CLOSED",
        "SESSION_NOT_FOUND",
    ]);

    return knownCodes.has(error?.code)
        ? error.code
        : "CUEVANA_NORMALIZER_FAILED";
}

function getHlsDemuxerCompatibilityArgs() {
    if (cachedHlsDemuxerOptions !== null) {
        return [...cachedHlsDemuxerOptions];
    }

    let help = "";

    try {
        const result = spawnSync(
            getFfmpegPath(),
            ["-hide_banner", "-h", "demuxer=hls"],
            {
                encoding: "utf8",
                timeout: 5000,
                maxBuffer: 1024 * 1024,
                windowsHide: true,
            }
        );

        help = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    } catch (error) {
        console.warn("[CUEVANA FFMPEG HLS CAPABILITIES]", {
            message: error.message,
        });
    }

    const args = [];

    const supportsAllowedSegmentExtensions =
        /-allowed_segment_extensions\b/.test(help);

    const supportsExtensionPicky =
        /-extension_picky\b/.test(help);

    if (supportsAllowedSegmentExtensions) {
        args.push("-allowed_segment_extensions", "ALL");
    }

    if (supportsExtensionPicky) {
        args.push("-extension_picky", "0");
    }

    cachedHlsDemuxerOptions = args;

    console.log("[CUEVANA FFMPEG HLS CAPABILITIES]", {
        supportsAllowedSegmentExtensions,
        supportsExtensionPicky,
    });

    return [...cachedHlsDemuxerOptions];
}

function getMaxConcurrentJobs() {
    const value = Number.parseInt(
        process.env.CUEVANA_FFMPEG_MAX_JOBS ?? "1",
        10
    );

    return Number.isFinite(value) && value > 0
        ? Math.min(value, 2)
        : 1;
}

function getFfmpegPath() {
    return process.env.FFMPEG_PATH || "ffmpeg";
}

function getInternalInputUrl(sessionId) {
    const port = Number.parseInt(
        process.env.PORT ?? "3000",
        10
    );

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("INVALID_INTERNAL_PORT");
    }

    return `http://127.0.0.1:${port}/api/playback/sessions/${encodeURIComponent(sessionId)}/original`;
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function appendLog(state, chunk) {
    state.stderr += chunk.toString("utf8");

    if (state.stderr.length > MAX_LOG_BYTES) {
        state.stderr = state.stderr.slice(-MAX_LOG_BYTES);
    }
}

async function countPlaylistSegments(playlistPath) {
    try {
        const content = await readFile(playlistPath, "utf8");

        if (!content.trimStart().startsWith("#EXTM3U")) {
            return 0;
        }

        return content
            .split(/\r?\n/)
            .filter(line => {
                const value = line.trim();
                return value && !value.startsWith("#");
            }).length;
    } catch {
        return 0;
    }
}

function buildFfmpegArgs(inputUrl, outputDirectory) {
    const playlistPath = path.join(
        outputDirectory,
        "index.m3u8"
    );

    const segmentPattern = path.join(
        outputDirectory,
        "segment_%06d.ts"
    );

    const crf = String(
        Math.max(
            20,
            Math.min(
                30,
                Number.parseInt(
                    process.env.CUEVANA_FFMPEG_CRF ?? "23",
                    10
                ) || 23
            )
        )
    );

    const preset =
        process.env.CUEVANA_FFMPEG_PRESET || "ultrafast";

    return [
        "-hide_banner",
        "-nostdin",
        "-loglevel", "warning",

        "-protocol_whitelist", "file,http,tcp,crypto,data",
        "-allowed_extensions", "ALL",
        ...getHlsDemuxerCompatibilityArgs(),

        "-fflags", "+genpts",
        "-i", inputUrl,

        "-map", "0:v:0",
        "-map", "0:a:0?",
        "-sn",
        "-dn",

        "-c:v", "libx264",
        "-preset", preset,
        "-tune", "zerolatency",
        "-crf", crf,
        "-pix_fmt", "yuv420p",
        "-vsync", "cfr",
        "-threads", "2",
        "-g", "96",
        "-keyint_min", "96",
        "-sc_threshold", "0",
        "-force_key_frames", "expr:gte(t,n_forced*4)",

        "-c:a", "copy",
        "-max_muxing_queue_size", "2048",

        "-f", "hls",
        "-hls_time", "4",
        "-hls_list_size", "0",
        "-hls_playlist_type", "event",
        "-hls_flags", "independent_segments+temp_file",
        "-hls_segment_filename", segmentPattern,
        "-y",
        playlistPath,
    ];
}

async function waitForChildClose(state, timeoutMs) {
    if (!state.child || state.closed) {
        return true;
    }

    const child = state.child;

    const closed = new Promise(resolve => {
        const finish = () => resolve(true);
        child.once("close", finish);
        child.once("error", finish);
    });

    return Promise.race([
        closed,
        delay(timeoutMs).then(() => false),
    ]);
}

async function terminateChild(state) {
    const child = state.child;

    if (!child || state.closed) {
        return true;
    }

    try {
        child.kill("SIGTERM");
    } catch (error) {
        console.warn("[CUEVANA NORMALIZER SIGTERM]", {
            sessionId: state.sessionId,
            message: error.message,
        });
    }

    let closed = await waitForChildClose(
        state,
        TERMINATE_GRACE_MS
    );

    if (!closed && !state.closed) {
        try {
            child.kill("SIGKILL");
        } catch (error) {
            console.warn("[CUEVANA NORMALIZER SIGKILL]", {
                sessionId: state.sessionId,
                message: error.message,
            });
        }

        closed = await waitForChildClose(state, TERMINATE_GRACE_MS);
    }

    return closed || state.closed;
}

async function stopState(state, reason = "cleanup") {
    if (!state) return false;

    if (state.stopPromise) {
        return state.stopPromise;
    }

    state.stopPromise = (async () => {
        state.stopping = true;
        state.stopReason = reason;

        console.log("[CUEVANA NORMALIZER STOP]", {
            sessionId: state.sessionId,
            reason,
            pid: state.child?.pid ?? null,
        });

        const processStopped = await terminateChild(state);

        // No borramos archivos mientras FFmpeg todavía podría escribirlos.
        // Un proceso que no muere debe seguir ocupando el slot de concurrencia.
        if (!processStopped) {
            console.error("[CUEVANA NORMALIZER STOP TIMEOUT]", {
                sessionId: state.sessionId,
                pid: state.child?.pid ?? null,
            });

            state.stopPromise = null;
            return false;
        }

        if (state.directory) {
            try {
                await rm(state.directory, {
                    recursive: true,
                    force: true,
                });
            } catch (error) {
                console.warn("[CUEVANA NORMALIZER CLEANUP]", {
                    sessionId: state.sessionId,
                    message: error.message,
                    directory: state.directory,
                });
            }
        }

        if (sessions.get(state.sessionId) === state) {
            sessions.delete(state.sessionId);
        }

        console.log("[CUEVANA NORMALIZER STOPPED]", {
            sessionId: state.sessionId,
            closed: state.closed,
            exitCode: state.exitCode,
        });

        return true;
    })();

    return state.stopPromise;
}

async function startState(sessionId) {
    const inputUrl = getInternalInputUrl(sessionId);

    // Los estados que están terminando también ocupan el slot: no iniciamos
    // otro FFmpeg hasta confirmar que el proceso anterior cerró.
    const activeJobs = [...sessions.values()].filter(
        state => state.child && !state.closed
    ).length;

    if (activeJobs >= getMaxConcurrentJobs()) {
        throw createNormalizerError(
            "CUEVANA_NORMALIZER_BUSY",
            "CUEVANA_NORMALIZER_BUSY"
        );
    }

    const directory = await mkdtemp(
        path.join(os.tmpdir(), NORMALIZER_PREFIX)
    );

    const state = {
        sessionId,
        directory,
        playlistPath: path.join(directory, "index.m3u8"),
        child: null,
        closed: false,
        exitCode: null,
        error: null,
        stderr: "",
        ready: false,
        stopping: false,
        stopPromise: null,
        createdAt: Date.now(),
        lastAccessAt: Date.now(),
    };

    sessions.set(sessionId, state);

    const args = buildFfmpegArgs(inputUrl, directory);

    console.log("[CUEVANA NORMALIZER START]", {
        sessionId,
        ffmpeg: getFfmpegPath(),
        preset: process.env.CUEVANA_FFMPEG_PRESET || "ultrafast",
        crf: process.env.CUEVANA_FFMPEG_CRF || "23",
        maxConcurrentJobs: getMaxConcurrentJobs(),
    });

    try {
        const child = spawn(getFfmpegPath(), args, {
            stdio: ["ignore", "ignore", "pipe"],
            windowsHide: true,
        });

        state.child = child;

        child.stderr.on("data", chunk => {
            appendLog(state, chunk);
        });

        child.once("error", error => {
            state.error = error;
            state.closed = true;

            console.error("[CUEVANA NORMALIZER SPAWN ERROR]", {
                sessionId,
                message: error.message,
            });
        });

        child.once("close", (code, signal) => {
            state.closed = true;
            state.exitCode = code;

            if (code !== 0 && !state.stopping) {
                const emptyPlaylist = isEmptyPlaylist(state.stderr);

                state.error = createNormalizerError(
                    emptyPlaylist
                        ? "FFmpeg recibió una playlist sin segmentos multimedia"
                        : `FFMPEG_EXIT_${code ?? signal ?? "UNKNOWN"}`,
                    emptyPlaylist
                        ? "CUEVANA_EMPTY_PLAYLIST"
                        : "CUEVANA_NORMALIZER_FAILED"
                );
            }

            console.log("[CUEVANA NORMALIZER EXIT]", {
                sessionId,
                code,
                signal,
                errorCode: state.error?.code ?? null,
                emptyPlaylist: isEmptyPlaylist(state.stderr),
                stderr: state.stderr.slice(-3000),
            });
        });

    } catch (error) {
        state.error = error;
        state.closed = true;
        sessions.delete(sessionId);

        try {
            await rm(directory, {
                recursive: true,
                force: true,
            });
        } catch {
            // Conservamos el error original.
        }

        throw error;
    }

    return state;
}

async function waitUntilReady(state) {
    const deadline = Date.now() + READY_TIMEOUT_MS;

    while (Date.now() < deadline) {
        if (state.stopping) {
            throw createNormalizerError(
                "CUEVANA_SESSION_CLOSED",
                "CUEVANA_SESSION_CLOSED"
            );
        }

        if (state.error) {
            const errorCode = getNormalizerErrorCode(
                state.error,
                state.stderr
            );

            throw createNormalizerError(
                `CUEVANA_NORMALIZER_FAILED: ${state.error.message}\n${state.stderr}`,
                errorCode
            );
        }

        const segments = await countPlaylistSegments(
            state.playlistPath
        );

        if (segments >= 1) {
            state.ready = true;
            return state.playlistPath;
        }

        if (state.closed) {
            const emptyPlaylist = isEmptyPlaylist(state.stderr);

            throw createNormalizerError(
                `CUEVANA_NORMALIZER_EXITED_EARLY: ${state.exitCode}\n${state.stderr}`,
                emptyPlaylist
                    ? "CUEVANA_EMPTY_PLAYLIST"
                    : "CUEVANA_NORMALIZER_EXITED_EARLY"
            );
        }

        await delay(POLL_INTERVAL_MS);
    }

    throw createNormalizerError(
        `CUEVANA_NORMALIZER_START_TIMEOUT\n${state.stderr}`,
        "CUEVANA_NORMALIZER_START_TIMEOUT"
    );
}

export async function ensureCuevanaHlsNormalized(sessionId) {
    const id = String(sessionId);

    if (!getPlaybackSession(id)) {
        throw createNormalizerError(
            "SESSION_NOT_FOUND",
            "SESSION_NOT_FOUND"
        );
    }

    const previousFailure = failedSessions.get(id);

    if (previousFailure) {
        throw createNormalizerError(
            previousFailure.message,
            previousFailure.code
        );
    }

    let state = sessions.get(id);

    if (!state) {
        let startPromise = pendingStarts.get(id);

        if (!startPromise) {
            startPromise = startState(id);
            pendingStarts.set(id, startPromise);
        }

        try {
            state = await startPromise;
        } finally {
            if (pendingStarts.get(id) === startPromise) {
                pendingStarts.delete(id);
            }
        }
    }

    if (!getPlaybackSession(id)) {
        if (state) {
            await stopState(state, "session_closed_during_start");
        }

        throw createNormalizerError(
            "SESSION_NOT_FOUND",
            "SESSION_NOT_FOUND"
        );
    }

    if (!state || state.stopping) {
        throw createNormalizerError(
            "CUEVANA_SESSION_CLOSED",
            "CUEVANA_SESSION_CLOSED"
        );
    }

    state.lastAccessAt = Date.now();

    try {
        if (state.error) {
            const errorCode = getNormalizerErrorCode(
                state.error,
                state.stderr
            );

            throw createNormalizerError(
                `CUEVANA_NORMALIZER_FAILED: ${state.error.message}\n${state.stderr}`,
                errorCode
            );
        }

        if (state.ready) {
            return state.playlistPath;
        }

        return await waitUntilReady(state);

    } catch (error) {
        const errorCode = getNormalizerErrorCode(
            error,
            state.stderr
        );

        // Guardamos el fallo antes de limpiar, para que otras peticiones
        // simultáneas no reinicien el mismo HLS que ya falló.
        failedSessions.set(id, {
            message: error.message,
            code: errorCode,
        });

        await stopState(state, "normalizer_failed");

        throw createNormalizerError(
            error.message,
            errorCode
        );
    }
}

// Cierra un normalizador asociado a una sesión terminada.
// También espera un arranque que estuviera en curso.
export async function stopCuevanaHlsNormalized(sessionId) {
    const id = String(sessionId);
    const pendingStart = pendingStarts.get(id);

    if (pendingStart) {
        try {
            await pendingStart;
        } catch {
            // El proceso pudo no llegar a iniciarse.
        }
    }

    const state = sessions.get(id);

    if (state) {
        const stopped = await stopState(state, "session_closed");

        if (!stopped) {
            throw createNormalizerError(
                "No se pudo detener FFmpeg de forma segura",
                "CUEVANA_NORMALIZER_STOP_TIMEOUT"
            );
        }
    }

    failedSessions.delete(id);
}

export async function getCuevanaNormalizedFile(
    sessionId,
    filename
) {
    if (
        typeof filename !== "string" ||
        !/^[a-zA-Z0-9._-]+$/.test(filename) ||
        filename.includes("..") ||
        !filename.endsWith(".ts")
    ) {
        return null;
    }

    const state = sessions.get(sessionId);

    if (
        !state ||
        state.stopping ||
        state.error
    ) {
        return null;
    }

    state.lastAccessAt = Date.now();

    const filePath = path.join(
        state.directory,
        filename
    );

    try {
        const fileStat = await stat(filePath);

        if (!fileStat.isFile() || fileStat.size <= 0) {
            return null;
        }

        return filePath;
    } catch {
        return null;
    }
}

async function cleanupExpiredStates() {
    for (const [sessionId, state] of sessions.entries()) {
        const session = getPlaybackSession(sessionId);

        if (!session || session.expiresAt <= Date.now()) {
            await stopState(state, "session_expired");
            failedSessions.delete(sessionId);
        }
    }

    for (const sessionId of failedSessions.keys()) {
        if (!getPlaybackSession(sessionId)) {
            failedSessions.delete(sessionId);
        }
    }
}

const cleanupTimer = setInterval(() => {
    cleanupExpiredStates().catch(error => {
        console.error("[CUEVANA NORMALIZER CLEANUP ERROR]", {
            message: error.message,
        });
    });
}, CLEANUP_INTERVAL_MS);

cleanupTimer.unref?.();
