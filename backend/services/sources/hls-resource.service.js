
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";

import {
    getPlaybackSession,
} from "./playback-session.service.js";

const resources = new Map();
const resourceKeys = new Map();
const sessionResourceIds = new Map();

const MAX_RESOURCES_PER_SESSION = 5000;

function getResourceKey(sessionId, url) {
    return `${sessionId}:${url}`;
}

function validateResourceUrl(rawUrl) {
    if (
        typeof rawUrl !== "string" ||
        !rawUrl.trim() ||
        rawUrl.length > 8192
    ) {
        throw new Error("INVALID_HLS_RESOURCE_URL");
    }

    let url;

    try {
        url = new URL(rawUrl);
    } catch {
        throw new Error("INVALID_HLS_RESOURCE_URL");
    }

    if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.port
    ) {
        throw new Error("INVALID_HLS_RESOURCE_URL");
    }

    const hostname = url.hostname
        .toLowerCase()
        .replace(/\.$/, "");

    if (
        !hostname ||
        isIP(hostname) ||
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal")
    ) {
        throw new Error("INVALID_HLS_RESOURCE_HOST");
    }

    return url.toString();
}

function removeResource(id) {
    const resource = resources.get(id);

    if (!resource) return;

    resources.delete(id);

    resourceKeys.delete(
        getResourceKey(resource.sessionId, resource.url)
    );

    const resourceIds = sessionResourceIds.get(
        resource.sessionId
    );

    if (!resourceIds) return;

    resourceIds.delete(id);

    if (resourceIds.size === 0) {
        sessionResourceIds.delete(resource.sessionId);
    }
}

function cleanExpiredResources() {
    // Recorremos las sesiones que tienen recursos,
    // no cada recurso individualmente.
    for (const [sessionId, resourceIds] of [
        ...sessionResourceIds.entries(),
    ]) {
        const session = getPlaybackSession(sessionId);

        if (session) continue;

        // Cuando vence una sesión, eliminamos todos
        // los recursos que pertenecen a ella.
        for (const id of [...resourceIds]) {
            removeResource(id);
        }
    }
}

export function registerHlsResource(sessionId, rawUrl) {
    cleanExpiredResources();

    const session = getPlaybackSession(sessionId);

    if (!session) {
        throw new Error("SESSION_NOT_FOUND");
    }

    const url = validateResourceUrl(rawUrl);
    const key = getResourceKey(sessionId, url);

    const existingId = resourceKeys.get(key);
    const existingResource = existingId
        ? resources.get(existingId)
        : null;

    // Reutilizamos el identificador si la URL ya estaba
    // registrada en esta misma sesión.
    if (existingResource) {
        return existingId;
    }

    // Limpiamos un índice residual, por seguridad.
    if (existingId) {
        resourceKeys.delete(key);
    }

    let resourceIds = sessionResourceIds.get(sessionId);

    if (!resourceIds) {
        resourceIds = new Set();
        sessionResourceIds.set(sessionId, resourceIds);
    }

    if (resourceIds.size >= MAX_RESOURCES_PER_SESSION) {
        throw new Error("HLS_RESOURCE_LIMIT");
    }

    const id = randomUUID();

    const resource = {
        id,
        sessionId,
        url,
    };

    resources.set(id, resource);
    resourceKeys.set(key, id);
    resourceIds.add(id);

    return id;
}

export function getHlsResource(sessionId, resourceId) {
    cleanExpiredResources();

    const session = getPlaybackSession(sessionId);

    if (!session) {
        return null;
    }

    const resource = resources.get(resourceId);

    if (
        !resource ||
        resource.sessionId !== sessionId
    ) {
        return null;
    }

    return resource;
}

export function deleteHlsResourcesForSession(sessionId) {
    const resourceIds = sessionResourceIds.get(sessionId);

    if (!resourceIds) return;

    for (const id of [...resourceIds]) {
        removeResource(id);
    }
}
