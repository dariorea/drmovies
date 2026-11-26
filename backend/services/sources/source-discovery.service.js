
import { discoverMovieSources } from "../../plugins/core/plugin-manager.js";

import {
    getOrCreateSource,
    getStoredSource,
} from "./source-store.service.js";

import {
    getDiscoveryCache,
    setDiscoveryCache,
    deleteDiscoveryCache,
} from "./discovery-cache.service.js";

import {
    normalizeSource,
    getQualityScore,
} from "./source-validator.service.js";

import { rankMovieSources } from "./source-ranking.service.js";

const inFlightDiscoveries = new Map();

function getSourceSignature(source) {
    const headers = JSON.stringify(
        Object.entries(source.headers ?? {}).sort(([a], [b]) =>
            a.localeCompare(b)
        )
    );

    return `${source.url}:${headers}`;
}

function buildSourceResponse(sourceEntry, storedSource) {
    return {
        id: sourceEntry.id,
        pluginId: sourceEntry.pluginId,
        pluginName: sourceEntry.pluginName,
        provider: storedSource.provider,
        quality: storedSource.quality,
        language: storedSource.language,
        format: storedSource.format,
        status: storedSource.status,
        qualityScore: getQualityScore(storedSource.quality),

        requiresProxy: storedSource.requiresProxy === true,
        deliveryType: storedSource.deliveryType ?? null,
        providerTtl: storedSource.providerTtl ?? null,
    };
}

function buildResponse(tmdbId, sources, plugins, cached = false) {
    return {
        tmdbId,
        sources: rankMovieSources(sources, {
            preferredLanguage: "es",
        }),
        plugins,
        cached,
    };
}

async function loadMovieSources(tmdbId) {
    const cachedData = getDiscoveryCache(tmdbId);

    if (cachedData) {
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
                tmdbId,
                cachedSources,
                cachedData.plugins,
                true
            );
        }

        deleteDiscoveryCache(tmdbId);
    }

    const results = await discoverMovieSources(tmdbId);

    const sources = [];
    const sourceEntries = [];
    const duplicatedSources = new Set();
    const acceptedCounts = new Map();

    for (const result of results) {
        acceptedCounts.set(result.pluginId, 0);

        for (const rawSource of result.sources) {
            const source = await normalizeSource(
                rawSource,
                result.allowedHosts
            );

            if (!source) continue;

            const duplicateKey =
                `${result.pluginId}:${getSourceSignature(source)}`;

            if (duplicatedSources.has(duplicateKey)) {
                continue;
            }

            duplicatedSources.add(duplicateKey);

            const stored = getOrCreateSource({
                ...source,
                pluginId: result.pluginId,
                tmdbId,
                allowedHosts: result.allowedHosts ?? [],
                status: source.requiresProxy
                    ? "proxy_required"
                    : "unverified",
            });

            const sourceEntry = {
                id: stored.id,
                pluginId: result.pluginId,
                pluginName: result.pluginName,
            };

            sourceEntries.push(sourceEntry);

            sources.push(
                buildSourceResponse(sourceEntry, stored.source)
            );

            acceptedCounts.set(
                result.pluginId,
                acceptedCounts.get(result.pluginId) + 1
            );
        }
    }

    const plugins = results.map(result => ({
        id: result.pluginId,
        name: result.pluginName,
        status: result.status,
        sourceCount: acceptedCounts.get(result.pluginId) ?? 0,
    }));

    setDiscoveryCache(tmdbId, {
        sources: sourceEntries,
        plugins,
    });

    return buildResponse(
        tmdbId,
        sources,
        plugins,
        false
    );
}

export async function getMovieSources(tmdbId) {
    const key = String(tmdbId);

    const existingRequest = inFlightDiscoveries.get(key);

    if (existingRequest) {
        return existingRequest;
    }

    const discoveryPromise = loadMovieSources(key);

    inFlightDiscoveries.set(key, discoveryPromise);

    try {
        return await discoveryPromise;
    } finally {
        if (inFlightDiscoveries.get(key) === discoveryPromise) {
            inFlightDiscoveries.delete(key);
        }
    }
}
