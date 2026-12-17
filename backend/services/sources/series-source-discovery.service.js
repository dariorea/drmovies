import {
    discoverEpisodeSources as discoverEpisodeSourcesWithPlugins,
} from "../../plugins/core/plugin-manager.js";

import {
    getOrCreateEpisodeSource,
    getStoredEpisodeSource,
    normalizeEpisodeIdentity,
} from "./episode-source-store.service.js";

import {
    getEpisodeDiscoveryCache,
    setEpisodeDiscoveryCache,
    deleteEpisodeDiscoveryCache,
    getEpisodeDiscoveryKey,
} from "./episode-discovery-cache.service.js";

import {
    normalizeSource as normalizeSourceDefault,
    getQualityScore,
} from "./source-validator.service.js";

import {
    rankEpisodeSources as rankSources,
} from "./source-ranking.service.js";

function getSourceSignature(source) {
    const headers = source.headers && typeof source.headers === "object"
        ? Object.fromEntries(
            Object.entries(source.headers).sort(([a], [b]) => a.localeCompare(b))
        )
        : {};

    return JSON.stringify({
        url: source.url,
        headers,
        server: source.server,
        quality: source.quality,
        language: source.language,
        format: source.format,
        deliveryType: source.deliveryType,
        resolverId: source.resolverId,
    });
}

function buildSourceResponse(sourceEntry, storedSource) {
    return {
        id: sourceEntry.id,
        pluginId: sourceEntry.pluginId,
        pluginName: sourceEntry.pluginName,
        provider: storedSource.provider,
        server: storedSource.server ?? null,
        quality: storedSource.quality,
        language: storedSource.language,
        format: storedSource.format,
        status: storedSource.status,
        qualityScore: getQualityScore(storedSource.quality),
        requiresProxy: storedSource.requiresProxy === true,
        deliveryType: storedSource.deliveryType ?? null,
        resolverId: storedSource.resolverId ?? null,
        providerTtl: storedSource.providerTtl ?? null,
        ...(storedSource.deliveryType === "iframe"
            ? { embedUrl: storedSource.url }
            : {}),
    };
}

function buildResponse(identity, sources, plugins, cached = false) {
    return {
        ...identity,
        contentType: "episode",
        sources: rankSources(sources),
        plugins,
        cached,
    };
}

function isValidDiscoveryCache(data) {
    return Boolean(
        data &&
        typeof data === "object" &&
        Array.isArray(data.sources) &&
        Array.isArray(data.plugins)
    );
}

export function createSeriesSourceDiscoveryService({
    discoverSources = discoverEpisodeSourcesWithPlugins,
    normalizeSource = normalizeSourceDefault,
    getOrCreateSource = getOrCreateEpisodeSource,
    getStoredSource = getStoredEpisodeSource,
    getCache = getEpisodeDiscoveryCache,
    setCache = setEpisodeDiscoveryCache,
    deleteCache = deleteEpisodeDiscoveryCache,
} = {}) {
    const inFlightDiscoveries = new Map();

    async function loadEpisodeSources(identity) {
        const cachedData = getCache(identity);

        if (isValidDiscoveryCache(cachedData)) {
            const cachedSources = cachedData.sources.map(entry => {
                const storedSource = getStoredSource(entry.id);

                if (!storedSource) return null;

                return buildSourceResponse(entry, storedSource);
            });

            const cacheIsValid = cachedSources.every(
                source => source !== null
            );

            if (cacheIsValid) {
                return buildResponse(
                    identity,
                    cachedSources,
                    cachedData.plugins,
                    true
                );
            }
        }

        if (cachedData) {
            deleteCache(identity);
        }

        const results = await discoverSources(identity);
        const sources = [];
        const sourceEntries = [];
        const duplicatedSources = new Set();
        const acceptedCounts = new Map();

        for (const result of Array.isArray(results) ? results : []) {
            const pluginId = String(result?.pluginId ?? "").trim();
            const pluginName = String(result?.pluginName ?? pluginId).trim();

            if (!pluginId) continue;

            acceptedCounts.set(pluginId, 0);

            for (const rawSource of Array.isArray(result.sources)
                ? result.sources
                : []) {
                let source;

                try {
                    source = await normalizeSource(
                        rawSource,
                        result.allowedHosts
                    );
                } catch {
                    // Una fuente malformada no debe impedir descubrir
                    // las demás fuentes ni interrumpir otros proveedores.
                    continue;
                }

                if (!source) continue;

                const duplicateKey = `${pluginId}:${getSourceSignature(source)}`;

                if (duplicatedSources.has(duplicateKey)) {
                    continue;
                }

                duplicatedSources.add(duplicateKey);

                const stored = getOrCreateSource({
                    ...source,
                    pluginId,
                    pluginName,
                    ...identity,
                    status: source.requiresProxy === true
                        ? "proxy_required"
                        : "unverified",
                });

                const sourceEntry = {
                    id: stored.id,
                    pluginId,
                    pluginName,
                };

                sourceEntries.push(sourceEntry);
                sources.push(buildSourceResponse(sourceEntry, stored.source));
                acceptedCounts.set(
                    pluginId,
                    acceptedCounts.get(pluginId) + 1
                );
            }
        }

        const plugins = (Array.isArray(results) ? results : []).map(result => ({
            id: result.pluginId,
            name: result.pluginName,
            status: result.status,
            sourceCount: acceptedCounts.get(result.pluginId) ?? 0,
        }));

        setCache(identity, {
            sources: sourceEntries,
            plugins,
        });

        return buildResponse(identity, sources, plugins, false);
    }

    async function getEpisodeSources(episodeParams, { forceRefresh = false } = {}) {
        const identity = normalizeEpisodeIdentity(episodeParams);
        const key = getEpisodeDiscoveryKey(identity);

        if (forceRefresh) {
            deleteCache(identity);
        }

        const existingRequest = inFlightDiscoveries.get(key);

        if (existingRequest) {
            return existingRequest;
        }

        const discoveryPromise = loadEpisodeSources(identity);
        inFlightDiscoveries.set(key, discoveryPromise);

        try {
            return await discoveryPromise;
        } finally {
            if (inFlightDiscoveries.get(key) === discoveryPromise) {
                inFlightDiscoveries.delete(key);
            }
        }
    }

    return {
        getEpisodeSources,
    };
}

const defaultService = createSeriesSourceDiscoveryService();

export const getEpisodeSources = defaultService.getEpisodeSources;
