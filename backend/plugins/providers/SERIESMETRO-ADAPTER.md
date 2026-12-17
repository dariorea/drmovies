# SeriesMetro — integración nativa para DRMovies

Estado: plugin nativo preparado; el matcher de catálogo estructurado está implementado. El proveedor sigue desactivado hasta que exista un origen de datos/fuentes que pueda conectarse de forma autorizada.

## Funciones disponibles en el plugin

- `searchMovie({ tmdbId, signal })`
- `searchEpisode({ tmdbId, season, episode, signal })`

El plugin acepta un `catalogClient` inyectado y una política `isSourceAllowed`. El cliente del plugin es responsable de entregar fuentes directas compatibles; no se debe confundir el matcher de catálogo con un cliente de reproducción.

## Correspondencia de catálogo con TMDB

El servicio `services/seriesmetro/seriesmetro-catalog-matcher.service.js` compara registros estructurados de catálogo con los detalles de TMDB:

- Películas: título, título original y año de estreno.
- Series: nombre, nombre original y año de primera emisión.
- IDs TMDB explícitos: se usan como clave fuerte y deben coincidir.
- Tipo de contenido: evita confundir películas y series.
- Episodios: localiza la temporada y el episodio exactos en un registro estructurado.
- Ambigüedad: si dos registros tienen la misma puntuación máxima, no elige arbitrariamente.

Los registros deben llegar al servicio desde una fuente de catálogo disponible para la aplicación. Este módulo no consulta páginas del sitio, no automatiza su catálogo y no obtiene reproductores ni enlaces de terceros.

### Ejemplo de registro de película

```js
{
    contentType: "movie",
    title: "Cindy La Regia",
    year: 2020,
    slug: "cindy-la-regia"
}
```

### Ejemplo de registro de serie

```js
{
    contentType: "tv",
    name: "Game of Thrones",
    year: 2011,
    slug: "game-of-thrones",
    seasons: [
        {
            season_number: 1,
            episodes: [
                { episode_number: 1, title: "Winter Is Coming" },
                { episode_number: 2, title: "The Kingsroad" }
            ]
        }
    ]
}
```

## Uso del matcher

```js
import { getMovieDetails, getTvDetails } from "../../services/tmdb.service.js";
import { createSeriesMetroCatalogMatcher } from "../../services/seriesmetro/seriesmetro-catalog-matcher.service.js";

const matcher = createSeriesMetroCatalogMatcher({
    getMovieDetails,
    getTvDetails,
});

const movieMatch = await matcher.matchMovie({
    tmdbId: "579792",
    catalogRecords: movieCatalogRecords,
});

const episodeMatch = await matcher.matchEpisode({
    tmdbId: "1399",
    season: 1,
    episode: 2,
    catalogRecords: seriesCatalogRecords,
});
```

## Activación del plugin

El plugin permanece desactivado y no se registra automáticamente. Para habilitarlo en el futuro se necesita:

1. Un cliente de catálogo/fuentes adecuado.
2. Una política explícita que apruebe cada fuente.
3. Pruebas de correspondencia, metadatos y reproducción.

No se debe activar el plugin con un adaptador vacío ni registrar URLs de páginas de reproductor como si fueran fuentes directas.
