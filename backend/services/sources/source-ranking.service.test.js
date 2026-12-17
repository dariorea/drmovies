import test from "node:test";
import assert from "node:assert/strict";

import {
    rankEpisodeSources,
    rankMovieSources,
} from "./source-ranking.service.js";

test("el ranking de episodios prioriza Latino por encima de calidad", () => {
    const ranked = rankEpisodeSources([
        { id: "spanish-4k", language: "Español", quality: "4K" },
        { id: "latino-720", language: "Latino", quality: "720p" },
        { id: "english-1080", language: "Inglés", quality: "1080p" },
    ]);

    assert.deepEqual(
        ranked.map(source => source.id),
        ["latino-720", "spanish-4k", "english-1080"]
    );
});

test("el ranking de episodios ordena idiomas español, inglés, subtitulado y desconocido", () => {
    const ranked = rankEpisodeSources([
        { id: "unknown", language: "Varios idiomas", quality: "4K" },
        { id: "subs", language: "Subtitulado", quality: "1080p" },
        { id: "english", language: "English", quality: "720p" },
        { id: "castellano", language: "Castellano", quality: "480p" },
    ]);

    assert.deepEqual(
        ranked.map(source => source.id),
        ["castellano", "english", "subs", "unknown"]
    );
});

test("dentro del mismo idioma prioriza estado y luego calidad", () => {
    const ranked = rankEpisodeSources([
        { id: "latino-unverified-1080", language: "Latino", status: "unverified", quality: "1080p" },
        { id: "latino-available-480", language: "Latino", status: "available", quality: "480p" },
        { id: "latino-unverified-720", language: "Latino", status: "unverified", quality: "720p" },
    ]);

    assert.deepEqual(
        ranked.map(source => source.id),
        ["latino-available-480", "latino-unverified-1080", "latino-unverified-720"]
    );
});

test("el ranking de películas conserva su comportamiento anterior", () => {
    const ranked = rankMovieSources([
        { id: "spanish-1080", language: "Español", quality: "1080p" },
        { id: "latino-720", language: "Latino", quality: "720p" },
    ]);

    // El ranking actual de películas suma calidad e idioma.
    assert.equal(ranked.length, 2);
    assert.ok(ranked.every(source => typeof source.rankingScore === "number"));
});

test("las fuentes conservan la información del proveedor", () => {
    const ranked = rankEpisodeSources([
        { id: "a", pluginId: "seriesmetro", pluginName: "SeriesMetro", language: "Latino", quality: "720p" },
        { id: "b", pluginId: "cuevanapro", pluginName: "Cuevana Pro", language: "Español", quality: "1080p" },
    ]);

    assert.equal(ranked[0].pluginId, "seriesmetro");
    assert.equal(ranked[1].pluginId, "cuevanapro");
});
