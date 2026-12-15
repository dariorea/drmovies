DRMovies - Correccion Cuevana Pro / VidHide Pro

Archivos incluidos:

1) backend/plugins/providers/cuevanapro.plugin.js
   - Agrega vidhidepro.com a los embeds VidHide permitidos.
   - Normaliza www. antes de comprobar el host, manteniendo la allowlist cerrada.

2) backend/services/resolver/extractors/streamwish.extractor.js
   - Agrega vidhidepro.com como host/mirror VidHide aceptado.
   - Mantiene el host original como primer intento y despues prueba mirrors.
   - Inspecciona playlists HLS master de forma recursiva (hasta dos niveles y ocho variantes por playlist).
   - No considera una master valida solo porque apunte a un archivo .m3u8: comprueba la playlist hija.
   - Acepta playlists mixtas que contengan al menos un segmento multimedia no publicitario.
   - Rechaza playlists cuyas entradas de segmentos sean exclusivamente imagenes publicitarias.
   - Devuelve al resolver solo URLs de playlist cuya cadena de variantes fue comprobada como reproducible.

3) frontend/src/components/MoviePlayer/MoviePlayer.tsx
   - Corrige la ruta de configuracion Shaka a manifest.hls.sequenceMode.
   - Evita repetir el mensaje/fallo final de fallback cuando Shaka emite el mismo 502 desde retry, error y catch.

Instalacion desde la raiz ~/Escritorio/zonaweb:

  unzip -o ~/Descargas/drmovies-cuevana-vidhide-fix.zip -d .

Comprobacion backend:

  cd backend
  node --check plugins/providers/cuevanapro.plugin.js
  node --check services/resolver/extractors/streamwish.extractor.js

El archivo MoviePlayer.tsx se debe compilar desde frontend con:

  cd frontend
  npm run build

Pruebas locales ejecutadas en este paquete:
- vidhidepro.com reconocido por el extractor.
- Orden de candidatos: host original primero, despues mirrors VidHide.
- Playlist solo con anuncios: rechazada.
- Playlist mixta con segmento multimedia: aceptada.
- Master con una variante publicitaria y otra con video: aceptada.
- Master cuyas variantes solo contienen anuncios: rechazada.

Alcance:
- No se habilitan Doodstream, FileMoon, VoeSX, Netu ni Vidara; requieren resolvers/extractores especificos.
- No se modifica el filtro publicitario del backend.
- Esto no garantiza que todas las peliculas tengan una variante con video; permite detectar y probar mejor las variantes que ya entrega StreamWish/VidHide.
