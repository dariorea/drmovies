import {
    fastreamExtractor,
} from "./extractors/fastream.extractor.js";

import {
    filelionsExtractor,
} from "./extractors/filelions.extractor.js";

import {
    streamtapeExtractor,
} from "./extractors/streamtape.extractor.js";

import {
    streamwishExtractor,
} from "./extractors/streamwish.extractor.js";

import {
    vimeosExtractor,
} from "./extractors/vimeos.extractor.js";

import {
    normalizeResolverStreams,
} from "./resolver-normalizer.service.js";

const extractors = [
    fastreamExtractor,
    filelionsExtractor,
    streamtapeExtractor,
    streamwishExtractor,
    vimeosExtractor,
];

function createAbortError() {
    const error = new Error("Resolución cancelada");
    error.code = "RESOLVER_ABORTED";
    return error;
}

function createResolverDispatcher({
    extractors: availableExtractors = [],
} = {}) {
    return {
        async resolveEmbed(value, {
            signal,
            provider = "Resolver",
            resolverId = null,
            referer = null,
        } = {}) {
            if (signal?.aborted) {
                throw createAbortError();
            }

            if (typeof value !== "string" || !value.trim()) {
                return {
                    streams: [],
                    error: "invalid_url",
                    extractorId: null,
                };
            }

            // When the source declares a resolver, honor that exact ID.
            // This avoids routing overlapping hosts through the wrong extractor.
            const extractor = resolverId
                ? availableExtractors.find(
                    item =>
                        item &&
                        item.id === resolverId &&
                        typeof item.match === "function" &&
                        item.match(value)
                )
                : availableExtractors.find(
                    item =>
                        item &&
                        typeof item.match === "function" &&
                        item.match(value)
                );

            if (!extractor) {
                return {
                    streams: [],
                    error: "unsupported_embed",
                    extractorId: null,
                };
            }

            const normalizedUrl =
                typeof extractor.normalize === "function"
                    ? extractor.normalize(value)
                    : value.trim();

            if (signal?.aborted) {
                throw createAbortError();
            }

            const result = await extractor.resolve(
                normalizedUrl,
                { signal, referer }
            );

            if (signal?.aborted) {
                throw createAbortError();
            }

            const streams = normalizeResolverStreams(
                result,
                { provider }
            );

            return {
                streams,
                error: result?.error ?? null,
                extractorId: extractor.id ?? null,
            };
        },
    };
}

const resolverDispatcher = createResolverDispatcher({
    extractors,
});

export const resolveEmbed =
    resolverDispatcher.resolveEmbed;

export {
    createResolverDispatcher,
};
