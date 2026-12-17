import express from "express";

import {
    createSession,
    closeSession,
    getSession,
    resolveSession,
} from "../controllers/playback.controller.js";

import {
    streamPlayback,
    streamPlaybackOriginal,
    streamCuevanaNormalizedResource,
    streamSeriesMetroFastreamRemuxedResource,
    streamHlsResource,
} from "../controllers/playback-stream.controller.js";

const router = express.Router();

router.post("/sessions", createSession);
router.delete("/sessions/:id", closeSession);

router.get("/sessions/:id", getSession);
router.get("/sessions/:id/resolve", resolveSession);

router.get("/sessions/:id/stream", streamPlayback);
router.head("/sessions/:id/stream", streamPlayback);

router.get("/sessions/:id/original", streamPlaybackOriginal);
router.head("/sessions/:id/original", streamPlaybackOriginal);

router.get(
    "/sessions/:id/normalized/:file",
    streamCuevanaNormalizedResource
);
router.head(
    "/sessions/:id/normalized/:file",
    streamCuevanaNormalizedResource
);

router.get(
    "/sessions/:id/remuxed/:file",
    streamSeriesMetroFastreamRemuxedResource
);
router.head(
    "/sessions/:id/remuxed/:file",
    streamSeriesMetroFastreamRemuxedResource
);

router.get(
    "/sessions/:id/resources/:resourceId",
    streamHlsResource
);
router.head(
    "/sessions/:id/resources/:resourceId",
    streamHlsResource
);

export default router;
