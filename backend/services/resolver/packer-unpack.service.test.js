
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { unpack } from "./packer-unpack.service.js";

describe("packer-unpack.service", () => {
    it("desempaqueta un payload con radix 10", () => {
        const source = `eval(function(p,a,c,k,e,d){return p}('0 1 2',10,3,'hello|world|video'.split('|'),0,{}))`;

        assert.equal(unpack(source), "hello world video");
    });

    it("desempaqueta un payload con radix 2", () => {
        const source = `eval(function(p,a,c,k,e,d){return p}('0 1',2,2,'hello|world'.split('|'),0,{}))`;

        assert.equal(unpack(source), "hello world");
    });

    it("desempaqueta un payload con radix 16", () => {
        const source = `eval(function(p,a,c,k,e,d){return p}('a b',16,12,'zero|one|two|three|four|five|six|seven|eight|nine|hello|world'.split('|'),0,{}))`;

        assert.equal(unpack(source), "hello world");
    });

    it("desempaqueta el formato de radix 62", () => {
        const source = `eval(function(p,a,c,k,e,d){return p}('10 11',62,64,'${Array.from({ length: 64 }, (_, i) => i === 62 ? "hello" : i === 63 ? "world" : `x${i}`).join("|")}'.split('|'),0,{}))`;

        assert.equal(unpack(source), "hello world");
    });

    it("rechaza entradas que no son texto", () => {
        assert.throws(() => unpack(null), /must be a string/i);
    });

    it("rechaza payloads sin formato P.A.C.K.E.R.", () => {
        assert.throws(() => unpack("HTML normal"), /Could not make sense/i);
    });

    it("rechaza radix no soportadas", () => {
        const source = `eval(function(p,a,c,k,e,d){return p}('0',100,1,'hello'.split('|'),0,{}))`;

        assert.throws(() => unpack(source), /Unsupported P.A.C.K.E.R. radix/i);
    });

    it("rechaza tablas de símbolos inconsistentes", () => {
        const source = `eval(function(p,a,c,k,e,d){return p}('0',10,2,'hello'.split('|'),0,{}))`;

        assert.throws(() => unpack(source), /Malformed P.A.C.K.E.R. symtab/i);
    });

    it("desempaqueta correctamente la base 95", () => {
        const symbols = Array.from(
            { length: 95 },
            (_, index) => `x${index}`
        );
    
        // En el alfabeto de base 95, x corresponde al índice 82.
        symbols[88] = "hello";
    
        const source =
            `eval(function(p,a,c,k,e,d){return p}('x',95,95,'${symbols.join("|")}'.split('|'),0,{}))`;
    
        assert.equal(unpack(source), "hello");
    });

    it("reemplaza referencias a cadenas con comillas escapadas", () => {
        const source =
            `eval(function(p,a,c,k,e,d){return p}('0',10,1,'hello'.split('|'),0,{}))`;

        assert.equal(unpack(source), "hello");
    });

    it("conserva correctamente los escapes de una tabla de cadenas", () => {
        const packedCode = String.raw`var _strings=["hola\n mundo","dijo \"hola\"","ruta\\video"]; _strings[0] + _strings[1] + _strings[2];`;
    
        const source =
            `eval(function(p,a,c,k,e,d){return p}('0',10,1,'${packedCode}'.split('|'),0,{}))`;
    
        const result = unpack(source);
    
        assert.equal(
            result,
            String.raw` "hola\n mundo" + "dijo \"hola\"" + "ruta\\video";`
        );
    });

});