import axios from "axios";

import dotenv from "dotenv";

dotenv.config()
const TMDB_BASE_URL = "https://api.themoviedb.org/3";

function getConfig({ signal } = {}) {
    const apiKey = process.env.TMDB_API_KEY;

    if (!apiKey) {
        throw new Error(
            "Falta configurar TMDB_API_KEY en .env"
        );
    }

    return {
        params: {
            api_key: apiKey
        },
        ...(signal ? { signal } : {}),
    };
}

export async function searchMovie(
    title,
    year = null
) {
    const config = getConfig();

    const params = {
        ...config.params,
        query: title,
        language: "es-ES",
        include_adult: false
    };

    if (year) {
        params.year = year;
    }

    const response = await axios.get(
        `${TMDB_BASE_URL}/search/movie`,
        { params }
    );

    return response.data.results;
}

export async function getAlternativeTitles(
    movieId,
    { signal } = {}
) {
    const config = getConfig({ signal });

    const response = await axios.get(
        `${TMDB_BASE_URL}/movie/${movieId}/alternative_titles`,
        config
    );

    return response.data.titles ?? [];
}

/**
 * Obtiene reparto y equipo de una película.
 *
 * Solo se utiliza en la etapa avanzada
 * del matcher, para evitar hacer requests
 * innecesarios para todos los títulos.
 */
export async function getMovieCredits(
    movieId
) {
    const config = getConfig();

    const response = await axios.get(
        `${TMDB_BASE_URL}/movie/${movieId}/credits`,
        {
            params: {
                ...config.params,
                language: "es-ES"
            }
        }
    );

    return response.data;
}

/**
 * Obtiene información adicional de la película.
 *
 * Se utiliza como respaldo para conseguir
 * datos que no estén disponibles en /search/movie.
 */
export async function getMovieDetails(
    movieId,
    { signal } = {}
) {
    const config = getConfig({ signal });

    const response = await axios.get(
        `${TMDB_BASE_URL}/movie/${movieId}`,
        {
            params: {
                ...config.params,
                language: "es-ES"
            },
            ...(config.signal ? { signal: config.signal } : {}),
        }
    );

    return response.data;
}


/**
 * Obtiene los identificadores externos de una película.
 * Incluye IMDb ID, necesario para Embed69.
 */
 export async function getMovieExternalIds(movieId) {
    const config = getConfig();

    const response = await axios.get(
        `${TMDB_BASE_URL}/movie/${movieId}/external_ids`,
        config
    );

    return response.data;
}
/**
 * Obtiene los detalles principales de una serie desde TMDB.
 * Mantiene la misma configuración y autenticación que las consultas de películas.
 */
export async function getTvDetails(tvId, { signal } = {}) {
    const config = getConfig({ signal });

    const response = await axios.get(
        `${TMDB_BASE_URL}/tv/${tvId}`,
        {
            params: {
                ...config.params,
                language: "es-ES"
            },
            ...(config.signal ? { signal: config.signal } : {}),
        }
    );

    return response.data;
}

/**
 * Obtiene títulos alternativos de una serie desde TMDB.
 * Puede utilizarse para resolver diferencias regionales de nombres.
 */
export async function getTvAlternativeTitles(tvId, { signal } = {}) {
    const config = getConfig({ signal });

    const response = await axios.get(
        `${TMDB_BASE_URL}/tv/${tvId}/alternative_titles`,
        config
    );

    return response.data.results ?? [];
}
