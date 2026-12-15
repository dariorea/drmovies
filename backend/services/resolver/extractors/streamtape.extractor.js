
import { requestText } from "../resolver-client.service.js";
import { STREAMTAPE_HOSTS } from "../resolver-hosts.constants.js";

export { STREAMTAPE_HOSTS };

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

const PAGE_TIMEOUT_MS = 8000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_ASSIGNMENTS = 40;
const MAX_EXPRESSION_LENGTH = 16 * 1024;
const MAX_EXPRESSION_VALUE_LENGTH = 8192;

const EMBED_PATH = /^\/(?:e|v)\/[a-zA-Z0-9_-]{4,128}\/?$/i;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

const ELEMENT_PRIORITY = [
    "botlink",
    "robotlink",
    "norobotlink",
    "ideoolink",
    "videoolink",
    "captchalink",
    "ideoooolink",
];

function createError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function normalizeHostname(hostname) {
    return String(hostname ?? "")
        .toLowerCase()
        .replace(/\.$/, "")
        .replace(/^www\./, "");
}

function isAllowedHost(hostname) {
    return STREAMTAPE_HOSTS.has(normalizeHostname(hostname));
}

function isValidEmbedUrl(value) {
    try {
        const url = new URL(value);

        return (
            url.protocol === "https:" &&
            isAllowedHost(url.hostname) &&
            !url.username &&
            !url.password &&
            !url.port &&
            EMBED_PATH.test(url.pathname) &&
            !url.search &&
            !url.hash
        );
    } catch {
        return false;
    }
}

/**
 * Extrae metadatos seguros de una respuesta HTTP.
 * No registra URLs, tokens ni contenido HTML.
 */
function getResponseDiagnostics(response, currentUrl, redirectCount) {
    const body = String(response?.body ?? "");
    const headers = response?.headers ?? {};

    const contentType = String(
        headers["content-type"] ?? headers["Content-Type"] ?? ""
    ).slice(0, 120);

    const rawContentLength =
        headers["content-length"] ?? headers["Content-Length"];

    const parsedContentLength = Number(rawContentLength);

    return {
        statusCode: Number(response?.statusCode) || null,
        host: getSafeHost(currentUrl),
        contentType: contentType || null,
        contentLength:
            Number.isSafeInteger(parsedContentLength) &&
            parsedContentLength >= 0
                ? parsedContentLength
                : null,
        responseBytes: Buffer.byteLength(body, "utf8"),
        redirectCount,
    };
}

function getSafePageTitle(html) {
    if (typeof html !== "string") return null;

    const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);

    if (!match) return null;

    const title = match[1]
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
            String.fromCodePoint(parseInt(hex, 16))
        )
        .replace(/&#(\d+);/g, (_, number) =>
            String.fromCodePoint(Number(number))
        )
        .replace(/\s+/g, " ")
        .trim()
        // Evitamos imprimir cadenas largas que podrían contener tokens.
        .replace(/[a-zA-Z0-9_-]{24,}/g, "[redacted]")
        .slice(0, 120);

    return title || null;
}

/**
 * Evaluates only a deliberately small JavaScript string-expression grammar:
 * quoted strings, concatenation, parentheses and integer-only substring/slice/
 * substr calls. It never executes page JavaScript or resolves identifiers.
 */
class StringExpressionParser {
    constructor(input) {
        this.input = String(input ?? "").slice(0, MAX_EXPRESSION_LENGTH);
        this.index = 0;
    }

    skipWhitespace() {
        while (
            this.index < this.input.length &&
            /\s/.test(this.input[this.index])
        ) {
            this.index++;
        }
    }

    parse() {
        const value = this.parseExpression();
        this.skipWhitespace();

        if (this.index < this.input.length && this.input[this.index] === ";") {
            this.index++;
            this.skipWhitespace();
        }

        if (this.index < this.input.length) {
            throw new Error("unsupported_expression_tail");
        }

        return value;
    }

    parseExpression() {
        let value = this.parseTerm();

        while (true) {
            this.skipWhitespace();

            if (this.input[this.index] !== "+") break;

            this.index++;
            value += this.parseTerm();

            if (value.length > MAX_EXPRESSION_VALUE_LENGTH) {
                throw new Error("expression_value_too_large");
            }
        }

        return value;
    }

    parseTerm() {
        this.skipWhitespace();

        let value;
        const char = this.input[this.index];

        if (char === "'" || char === '"') {
            value = this.parseStringLiteral();
        } else if (char === "(") {
            this.index++;
            value = this.parseExpression();
            this.skipWhitespace();

            if (this.input[this.index] !== ")") {
                throw new Error("expected_closing_parenthesis");
            }

            this.index++;
        } else {
            throw new Error("unsupported_expression_term");
        }

        while (true) {
            this.skipWhitespace();

            if (this.input[this.index] !== ".") break;

            this.index++;
            this.skipWhitespace();

            const methodMatch = /^[a-zA-Z]+/.exec(
                this.input.slice(this.index)
            );

            if (!methodMatch) {
                throw new Error("invalid_string_method");
            }

            const method = methodMatch[0];
            this.index += method.length;

            const args = this.parseIntegerArguments();

            if (args.length > 2) {
                throw new Error("too_many_string_method_arguments");
            }

            if (!["substring", "slice", "substr"].includes(method)) {
                throw new Error("unsupported_string_method");
            }

            value = value[method](...args);

            if (value.length > MAX_EXPRESSION_VALUE_LENGTH) {
                throw new Error("expression_value_too_large");
            }
        }

        return value;
    }

    parseStringLiteral() {
        const quote = this.input[this.index++];
        let value = "";

        while (this.index < this.input.length) {
            const char = this.input[this.index++];

            if (char === quote) {
                if (value.length > MAX_EXPRESSION_VALUE_LENGTH) {
                    throw new Error("expression_value_too_large");
                }

                return value;
            }

            if (char !== "\\") {
                value += char;
                continue;
            }

            if (this.index >= this.input.length) {
                throw new Error("unterminated_string_escape");
            }

            const escaped = this.input[this.index++];

            if (escaped === "\n") continue;

            if (escaped === "\r") {
                if (this.input[this.index] === "\n") this.index++;
                continue;
            }

            const simpleEscapes = {
                n: "\n",
                r: "\r",
                t: "\t",
                b: "\b",
                f: "\f",
                v: "\v",
                "0": "\0",
            };

            if (Object.hasOwn(simpleEscapes, escaped)) {
                value += simpleEscapes[escaped];
                continue;
            }

            if (escaped === "x") {
                const hex = this.input.slice(this.index, this.index + 2);

                if (!/^[0-9a-f]{2}$/i.test(hex)) {
                    throw new Error("invalid_hex_escape");
                }

                value += String.fromCharCode(parseInt(hex, 16));
                this.index += 2;
                continue;
            }

            if (escaped === "u") {
                if (this.input[this.index] === "{") {
                    const close = this.input.indexOf("}", this.index + 1);

                    if (close === -1) {
                        throw new Error("invalid_unicode_escape");
                    }

                    const hex = this.input.slice(this.index + 1, close);

                    if (!/^[0-9a-f]{1,6}$/i.test(hex)) {
                        throw new Error("invalid_unicode_escape");
                    }

                    const codePoint = parseInt(hex, 16);

                    if (codePoint > 0x10ffff) {
                        throw new Error("invalid_unicode_escape");
                    }

                    value += String.fromCodePoint(codePoint);
                    this.index = close + 1;
                    continue;
                }

                const hex = this.input.slice(this.index, this.index + 4);

                if (!/^[0-9a-f]{4}$/i.test(hex)) {
                    throw new Error("invalid_unicode_escape");
                }

                value += String.fromCharCode(parseInt(hex, 16));
                this.index += 4;
                continue;
            }

            // JavaScript treats an escaped non-special character as itself.
            value += escaped;

            if (value.length > MAX_EXPRESSION_VALUE_LENGTH) {
                throw new Error("expression_value_too_large");
            }
        }

        throw new Error("unterminated_string_literal");
    }

    parseIntegerArguments() {
        this.skipWhitespace();

        if (this.input[this.index] !== "(") {
            throw new Error("expected_method_arguments");
        }

        this.index++;
        this.skipWhitespace();

        if (this.input[this.index] === ")") {
            this.index++;
            return [];
        }

        const args = [];

        while (true) {
            this.skipWhitespace();

            const match = /^[+-]?\d+/.exec(
                this.input.slice(this.index)
            );

            if (!match) {
                throw new Error("string_method_requires_integer_arguments");
            }

            const value = Number(match[0]);

            if (!Number.isSafeInteger(value) || Math.abs(value) > 1000000) {
                throw new Error("string_method_argument_out_of_range");
            }

            args.push(value);
            this.index += match[0].length;
            this.skipWhitespace();

            if (this.input[this.index] === ")") {
                this.index++;
                return args;
            }

            if (this.input[this.index] !== "," || args.length >= 2) {
                throw new Error("invalid_string_method_arguments");
            }

            this.index++;
        }
    }
}

function extractElementAssignments(html) {
    if (typeof html !== "string") return [];

    const assignments = [];

    const pattern =
        /document\s*\.\s*getElementById\s*\(\s*(["'])([\w-]+)\1\s*\)\s*\.\s*innerHTML\s*=\s*/gi;

    let match;

    while (
        assignments.length < MAX_ASSIGNMENTS &&
        (match = pattern.exec(html)) !== null
    ) {
        const expressionStart = pattern.lastIndex;
        const expression = html.slice(
            expressionStart,
            expressionStart + MAX_EXPRESSION_LENGTH
        );

        try {
            const value = new StringExpressionParser(expression).parseExpression();

            if (value) {
                assignments.push({
                    elementId: match[2].toLowerCase(),
                    value,
                    index: match.index,
                });
            }
        } catch {
            // Ignoramos expresiones que no pertenezcan a la gramática segura.
        }
    }

    return assignments;
}

function normalizeVideoUrl(rawValue, pageUrl) {
    if (typeof rawValue !== "string" || !rawValue.trim()) return null;

    const cleaned = rawValue
        .trim()
        .replaceAll("\\/", "/")
        .replace(/\\&/gi, "&")
        .replace(/&amp;/gi, "&");

    let candidate = cleaned;

    if (candidate.startsWith("//")) {
        candidate = `https:${candidate}`;
    } else if (/^[a-z0-9.-]+\/get_video(?:\?|$)/i.test(candidate)) {
        candidate = `https://${candidate}`;
    }

    let url;

    try {
        url = new URL(candidate, pageUrl);
    } catch {
        return null;
    }

    if (
        url.protocol !== "https:" ||
        !isAllowedHost(url.hostname) ||
        url.username ||
        url.password ||
        url.port ||
        url.pathname !== "/get_video" ||
        url.hash
    ) {
        return null;
    }

    const id = url.searchParams.get("id");
    const token = url.searchParams.get("token");

    if (
        !id ||
        !token ||
        id.length > 256 ||
        token.length > 1024
    ) {
        return null;
    }

    // StreamTape's player appends stream=1 to request the playable MP4.
    url.searchParams.set("stream", "1");

    return url.toString();
}

function getVideoLink(html, pageUrl) {
    const assignments = extractElementAssignments(html);

    const rank = new Map(
        ELEMENT_PRIORITY.map((id, index) => [id, index])
    );

    assignments.sort((a, b) => {
        const aRank = rank.has(a.elementId)
            ? rank.get(a.elementId)
            : ELEMENT_PRIORITY.length;

        const bRank = rank.has(b.elementId)
            ? rank.get(b.elementId)
            : ELEMENT_PRIORITY.length;

        return aRank - bRank || b.index - a.index;
    });

    for (const assignment of assignments) {
        const url = normalizeVideoUrl(assignment.value, pageUrl);

        if (url) {
            return {
                url,
                elementId: assignment.elementId,
            };
        }
    }

    return null;
}

function isAccessChallenge(html) {
    return (
        /<title>\s*(?:just a moment|attention required|access denied)/i.test(html) ||
        /verify you are human|checking your browser|cf-chl-/i.test(html)
    );
}

async function fetchEmbedPage(value, signal, request) {
    let currentUrl = value;
    let redirectCount = 0;

    for (
        let attempt = 0;
        attempt <= MAX_REDIRECTS;
        attempt++
    ) {
        if (signal?.aborted) {
            throw createError("RESOLVER_ABORTED");
        }

        const response = await request(currentUrl, {
            timeoutMs: PAGE_TIMEOUT_MS,
            maxBytes: MAX_PAGE_BYTES,
            maxRedirects: 0,
            redirect: "manual",
            signal,
            headers: {
                "User-Agent": USER_AGENT,
                Accept: "text/html,application/xhtml+xml",
                Referer: currentUrl,
            },
        });

        const metadata = getResponseDiagnostics(
            response,
            currentUrl,
            redirectCount
        );

        if (!REDIRECT_CODES.has(response.statusCode)) {
            const html = String(response.body ?? "");

            if (response.statusCode === 403 || response.statusCode === 429) {
                return {
                    error: "blocked",
                    ...metadata,
                };
            }

            if (response.statusCode >= 500) {
                return {
                    error: "unavailable",
                    ...metadata,
                };
            }

            if (response.statusCode !== 200) {
                return {
                    error: "unavailable",
                    ...metadata,
                };
            }

            if (isAccessChallenge(html)) {
                return {
                    error: "needs_browser",
                    ...metadata,
                    pageTitle: getSafePageTitle(html),
                };
            }

            return {
                html,
                url: currentUrl,
                ...metadata,
                pageTitle: getSafePageTitle(html),
            };
        }

        const location = response.headers?.location;

        if (!location || attempt === MAX_REDIRECTS) {
            return {
                error: "redirect_failed",
                ...metadata,
            };
        }

        let nextUrl;

        try {
            nextUrl = new URL(location, currentUrl);
        } catch {
            return {
                error: "redirect_failed",
                ...metadata,
            };
        }

        if (
            nextUrl.protocol !== "https:" ||
            !isValidEmbedUrl(nextUrl.toString())
        ) {
            return {
                error: "redirect_rejected",
                ...metadata,
            };
        }

        currentUrl = nextUrl.toString();
        redirectCount++;
    }

    return {
        error: "redirect_failed",
        host: getSafeHost(currentUrl),
        redirectCount,
    };
}

function getProviderTtl(videoUrl) {
    try {
        const expiresValue = Number(
            new URL(videoUrl).searchParams.get("expires")
        );

        if (!Number.isSafeInteger(expiresValue) || expiresValue <= 0) {
            return 180;
        }

        const expiresSeconds = expiresValue > 1e12
            ? Math.floor(expiresValue / 1000)
            : expiresValue;

        const remaining = expiresSeconds - Math.floor(Date.now() / 1000);

        if (remaining <= 0) return 1;

        return Math.min(3600, remaining);
    } catch {
        return 180;
    }
}

function getSafeHost(value) {
    try {
        return new URL(value).hostname.toLowerCase();
    } catch {
        return "invalid";
    }
}

function diagnostic(event, details = {}) {
    console.info("[STREAMTAPE RESOLVER]", {
        event,
        ...details,
    });
}

function isAbort(error, signal) {
    return (
        error?.code === "RESOLVER_ABORTED" ||
        signal?.aborted
    );
}

function createStreamtapeExtractor({
    request = requestText,
} = {}) {
    return {
        id: "streamtape",

        match(value) {
            return (
                typeof value === "string" &&
                isValidEmbedUrl(value.trim())
            );
        },

        normalize(value) {
            return String(value || "").trim();
        },

        async resolve(value, { signal } = {}) {
            if (signal?.aborted) {
                throw createError("RESOLVER_ABORTED");
            }

            if (!isValidEmbedUrl(value)) {
                return {
                    streams: [],
                    error: "invalid_url",
                };
            }

            diagnostic("resolution_started", {
                host: getSafeHost(value),
            });

            try {
                const page = await fetchEmbedPage(
                    value,
                    signal,
                    request
                );

                if (page.error) {
                    diagnostic("page_unavailable", {
                        reason: page.error,
                        statusCode: page.statusCode ?? null,
                        host: page.host ?? getSafeHost(value),
                        contentType: page.contentType ?? null,
                        contentLength: page.contentLength ?? null,
                        responseBytes: page.responseBytes ?? null,
                        redirectCount: page.redirectCount ?? 0,
                        pageTitle: page.pageTitle ?? null,
                    });

                    return {
                        streams: [],
                        error: page.error,
                    };
                }

                diagnostic("page_received", {
                    statusCode: page.statusCode,
                    host: page.host,
                    contentType: page.contentType,
                    contentLength: page.contentLength,
                    responseBytes: page.responseBytes,
                    redirectCount: page.redirectCount,
                    pageTitle: page.pageTitle,
                });

                const assignments = extractElementAssignments(page.html);
                const video = getVideoLink(page.html, page.url);

                if (!video) {
                    diagnostic("player_link_not_found", {
                        host: getSafeHost(page.url),
                        assignments: assignments.length,
                    });

                    return {
                        streams: [],
                        error: "unsupported_player",
                    };
                }

                diagnostic("video_link_found", {
                    pageHost: getSafeHost(page.url),
                    mediaHost: getSafeHost(video.url),
                    elementId: video.elementId,
                });

                return {
                    streams: [{
                        url: video.url,
                        kind: "mp4",
                        quality: "Desconocida",
                        lang: "Desconocido",
                        server: "StreamTape",
                        referer: page.url,
                        headers: [{
                            name: "User-Agent",
                            value: USER_AGENT,
                        }],
                        ttl: getProviderTtl(video.url),
                    }],
                    error: null,
                };
            } catch (error) {
                if (isAbort(error, signal)) {
                    throw error;
                }

                if (
                    error?.code === "BLOCKED_RESOLVER_HOST" ||
                    error?.code === "BLOCKED_RESOLVER_IP"
                ) {
                    diagnostic("resolution_blocked", {
                        host: getSafeHost(value),
                        code: error.code,
                    });

                    return {
                        streams: [],
                        error: "blocked",
                    };
                }

                diagnostic("resolution_failed", {
                    host: getSafeHost(value),
                    code: error?.code ?? null,
                    message:
                        typeof error?.message === "string"
                            ? error.message.slice(0, 120)
                            : null,
                });

                return {
                    streams: [],
                    error: "unavailable",
                };
            }
        },
    };
}

export const streamtapeExtractor = createStreamtapeExtractor();

export const streamtapeInternals = {
    STREAMTAPE_HOSTS,
    EMBED_PATH,
    isValidEmbedUrl,
    extractElementAssignments,
    normalizeVideoUrl,
    getVideoLink,
    fetchEmbedPage,
    getProviderTtl,
    getSafePageTitle,
    getResponseDiagnostics,
};

export { createStreamtapeExtractor };
