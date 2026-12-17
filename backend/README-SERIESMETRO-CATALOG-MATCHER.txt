DRMovies — SeriesMetro: matcher de catálogo y TMDB

Contenido
---------
services/seriesmetro/seriesmetro-catalog-matcher.service.js
services/seriesmetro/seriesmetro-catalog-matcher.service.test.js
services/tmdb.service.js (archivo completo, con getTvDetails y getTvAlternativeTitles añadidos)
plugins/providers/SERIESMETRO-ADAPTER.md (documentación actualizada)

Instalación
-----------
Extraer desde la carpeta backend, respetando las rutas del ZIP.
El archivo services/tmdb.service.js debe reemplazarse por el incluido.
Los otros archivos son nuevos o documentación actualizada.
No se modifica seriesmetro.plugin.js ni se registra/habilita SeriesMetro.

Prueba aislada
--------------
node --test services/seriesmetro/seriesmetro-catalog-matcher.service.test.js

Pruebas de núcleo y matcher (si las dependencias del backend están instaladas)
-------------------------------------------------------------------------------
node --test \
  plugins/core/plugin-registry.test.js \
  plugins/core/plugin-manager.test.js \
  plugins/providers/seriesmetro.plugin.test.js \
  services/seriesmetro/seriesmetro-catalog-matcher.service.test.js

Qué hace
--------
- Normaliza títulos y años.
- Compara películas/series con detalles TMDB.
- Rechaza tipo de contenido o año contradictorio.
- Prefiere un TMDB ID coincidente si el título no contradice el registro.
- No elige arbitrariamente entre coincidencias empatadas.
- Encuentra una temporada y episodio exactos en metadatos estructurados.
- Respeta AbortSignal y valida TMDB ID, temporada y episodio.

Alcance
-------
El matcher recibe registros estructurados de catálogo ya disponibles para la aplicación.
No obtiene registros desde páginas web, ni extrae enlaces de reproductores o streams.
Por eso este paquete implementa la correspondencia TMDB/catalogo, pero todavía no
conecta una fuente de datos en vivo de SeriesMetro ni habilita el plugin.
