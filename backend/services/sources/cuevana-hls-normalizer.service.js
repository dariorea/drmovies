import { spawn, spawnSync } from "node:child_process";
import {
    mkdtemp,
    readFile,
    rm,
    stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getPlaybackSession } from "./playback-session.service.js";

const NORMALIZER_PREFIX = "drmovies-cuevana-";
const READY_TIMEOUT_MS = 45000;
const POLL_INTERVAL_MS = 150;
const CLEANUP_INTERVAL_MS = 60000;
const MAX_LOG_BYTES = 12000;

const sessions = new Map();
const pendingStarts = new Map();
let cachedHlsDemuxerOptions = null;

// FFmpeg reciente separa allowed_segment_extensions de allowed_extensions.
// Las URL internas de DRMovies usan identificadores sin extensión, por eso
// desactivamos la comprobación estricta cuando la versión lo permite.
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
    const port = Number.parseInt(process.env.PORT ?? "3000", 10);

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
    const playlistPath = path.join(outputDirectory, "index.m3u8");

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

    const preset = process.env.CUEVANA_FFMPEG_PRESET || "ultrafast";

    return [
        "-hide_banner",
        "-nostdin",
        "-loglevel", "warning",

        // FFmpeg utiliza el proxy local validado de DRMovies.
        "-protocol_whitelist", "file,http,tcp,crypto,data",
        "-allowed_extensions", "ALL",

        // Compatibilidad con URL internas sin extensión.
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
                // Conservamos el audio original.
                "-c:a", "copy",
                "-max_muxing_queue_size", "2048",
        
                "-f", "hls",
                "-hls_time", "4",
                "-hls_list_size", "0",
        
                // EVENT permite ampliar progresivamente la lista HLS.
                "-hls_playlist_type", "event",
        
                "-hls_flags", "independent_segments+temp_file",
                "-hls_segment_filename", segmentPattern,
                "-y",
                playlistPath,
            ];
        }
        
        async function stopState(state, reason = "cleanup") {
            if (!state) return;
        
            state.stopping = true;
            state.stopReason = reason;
        
            if (state.child && !state.closed) {
                state.child.kill("SIGTERM");
        
                const killTimer = setTimeout(() => {
                    if (state.child && !state.closed) {
                        state.child.kill("SIGKILL");
                    }
                }, 5000);
        
                killTimer.unref?.();
            }
        
            if (state.directory) {
                try {
                    await rm(state.directory, {
                        recursive: true,
                        force: true,
                    });
                } catch (error) {
                    console.warn("[CUEVANA NORMALIZER CLEANUP]", {
                        message: error.message,
                        directory: state.directory,
                    });
                }
            }
        
            sessions.delete(state.sessionId);
        }
        
        async function startState(sessionId) {
            const inputUrl = getInternalInputUrl(sessionId);
        
            const activeJobs = [...sessions.values()].filter(
                state => state.child && !state.closed && !state.stopping
            ).length;
        
            if (activeJobs >= getMaxConcurrentJobs()) {
                throw new Error("CUEVANA_NORMALIZER_BUSY");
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
        
                child.stderr.on("data", chunk => appendLog(state, chunk));
        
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
                        state.error = new Error(
                            `FFMPEG_EXIT_${code ?? signal ?? "UNKNOWN"}`
                        );
                    }
        
                    console.log("[CUEVANA NORMALIZER EXIT]", {
                        sessionId,
                        code,
                        signal,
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
                    // No interrumpimos el error original por un fallo de limpieza.
                }
        
                throw error;
            }
        
            return state;
        }
        
        async function waitUntilReady(state) {
            const deadline = Date.now() + READY_TIMEOUT_MS;
        
            while (Date.now() < deadline) {
                if (state.error) {
                    throw new Error(
                        `CUEVANA_NORMALIZER_FAILED: ${state.error.message}\n${state.stderr}`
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
                    throw new Error(
                        `CUEVANA_NORMALIZER_EXITED_EARLY: ${state.exitCode}\n${state.stderr}`
                    );
                }
        
                await delay(POLL_INTERVAL_MS);
            }
        
            throw new Error(
                `CUEVANA_NORMALIZER_START_TIMEOUT\n${state.stderr}`
            );
        }
        export async function ensureCuevanaHlsNormalized(sessionId) {
            let state = sessions.get(sessionId);
        
            if (!state) {
                let startPromise = pendingStarts.get(sessionId);
        
                if (!startPromise) {
                    startPromise = startState(sessionId);
                    pendingStarts.set(sessionId, startPromise);
                }
        
                try {
                    state = await startPromise;
                } finally {
                    if (pendingStarts.get(sessionId) === startPromise) {
                        pendingStarts.delete(sessionId);
                    }
                }
            }
        
            state.lastAccessAt = Date.now();
        
            if (state.error) {
                throw new Error(
                    `CUEVANA_NORMALIZER_FAILED: ${state.error.message}\\n${state.stderr}`
                );
            }
        
            if (state.ready) {
                return state.playlistPath;
            }
        
            try {
                return await waitUntilReady(state);
            } catch (error) {
                state.error = error;
                state.stopping = true;
        
                if (state.child && !state.closed) {
                    state.child.kill("SIGTERM");
                }
        
                throw error;
            }
        }
        
        export async function getCuevanaNormalizedFile(sessionId, filename) {
            if (
                typeof filename !== "string" ||
                !/^[a-zA-Z0-9._-]+$/.test(filename) ||
                filename.includes("..") ||
                !filename.endsWith(".ts")
            ) {
                return null;
            }
        
            const state = sessions.get(sessionId);
        
            if (!state || state.stopping || state.error) {
                return null;
            }
        
            state.lastAccessAt = Date.now();
        
            const filePath = path.join(state.directory, filename);
        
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