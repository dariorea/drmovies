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

const NORMALIZER_PREFIX = "drmovies-seriesmetro-fastream-";
const READY_TIMEOUT_MS = 60000;
const POLL_INTERVAL_MS = 150;
const CLEANUP_INTERVAL_MS = 60000;
const MAX_LOG_BYTES = 10000;
const TERMINATE_GRACE_MS = 3000;

const sessions = new Map();
const pendingStarts = new Map();
const failedSessions = new Map();

let cachedHlsDemuxerOptions = null;

function createRemuxError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function getFfmpegPath() {
    return process.env.FFMPEG_PATH || "ffmpeg";
}

function getMaxConcurrentJobs() {
    const value = Number.parseInt(
        process.env.SERIESMETRO_FASTREAM_FFMPEG_MAX_JOBS ?? "1",
        10
    );

    return Number.isFinite(value) && value > 0
        ? Math.min(value, 2)
        : 1;
}

function getInternalInputUrl(sessionId) {
    const port = Number.parseInt(process.env.PORT ?? "3000", 10);

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw createRemuxError(
            "INVALID_INTERNAL_PORT",
            "SERIESMETRO_FASTREAM_REMUX_FAILED"
        );
    }

    return `http://127.0.0.1:${port}/api/playback/sessions/${encodeURIComponent(sessionId)}/original`;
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
        console.warn("[SERIESMETRO FASTREAM FFMPEG CAPABILITIES]", {
            message: error.message,
        });
    }

    const args = [];

    if (/-allowed_segment_extensions\b/.test(help)) {
        args.push("-allowed_segment_extensions", "ALL");
    }

    if (/-extension_picky\b/.test(help)) {
        args.push("-extension_picky", "0");
    }

    cachedHlsDemuxerOptions = args;

    console.log("[SERIESMETRO FASTREAM FFMPEG CAPABILITIES]", {
        supportsAllowedSegmentExtensions: /-allowed_segment_extensions\b/.test(help),
        supportsExtensionPicky: /-extension_picky\b/.test(help),
    });

    return [...cachedHlsDemuxerOptions];
}

function buildFfmpegArgs(inputUrl, outputDirectory) {
    const playlistPath = path.join(outputDirectory, "index.m3u8");
    const segmentPattern = path.join(outputDirectory, "segment_%06d.ts");

    const segmentDuration = String(
        Math.max(
            4,
            Math.min(
                10,
                Number.parseInt(
                    process.env.SERIESMETRO_FASTREAM_HLS_TIME ?? "4",
                    10
                ) || 4
            )
        )
    );

    return [
        "-hide_banner",
        "-nostdin",
        "-loglevel", "warning",

        "-protocol_whitelist", "file,http,https,tcp,tls,crypto,data",
        "-allowed_extensions", "ALL",
        ...getHlsDemuxerCompatibilityArgs(),

        "-i", inputUrl,

        "-map", "0:v:0",
        "-map", "0:a:0?",
        "-sn",
        "-dn",
        "-c", "copy",
        "-mpegts_flags", "+resend_headers",
        "-max_muxing_queue_size", "2048",

        "-f", "hls",
        "-hls_time", segmentDuration,
        "-hls_list_size", "0",
        "-hls_playlist_type", "event",
        "-hls_flags", "independent_segments+temp_file",
        "-hls_segment_filename", segmentPattern,
        "-y",
        playlistPath,
    ];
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

        return content.split(/\r?\n/).filter(line => {
            const value = line.trim();
            return value && !value.startsWith("#");
        }).length;
    } catch {
        return 0;
    }
}

async function waitForChildClose(state, timeoutMs) {
    if (!state.child || state.closed) return true;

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

    if (!child || state.closed) return true;

    try {
        child.kill("SIGTERM");
    } catch (error) {
        console.warn("[SERIESMETRO FASTREAM REMUX SIGTERM]", {
            sessionId: state.sessionId,
            message: error.message,
        });
    }

    let closed = await waitForChildClose(state, TERMINATE_GRACE_MS);

    if (!closed && !state.closed) {
        try {
            child.kill("SIGKILL");
        } catch (error) {
            console.warn("[SERIESMETRO FASTREAM REMUX SIGKILL]", {
                sessionId: state.sessionId,
                message: error.message,
            });
        }

        closed = await waitForChildClose(state, TERMINATE_GRACE_MS);
    }

    return closed || state.closed;
}

async function stopState(state, reason = "cleanup") {
    if (!state) return true;
    if (state.stopPromise) return state.stopPromise;

    state.stopPromise = (async () => {
        state.stopping = true;
        state.stopReason = reason;

        console.log("[SERIESMETRO FASTREAM REMUX STOP]", {
            sessionId: state.sessionId,
            reason,
            pid: state.child?.pid ?? null,
        });

        const processStopped = await terminateChild(state);

        // Never delete files while FFmpeg may still be writing to them.
        if (!processStopped) {
            console.error("[SERIESMETRO FASTREAM REMUX STOP TIMEOUT]", {
                sessionId: state.sessionId,
                pid: state.child?.pid ?? null,
            });

            state.stopPromise = null;
            return false;
        }

        if (state.directory) {
            try {
                await rm(state.directory, { recursive: true, force: true });
            } catch (error) {
                console.warn("[SERIESMETRO FASTREAM REMUX CLEANUP]", {
                    sessionId: state.sessionId,
                    message: error.message,
                });
            }
        }

        if (sessions.get(state.sessionId) === state) {
            sessions.delete(state.sessionId);
        }

        return true;
    })();

    return state.stopPromise;
}

async function startState(sessionId) {
    const activeJobs = [...sessions.values()].filter(
        state => state.child && !state.closed
    ).length;

    if (activeJobs >= getMaxConcurrentJobs()) {
        throw createRemuxError(
            "SERIESMETRO_FASTREAM_REMUX_BUSY",
            "SERIESMETRO_FASTREAM_REMUX_BUSY"
        );
    }

    const inputUrl = getInternalInputUrl(sessionId);
    const directory = await mkdtemp(path.join(os.tmpdir(), NORMALIZER_PREFIX));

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

    console.log("[SERIESMETRO FASTREAM REMUX START]", {
        sessionId,
        ffmpeg: getFfmpegPath(),
        segmentDuration: process.env.SERIESMETRO_FASTREAM_HLS_TIME || "4",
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

            console.error("[SERIESMETRO FASTREAM REMUX SPAWN ERROR]", {
                sessionId,
                message: error.message,
            });
        });

        child.once("close", (code, signal) => {
            state.closed = true;
            state.exitCode = code;

            if (code !== 0 && !state.stopping) {
                state.error = createRemuxError(
                    `FFMPEG_EXIT_${code ?? signal ?? "UNKNOWN"}`,
                    "SERIESMETRO_FASTREAM_REMUX_FAILED"
                );
            }

            console.log("[SERIESMETRO FASTREAM REMUX EXIT]", {
                sessionId,
                code,
                signal,
                errorCode: state.error?.code ?? null,
                stderr: state.stderr.slice(-2500),
            });
        });

    } catch (error) {
        state.error = error;
        state.closed = true;
        sessions.delete(sessionId);

        await rm(directory, { recursive: true, force: true }).catch(() => {});
        throw error;
    }

    return state;
}

async function waitUntilReady(state) {
    const deadline = Date.now() + READY_TIMEOUT_MS;

    while (Date.now() < deadline) {
        if (state.stopping) {
            throw createRemuxError(
                "SERIESMETRO_FASTREAM_SESSION_CLOSED",
                "SERIESMETRO_FASTREAM_SESSION_CLOSED"
            );
        }

        if (state.error) {
            throw createRemuxError(
                `SERIESMETRO_FASTREAM_REMUX_FAILED: ${state.error.message}\n${state.stderr}`,
                "SERIESMETRO_FASTREAM_REMUX_FAILED"
            );
        }

        const segments = await countPlaylistSegments(state.playlistPath);

        if (segments >= 1) {
            state.ready = true;
            return state.playlistPath;
        }

        if (state.closed) {
            throw createRemuxError(
                `SERIESMETRO_FASTREAM_REMUX_EXITED_EARLY: ${state.exitCode}\n${state.stderr}`,
                "SERIESMETRO_FASTREAM_REMUX_EXITED_EARLY"
            );
        }

        await delay(POLL_INTERVAL_MS);
    }

    throw createRemuxError(
        `SERIESMETRO_FASTREAM_REMUX_START_TIMEOUT\n${state.stderr}`,
        "SERIESMETRO_FASTREAM_REMUX_START_TIMEOUT"
    );
}

export async function ensureSeriesMetroFastreamHlsRemuxed(sessionId) {
    const id = String(sessionId);

    if (!getPlaybackSession(id)) {
        throw createRemuxError("SESSION_NOT_FOUND", "SESSION_NOT_FOUND");
    }

    const previousFailure = failedSessions.get(id);

    if (previousFailure) {
        throw createRemuxError(previousFailure.message, previousFailure.code);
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
        if (state) await stopState(state, "session_closed_during_start");
        throw createRemuxError("SESSION_NOT_FOUND", "SESSION_NOT_FOUND");
    }

    if (!state || state.stopping) {
        throw createRemuxError(
            "SERIESMETRO_FASTREAM_SESSION_CLOSED",
            "SERIESMETRO_FASTREAM_SESSION_CLOSED"
        );
    }

    state.lastAccessAt = Date.now();

    try {
        if (state.error) {
            throw createRemuxError(
                `SERIESMETRO_FASTREAM_REMUX_FAILED: ${state.error.message}\n${state.stderr}`,
                "SERIESMETRO_FASTREAM_REMUX_FAILED"
            );
        }

        if (state.ready) return state.playlistPath;
        return await waitUntilReady(state);

    } catch (error) {
        const errorCode = error.code || "SERIESMETRO_FASTREAM_REMUX_FAILED";

        failedSessions.set(id, {
            message: error.message,
            code: errorCode,
        });

        await stopState(state, "remux_failed");
        throw createRemuxError(error.message, errorCode);
    }
}

export async function stopSeriesMetroFastreamHlsRemuxed(sessionId) {
    const id = String(sessionId);
    const pendingStart = pendingStarts.get(id);

    if (pendingStart) {
        try {
            await pendingStart;
        } catch {
            // The process may have failed before it was spawned.
        }
    }

    const state = sessions.get(id);

    if (state) {
        const stopped = await stopState(state, "session_closed");

        if (!stopped) {
            throw createRemuxError(
                "No se pudo detener FFmpeg de forma segura",
                "SERIESMETRO_FASTREAM_REMUX_STOP_TIMEOUT"
            );
        }
    }

    failedSessions.delete(id);
}

export async function getSeriesMetroFastreamRemuxedFile(sessionId, filename) {
    if (
        typeof filename !== "string" ||
        !/^[a-zA-Z0-9._-]+$/.test(filename) ||
        filename.includes("..") ||
        !filename.endsWith(".ts")
    ) {
        return null;
    }

    const state = sessions.get(String(sessionId));

    if (!state || state.stopping || state.error) return null;

    state.lastAccessAt = Date.now();

    const filePath = path.join(state.directory, filename);

    try {
        const fileStat = await stat(filePath);
        return fileStat.isFile() && fileStat.size > 0 ? filePath : null;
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
        if (!getPlaybackSession(sessionId)) failedSessions.delete(sessionId);
    }
}

const cleanupTimer = setInterval(() => {
    cleanupExpiredStates().catch(error => {
        console.error("[SERIESMETRO FASTREAM REMUX CLEANUP ERROR]", {
            message: error.message,
        });
    });
}, CLEANUP_INTERVAL_MS);

cleanupTimer.unref?.();
