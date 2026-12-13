DRMovies - correccion de normalizador y fallback de Cuevana

Archivos incluidos (rutas relativas a la raiz del proyecto):

backend/services/sources/playback-session.service.js
backend/services/sources/playback-manager.service.js
backend/services/sources/cuevana-hls-normalizer.service.js
backend/controllers/playback.controller.js
backend/routes/playback.routes.js
frontend/src/components/MoviePlayer/MoviePlayer.tsx

Instalacion

1. Hacer una copia de seguridad de esos seis archivos.
2. Extraer este ZIP sobre la raiz de ~/Escritorio/zonaweb, conservando
   las rutas. Desde la raiz del proyecto:

   unzip -o /ruta/al/drmovies-fallback-fix.zip -d .

3. Comprobar el backend:

   cd ~/Escritorio/zonaweb/backend
   node --check services/sources/playback-session.service.js
   node --check services/sources/playback-manager.service.js
   node --check services/sources/cuevana-hls-normalizer.service.js
   node --check controllers/playback.controller.js
   node --check routes/playback.routes.js

4. Comprobar/compilar el frontend:

   cd ~/Escritorio/zonaweb/frontend
   npm run build

5. Levantar el proyecto usando el directorio temporal de /home:

   cd ~/Escritorio/zonaweb
   TMPDIR="$HOME/.cache/drmovies/tmp" npm run dev

Cambios

- Se conserva el ID del servidor original incluso cuando el backend crea un
  HLS derivado del resolver.
- El endpoint POST /api/playback/sessions acepta excludeSourceIds.
- El gestor devuelve los IDs que intentó durante la preparacion.
- Al detectar HLS_EMPTY_MEDIA_PLAYLIST (4053) o la respuesta HTTP del backend
  con code CUEVANA_EMPTY_PLAYLIST, MoviePlayer excluye esos servidores y
  solicita otra sesion.
- No se activa fallback por waiting, stalldetected, timeouts ordinarios ni
  errores HTTP que no identifiquen especificamente una playlist vacia.
- Al cambiar de fuente, cerrar la pelicula o desmontar MoviePlayer, se envia
  DELETE /api/playback/sessions/:id para detener FFmpeg y eliminar temporales.
- El normalizador limpia los estados fallidos y no deja un proceso viejo
  ocupando el unico puesto de FFmpeg.

Nota

El fallback intentara las fuentes que Cuevana Pro haya entregado y que el
resolver pueda preparar. Si todas devuelven playlists sin video reproducible,
la pelicula seguira sin poder reproducirse; en ese caso habra que corregir la
seleccion de variante HLS dentro del resolver (por ejemplo, no confundir una
playlist de audio index-v1-a1.m3u8 con una playlist de video).
