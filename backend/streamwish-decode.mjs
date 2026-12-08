import fs from 'node:fs';

const source = fs.readFileSync('streamwish-main.js', 'utf8');
const start = source.indexOf('function _0x140d(){const _0x2bf48a=[');
const end = source.indexOf('];_0x140d=function', start);

if (start < 0 || end < 0) throw new Error('No se encontró la tabla');

const raw = source.slice(start, end);
const table = [...raw.matchAll(/'((?:\\.|[^'\\])*)'/g)]
  .map(m => m[1]);

if (table.length !== 582) {
  throw new Error(`Cantidad inesperada de cadenas: ${table.length}`);
}

// Rotación confirmada
for (let i = 0; i < 266; i++) {
  table.push(table.shift());
}

function base64Decode(input) {
  const alphabet =
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
  let output = '', buffer = 0, bits = 0;

  for (const char of input) {
    const value = alphabet.indexOf(char);
    if (value < 0) continue;
    if (value === 64) break;

    buffer = (buffer << 6) | value;
    bits += 6;

    if (bits >= 8) {
      bits -= 8;
      output += '%' + ((buffer >> bits) & 255)
        .toString(16).padStart(2, '0');
    }
  }

  return decodeURIComponent(output);
}

function rc4(input, key) {
  const data = base64Decode(input);
  const state = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;

  for (let i = 0; i < 256; i++) {
    j = (j + state[i] + key.charCodeAt(i % key.length)) % 256;
    [state[i], state[j]] = [state[j], state[i]];
  }

  let i = 0;
  j = 0;
  let output = '';

  for (const char of data) {
    i = (i + 1) % 256;
    j = (j + state[i]) % 256;
    [state[i], state[j]] = [state[j], state[i]];

    output += String.fromCharCode(
      char.charCodeAt(0) ^ state[(state[i] + state[j]) % 256]
    );
  }

  return output;
}

export function decode(index, key) {
  const position = ((index - 184) % 582 + 582) % 582;
  return rc4(table[position], key);
}

console.log('Tabla:', table.length);
console.log('Rotaciones: 266');
const result = decode(355, 'VfWE');
console.log('Resultado original:', result);
console.log('parseInt:', parseInt(result, 10));
