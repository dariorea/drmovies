import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeSource, sourceValidatorInternals } from "./source-validator.service.js";

describe("source validator - iframe", () => {
    it("acepta una fuente iframe oficial de Embed69", async () => {
        const source = await normalizeSource({
            url: "https://embed69.org/f/tt12345678",
            format: "iframe",
            deliveryType: "iframe",
            provider: "Embed69",
        });

        assert.ok(source);
        assert.equal(source.format, "iframe");
        assert.equal(source.deliveryType, "iframe");
    });

    it("rechaza iframes de otros dominios", async () => {
        const source = await normalizeSource({
            url: "https://example.com/f/tt12345678",
            format: "iframe",
            deliveryType: "iframe",
        });

        assert.equal(source, null);
    });

    it("rechaza rutas que no corresponden a Embed69", async () => {
        const source = await normalizeSource({
            url: "https://embed69.org/otra-ruta/tt12345678",
            format: "iframe",
            deliveryType: "iframe",
        });

        assert.equal(source, null);
    });

    it("rechaza URLs de Embed69 con parámetros adicionales", async () => {
        const source = await normalizeSource({
            url: "https://embed69.org/f/tt12345678?redirect=example.com",
            format: "iframe",
            deliveryType: "iframe",
        });

        assert.equal(source, null);
    });

    it("rechaza iframe sin deliveryType iframe", async () => {
        const source = await normalizeSource({
            url: "https://embed69.org/f/tt12345678",
            format: "iframe",
        });

        assert.equal(source, null);
    });
});

describe("source validator - resolver Vimeos", () => {
    const validSource = {
        url: "https://vimeos.net/embed-n1heuxm4500w.html",
        format: "resolver",
        deliveryType: "resolver",
        resolverId: "vimeos",
        resolverProvider: "LaMovie",
        provider: "LaMovie",
        server: "Vimeos",
        quality: "1080p",
        language: "Latino",
        requiresProxy: true,
    };

    it("acepta un embed Vimeos válido y conserva sus metadatos", async () => {
        const source = await normalizeSource(validSource);

        assert.ok(source);
        assert.equal(source.format, "resolver");
        assert.equal(source.deliveryType, "resolver");
        assert.equal(source.resolverId, "vimeos");
        assert.equal(source.resolverProvider, "LaMovie");
        assert.equal(source.quality, "1080p");
        assert.equal(source.language, "Latino");
    });

    it("rechaza resolvers de otros dominios", async () => {
        const source = await normalizeSource({
            ...validSource,
            url: "https://example.com/embed-n1heuxm4500w.html",
        });

        assert.equal(source, null);
    });

    it("rechaza un resolver sin identificador autorizado", async () => {
        const source = await normalizeSource({
            ...validSource,
            resolverId: "otro",
        });

        assert.equal(source, null);
    });

    it("rechaza parámetros y fragmentos en el embed", async () => {
        const withQuery = await normalizeSource({
            ...validSource,
            url: `${validSource.url}?redirect=example.com`,
        });

        const withHash = await normalizeSource({
            ...validSource,
            url: `${validSource.url}#fragment`,
        });

        assert.equal(withQuery, null);
        assert.equal(withHash, null);
    });

    it("rechaza deliveryType o format inconsistentes", async () => {
        const wrongDelivery = await normalizeSource({
            ...validSource,
            deliveryType: "hls",
        });

        const wrongFormat = await normalizeSource({
            ...validSource,
            format: "hls",
        });

        assert.equal(wrongDelivery, null);
        assert.equal(wrongFormat, null);
    });

describe("source validator - resolver StreamWish y VidHide", () => {
    const validSource = {
        url: "https://streamwish.to/e/abc123",
        format: "resolver",
        deliveryType: "resolver",
        resolverId: "streamwish",
        resolverProvider: "Cuevana Pro",
        provider: "Cuevana Pro",
        server: "StreamWish",
        quality: "1080p",
        language: "Latino",
        requiresProxy: true,
    };

    it("acepta un embed StreamWish válido", async () => {
        const source = await normalizeSource(validSource);

        assert.ok(source);
        assert.equal(source.format, "resolver");
        assert.equal(source.deliveryType, "resolver");
        assert.equal(source.resolverId, "streamwish");
        assert.equal(source.resolverProvider, "Cuevana Pro");
        assert.equal(source.quality, "1080p");
        assert.equal(source.language, "Latino");
        assert.equal(source.requiresProxy, true);
    });

    it("acepta un embed VidHide válido", async () => {
        const source = await normalizeSource({
            ...validSource,
            url: "https://vidhide.com/v/abc123",
            server: "VidHide",
        });

        assert.ok(source);
        assert.equal(source.resolverId, "streamwish");
        assert.equal(source.server, "VidHide");
    });

    it("acepta mirrors autorizados de StreamWish", async () => {
        const hosts = [
            "vibuxer.com",
            "iplayerhls.com",
            "playerwish.com",
            "embedwish.com",
        ];

        for (const host of hosts) {
            const source = await normalizeSource({
                ...validSource,
                url: `https://${host}/e/abc123`,
            });

            assert.ok(source, `Debería aceptar ${host}`);
            assert.equal(source.resolverId, "streamwish");
        }
    });

    it("acepta mirrors autorizados de VidHide", async () => {
        const hosts = [
            "callistanise.com",
            "morencius.com",
            "smoothpre.com",
        ];

        for (const host of hosts) {
            const source = await normalizeSource({
                ...validSource,
                url: `https://${host}/v/abc123`,
                server: "VidHide",
            });

            assert.ok(source, `Debería aceptar ${host}`);
            assert.equal(source.resolverId, "streamwish");
        }
    });

    it("rechaza dominios ajenos", async () => {
        const source = await normalizeSource({
            ...validSource,
            url: "https://example.com/e/abc123",
        });

        assert.equal(source, null);
    });

    it("rechaza rutas incompatibles con la familia del host", async () => {
        const wrongWishPath = await normalizeSource({
            ...validSource,
            url: "https://streamwish.to/v/abc123",
        });

        const wrongVidHidePath = await normalizeSource({
            ...validSource,
            url: "https://vidhide.com/e/abc123",
        });

        assert.equal(wrongWishPath, null);
        assert.equal(wrongVidHidePath, null);
    });

    it("rechaza parámetros, fragmentos y puertos", async () => {
        const withQuery = await normalizeSource({
            ...validSource,
            url: `${validSource.url}?redirect=example.com`,
        });

        const withHash = await normalizeSource({
            ...validSource,
            url: `${validSource.url}#fragment`,
        });

        const withPort = await normalizeSource({
            ...validSource,
            url: "https://streamwish.to:8443/e/abc123",
        });

        assert.equal(withQuery, null);
        assert.equal(withHash, null);
        assert.equal(withPort, null);
    });

    it("rechaza identificadores de resolver no autorizados", async () => {
        const source = await normalizeSource({
            ...validSource,
            resolverId: "otro",
        });

        assert.equal(source, null);
    });

    it("conserva el identificador del resolver al normalizar", async () => {
        const source = await normalizeSource(validSource);

        assert.equal(source?.resolverId, "streamwish");
        assert.equal(source?.resolverProvider, "Cuevana Pro");
    });
});

});

describe("source validator - resolver StreamTape", () => {
    const { validateResolverUrl } = sourceValidatorInternals;

    function isAllowed(urlValue) {
        const url = new URL(urlValue);
        const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
        return validateResolverUrl("streamtape", url, hostname);
    }

    it("acepta embeds StreamTape con las rutas /e/ y /v/", () => {
        const urls = [
            "https://streamtape.com/e/AbCd1234",
            "https://streamtape.com/v/AbCd1234",
            "https://www.streamtape.com/e/AbCd1234",
            "https://strtape.cloud/e/AbCd1234",
            "https://streamta.pe/v/AbCd1234",
        ];

        for (const url of urls) {
            assert.equal(isAllowed(url), true, `Debió aceptar ${url}`);
        }
    });

    it("rechaza dominios ajenos, rutas inválidas y parámetros", () => {
        const urls = [
            "https://notstreamtape.com/e/AbCd1234",
            "https://streamtape.com/watch/AbCd1234",
            "https://streamtape.com/e/AbCd1234?redirect=example.com",
            "https://streamtape.com:8443/e/AbCd1234",
            "http://streamtape.com/e/AbCd1234",
        ];

        for (const url of urls) {
            assert.equal(isAllowed(url), false, `Debió rechazar ${url}`);
        }
    });
});