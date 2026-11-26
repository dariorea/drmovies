
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import {
    getOrCreateSource,
} from "./services/sources/source-store.service.js";

import {
    createPlaybackSession,
    getPlaybackSession,
    resolvePlaybackSession,
} from "./services/sources/playback-session.service.js";

import {
    registerHlsResource,
    getHlsResource,
    deleteHlsResourcesForSession,
} from "./services/sources/hls-resource.service.js";

const token = randomUUID();

function log(message) {
    console.log(`\n[TEST] ${message}`);
}

async function main() {
    // 1. Creamos una fuente ficticia.
    log("Creando fuente de prueba");

    const saved = getOrCreateSource({
        tmdbId: "999999",
        pluginId: "test-lifecycle",
        pluginName: "Test Lifecycle",
        provider: "Test",
        url: `https://example.com/master-${token}.m3u8`,
        quality: "1080p",
        language: "original",
        format: "hls",
        deliveryType: "hls",
        requiresProxy: true,
        status: "proxy_required",
        headers: {},
    });

    const sourceId = saved.id;

    assert.ok(sourceId);
    console.log("Fuente creada:", sourceId);

    // 2. Creamos una sesión.
    log("Creando sesión de reproducción");

    const session = createPlaybackSession(sourceId);

    assert.ok(session.id);
    assert.equal(session.playbackMode, "internal_proxy");

    const initialSession = getPlaybackSession(session.id);

    assert.ok(initialSession);

    const initialExpiration = initialSession.expiresAt;

    console.log("Sesión:", session.id);
    console.log("Modo:", session.playbackMode);

    // 3. Probamos la renovación.
    log("Comprobando renovación de sesión y fuente");

    await new Promise(resolve => setTimeout(resolve, 50));

    const resolved = resolvePlaybackSession(session.id);

    assert.ok(
        resolved.session.expiresAt > initialExpiration,
        "La sesión debería renovar su vencimiento"
    );

    assert.equal(
        resolved.session.expiresAt,
        resolved.source.expiresAt,
        "La fuente y la sesión deberían compartir el vencimiento"
    );

    console.log("Vencimiento anterior:", initialExpiration);
    console.log("Vencimiento renovado:", resolved.session.expiresAt);

    // 4. Registramos un recurso HLS.
    log("Registrando recurso HLS");

    const resourceUrl = `https://example.com/segment-${token}.ts`;

    const resourceId = registerHlsResource(
        session.id,
        resourceUrl
    );

    assert.ok(resourceId);

    const resource = getHlsResource(
        session.id,
        resourceId
    );

    assert.ok(resource);
    assert.equal(resource.url, resourceUrl);

    // Los recursos ya no tienen expiración independiente.
    assert.equal(resource.expiresAt, undefined);

    console.log("Recurso:", resourceId);

    // 5. Comprobamos deduplicación.
    log("Comprobando deduplicación");

    const duplicateId = registerHlsResource(
        session.id,
        resourceUrl
    );

    assert.equal(
        duplicateId,
        resourceId,
        "La misma URL debería reutilizar el identificador"
    );

    console.log("Identificador reutilizado correctamente");

    // 6. Comprobamos aislamiento entre sesiones.
    log("Comprobando aislamiento entre sesiones");

    const secondSession = createPlaybackSession(sourceId);

    const foreignResource = getHlsResource(
        secondSession.id,
        resourceId
    );

    assert.equal(
        foreignResource,
        null,
        "Una sesión no debería acceder a recursos de otra"
    );

    console.log("Acceso cruzado rechazado correctamente");

    // 7. Comprobamos la eliminación.
    log("Comprobando eliminación de recursos");

    deleteHlsResourcesForSession(session.id);

    const deletedResource = getHlsResource(
        session.id,
        resourceId
    );

    assert.equal(deletedResource, null);

    const newResourceId = registerHlsResource(
        session.id,
        resourceUrl
    );

    assert.notEqual(
        newResourceId,
        resourceId,
        "Después de eliminar, debería generarse un nuevo identificador"
    );

    console.log("Eliminación y nuevo registro correctos");

    // Limpiamos los recursos restantes.
    deleteHlsResourcesForSession(session.id);
    deleteHlsResourcesForSession(secondSession.id);

    log("TODAS LAS PRUEBAS FINALIZARON CORRECTAMENTE");
}

main().catch(error => {
    console.error("\n[TEST ERROR]", error);
    process.exitCode = 1;
});

