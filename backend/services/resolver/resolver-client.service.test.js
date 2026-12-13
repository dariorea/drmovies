import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
    requestBuffer,
    requestText,
} from "./resolver-client.service.js";

describe("resolver-client.service", () => {
    it("rechaza protocolos que no sean HTTP o HTTPS", async () => {
        await assert.rejects(
            requestBuffer("file:///etc/passwd"),
            { code: "UNSUPPORTED_RESOLVER_PROTOCOL" }
        );
    });

    it("rechaza URLs con credenciales", async () => {
        await assert.rejects(
            requestBuffer("https://user:pass@example.com/video"),
            { code: "INVALID_RESOLVER_URL" }
        );
    });

    it("rechaza puertos no predeterminados", async () => {
        await assert.rejects(
            requestBuffer("https://example.com:8443/video"),
            { code: "INVALID_RESOLVER_URL" }
        );
    });

    it("rechaza direcciones IPv4 privadas literales", async () => {
        await assert.rejects(
            requestBuffer("http://127.0.0.1/video"),
            { code: "BLOCKED_RESOLVER_IP" }
        );
    });

    it("rechaza direcciones IPv6 locales literales", async () => {
        await assert.rejects(
            requestBuffer("http://[::1]/video"),
            { code: "BLOCKED_RESOLVER_IP" }
        );
    });

    it("rechaza hosts locales", async () => {
        await assert.rejects(
            requestBuffer("http://localhost/video"),
            { code: "BLOCKED_RESOLVER_HOST" }
        );
    });

    it("rechaza dominios internos", async () => {
        await assert.rejects(
            requestBuffer("http://server.internal/video"),
            { code: "BLOCKED_RESOLVER_HOST" }
        );
    });

    it("rechaza dominios de prueba reservados", async () => {
        await assert.rejects(
            requestBuffer("http://example.test/video"),
            { code: "BLOCKED_RESOLVER_HOST" }
        );
    });

    it("rechaza encabezados no permitidos", async () => {
        await assert.rejects(
            requestBuffer("https://example.com/video", {
                headers: {
                    Cookie: "session=123",
                },
            }),
            { code: "UNSUPPORTED_RESOLVER_HEADER" }
        );
    });

    it("rechaza encabezados con CRLF", async () => {
        await assert.rejects(
            requestBuffer("https://example.com/video", {
                headers: {
                    Referer: "https://example.com/\r\nX-Test: injected",
                },
            }),
            { code: "INVALID_RESOLVER_HEADER_VALUE" }
        );
    });

    it("rechaza límites de respuesta inválidos", async () => {
        await assert.rejects(
            requestBuffer("https://example.com/video", {
                maxBytes: 20 * 1024 * 1024,
            }),
            { code: "INVALID_RESOLVER_MAX_BYTES" }
        );
    });

    it("rechaza timeouts fuera del rango permitido", async () => {
        await assert.rejects(
            requestBuffer("https://example.com/video", {
                timeoutMs: 500,
            }),
            { code: "INVALID_RESOLVER_TIMEOUT" }
        );
    });

    it("rechaza métodos HTTP no permitidos", async () => {
        await assert.rejects(
            requestBuffer("https://example.com/video", {
                method: "PUT",
            }),
            { code: "UNSUPPORTED_RESOLVER_METHOD" }
        );
    });

    it("rechaza cuerpos GET", async () => {
        await assert.rejects(
            requestBuffer("https://example.com/video", {
                method: "GET",
                body: "test",
            }),
            { code: "RESOLVER_BODY_REQUIRES_POST" }
        );
    });

    it("rechaza cuerpos POST de tipo inválido", async () => {
        await assert.rejects(
            requestBuffer("https://example.com/video", {
                method: "POST",
                body: { test: true },
            }),
            { code: "INVALID_RESOLVER_BODY" }
        );
    });

    it("rechaza cuerpos POST demasiado grandes", async () => {
        await assert.rejects(
            requestBuffer("https://example.com/video", {
                method: "POST",
                body: "x".repeat(33 * 1024),
            }),
            { code: "RESOLVER_BODY_TOO_LARGE" }
        );
    });

    it("exporta requestBuffer y requestText", () => {
        assert.equal(typeof requestBuffer, "function");
        assert.equal(typeof requestText, "function");
    });

    it("exporta las funciones de descarga de texto y buffer", () => {
        assert.equal(typeof requestBuffer, "function");
        assert.equal(typeof requestText, "function");
    });
});