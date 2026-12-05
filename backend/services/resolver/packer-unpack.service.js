
const ALPHABET = {
    62: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
    95: " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~",
};

const MAX_SOURCE_LENGTH = 2 * 1024 * 1024;
const MAX_SYMBOLS = 10000;

function filterargs(source) {
    const juicers = [
        /\}\('(.*)', *(\d+|\[\]), *(\d+), *'(.*)'\.split\('\|'\), *(\d+), *(.*)\)\)/s,
        /\}\('(.*)', *(\d+|\[\]), *(\d+), *'(.*)'\.split\('\|'\)/s,
    ];

    for (const regex of juicers) {
        const match = regex.exec(source);

        if (!match) continue;

        const radix = match[2] === "[]"
            ? 62
            : Number.parseInt(match[2], 10);

        const count = Number.parseInt(match[3], 10);
        const symtab = match[4].split("|");

        if (
            !Number.isInteger(radix) ||
            radix < 2 ||
            radix > 95
        ) {
            throw new Error("Unsupported P.A.C.K.E.R. radix.");
        }

        if (
            !Number.isInteger(count) ||
            count < 0 ||
            count > MAX_SYMBOLS ||
            count !== symtab.length
        ) {
            throw new Error("Malformed P.A.C.K.E.R. symtab.");
        }

        return {
            payload: match[1],
            symtab,
            radix,
            count,
        };
    }

    throw new Error("Could not make sense of P.A.C.K.E.R. data.");
}


function makeUnbaser(base) {
    if (base >= 2 && base <= 36) {
        return (value) => {
            const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz".slice(0, base);

            if (
                typeof value !== "string" ||
                !value ||
                [...value.toLowerCase()].some(
                    (char) => !alphabet.includes(char)
                )
            ) {
                throw new Error("Invalid encoded symbol.");
            }

            return Number.parseInt(value, base);
        };
    }

    let alphabet = ALPHABET[base];

    if (!alphabet && base > 36 && base < 62) {
        alphabet = ALPHABET[62].slice(0, base);
    }

    if (!alphabet) {
        throw new Error("Unsupported base encoding.");
    }

    const dict = new Map(
        [...alphabet].map((character, index) => [character, index])
    );

    return (value) => {
        let result = 0;
        const characters = [...String(value)];
    
        for (let i = 0; i < characters.length; i++) {
            const digit = dict.get(characters[characters.length - 1 - i]);
    
            if (digit === undefined) {
                throw new Error("Invalid encoded symbol.");
            }
    
            result += Math.pow(base, i) * digit;
    
            if (!Number.isSafeInteger(result)) {
                throw new Error("P.A.C.K.E.R. symbol overflow.");
            }
        }
    
        return result;
    };
}



function replacestrings(source) {
    const regex = /var\s+(_\w+)\s*=\s*(\[((?:"(?:\\.|[^"\\])*"\s*,?\s*)*)\])\s*;/s;

    const match = regex.exec(source);

    if (!match) return source;

    const variableName = match[1];
    const declaration = match[0];

    let lookup;

    try {
        lookup = JSON.parse(match[2]);
    } catch {
        throw new Error("Malformed P.A.C.K.E.R. string table.");
    }

    if (
        !Array.isArray(lookup) ||
        lookup.length > MAX_SYMBOLS ||
        lookup.some((value) => typeof value !== "string")
    ) {
        throw new Error("Invalid P.A.C.K.E.R. string table.");
    }

    const escapedName = variableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const referenceRegex = new RegExp(
        `${escapedName}\\[(\\d+)\\]`,
        "g"
    );

    const output = source.slice(0, match.index) +
        source.slice(match.index + declaration.length);

    return output.replace(referenceRegex, (reference, index) => {
        const value = lookup[Number(index)];

        return value === undefined
            ? reference
            : JSON.stringify(value);
    });
}


export function unpack(source) {
    if (typeof source !== "string") {
        throw new TypeError("P.A.C.K.E.R. source must be a string.");
    }

    if (!source || source.length > MAX_SOURCE_LENGTH) {
        throw new Error("Invalid P.A.C.K.E.R. source size.");
    }

    const { payload, symtab, radix, count } = filterargs(source);

    if (count !== symtab.length) {
        throw new Error("Malformed P.A.C.K.E.R. symtab.");
    }

    const unbase = makeUnbaser(radix);

    const output = payload.replace(/\b\w+\b/g, (word) => {
        const index = unbase(word);

        if (!Number.isInteger(index) || index < 0 || index >= symtab.length) {
            return word;
        }

        return symtab[index] || word;
    });

    return replacestrings(output);
}
