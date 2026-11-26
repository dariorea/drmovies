import express from "express";

import {
    discoverMovieSourcesController,
    checkMovieSourceController,
} from "../controllers/movie-sources.controller.js";

const router = express.Router();

router.get(
    "/movies/:tmdbId/sources",
    discoverMovieSourcesController
);

router.get(
    "/movies/sources/:sourceId/check",
    checkMovieSourceController
);

export default router;