import express from "express";
import dotenv from "dotenv";

import moviesRouter from "./routes/movies.routes.js";
import seriesRouter from "./routes/series.routes.js";
import searchRouter from "./routes/search.routes.js";
import streamRoutes from "./routes/stream.routes.js";
import playbackRouter from "./routes/playback.routes.js";

import cors from "cors";

import {
    initializeSeriesCatalog,
} from "./services/seriesCatalog.service.js";

import {
    initializeMovieCatalog,
} from "./services/stream.service.js";

import movieSourcesRouter from "./routes/movie-sources.routes.js";

import {
    initializeMoviePlugins,
} from "./plugins/core/initialize-plugins.js";
dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());

app.use("/movies", moviesRouter);
app.use("/series", seriesRouter);
app.use("/search", searchRouter);
app.use("/api", streamRoutes);
app.use("/api", movieSourcesRouter);
app.use("/api/playback", playbackRouter)

const PORT = process.env.PORT || 3000;

async function startServer() {
    try {
        initializeMoviePlugins();

        await Promise.all([
            initializeSeriesCatalog(),
            initializeMovieCatalog(),
        ]);

        app.listen(PORT, () => {
            console.log(`Servidor en http://localhost:${PORT}`);
        });

    } catch (error) {
        console.error(
            "❌ No se pudieron inicializar los catálogos:"
        );

        console.error(error);

        process.exit(1);
    }
}

startServer();
