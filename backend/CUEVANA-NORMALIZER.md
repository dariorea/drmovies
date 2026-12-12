# Normalización HLS de Cuevana Pro

## Qué cambia

Las fuentes HLS de `cuevanapro` ahora pasan por FFmpeg antes de llegar a Shaka. FFmpeg decodifica y vuelve a codificar únicamente el video con H.264 para reconstruir una línea temporal consistente. El audio se conserva mediante `-c:a copy`.

El resto de proveedores y los streams MP4 no cambian.

## Flujo

1. DRMovies entrega a FFmpeg una URL local del endpoint `/original`.
2. Ese endpoint utiliza el proxy HLS existente y reescribe los manifiestos.
3. FFmpeg solicita los manifiestos y segmentos reescritos al propio backend. Por eso las conexiones externas siguen pasando por `validateTarget` y las validaciones del proxy; FFmpeg no recibe directamente la URL remota del proveedor.
4. FFmpeg genera una lista HLS MPEG-TS temporal por sesión.
5. Shaka recibe el manifiesto normalizado y solicita los segmentos al endpoint `/normalized`.

Los archivos se guardan en el directorio temporal del sistema y se eliminan cuando vence la sesión. Se permite un solo trabajo de codificación simultáneo por defecto para limitar el consumo de CPU.

## Requisitos

`ffmpeg` debe estar disponible en el `PATH` del proceso del backend. En los runtimes nativos de Render, FFmpeg está incluido. En otros entornos se puede configurar `FFMPEG_PATH` con la ruta al ejecutable.

Comprobar con:

```bash
ffmpeg -version
ffmpeg -encoders | grep libx264
```

El binario debe incluir el encoder `libx264`.

## Variables opcionales

| Variable | Predeterminado | Uso |
|---|---:|---|
| `FFMPEG_PATH` | `ffmpeg` | Ruta del ejecutable |
| `CUEVANA_FFMPEG_MAX_JOBS` | `1` | Trabajos simultáneos (máximo permitido: 2) |
| `CUEVANA_FFMPEG_PRESET` | `ultrafast` | Preset de x264 |
| `CUEVANA_FFMPEG_CRF` | `23` | Calidad x264 (se limita entre 20 y 30) |

## Coste operativo

La corrección requiere recodificar el video. Esto consume CPU y espacio temporal; no es una operación de remultiplexado liviana. La implementación limita los trabajos simultáneos a uno por defecto, conserva el audio sin recodificar y limpia los archivos al expirar la sesión.

La primera respuesta HLS espera a que FFmpeg haya generado el primer segmento. La lista continúa actualizándose mientras FFmpeg procesa el resto de la película, por lo que el cliente puede empezar a reproducir antes de que termine toda la conversión.

## Prueba local

1. Confirmar que `ffmpeg -version` funciona.
2. Reiniciar el backend.
3. Abrir una película usando una fuente HLS de Cuevana Pro.
4. Revisar los logs `[CUEVANA NORMALIZER START]` y `[CUEVANA NORMALIZER EXIT]`.
5. Confirmar que las solicitudes de reproducción llegan a `/normalized/segment_XXXXXX.ts`.

Si FFmpeg no está disponible o no puede codificar H.264, el endpoint informa el error y no devuelve silenciosamente el HLS defectuoso.
