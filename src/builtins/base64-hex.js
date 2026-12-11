// L070-base64-hex: base64.encode, .decode, .is_valid, base64url.encode, .encode_no_pad, .decode, hex.encode, .decode
// (UTF-8 bytes in strings). Its row is in DESIGN.md "Leaves".
//
// Strings are byte strings: a string's bytes are its UTF-8 encoding. A decoded byte sequence
// that is not valid UTF-8 reads as U+FFFD per invalid byte, as Go's JSON encoding of OPA's
// string writes it (DESIGN.md: a string is a well-formed JS string). Decoding follows Go's
// encoding/base64 quantum rules, error positions included: \r and \n are skipped, padding closes
// the input, and an unfinished final quantum reports si-j. base64url.decode is OPA's: a text
// ending in '=' decodes as it stands, else a length of 1 mod 4 is refused and a short tail is
// padded, then the URL
// alphabet decodes. hex follows Go's encoding/hex, whose invalid-byte message names the byte in
// Go's %#U form.

import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';

const STD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const HEX_DIGITS = '0123456789abcdef';

/** The bytes of the string `s`: its UTF-8 encoding (a lone surrogate, which no value holds, as U+FFFD). */
function stringBytes(s) {
  const bytes = [];
  for (let i = 0; i < s.length; i += 1) {
    const cp = s.codePointAt(i);
    if (cp >= 0xd800 && cp <= 0xdfff) {
      bytes.push(0xef, 0xbf, 0xbd);
    } else if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      i += 1;
    }
  }
  return bytes;
}

// Go's utf8 accept ranges: the second byte's window per lead byte (overlong forms, surrogates and
// values past U+10FFFF are refused, one byte at a time).
const ACCEPT = [
  [0xc2, 0xdf, 0x80, 0xbf, 2], [0xe0, 0xe0, 0xa0, 0xbf, 3], [0xe1, 0xec, 0x80, 0xbf, 3],
  [0xed, 0xed, 0x80, 0x9f, 3], [0xee, 0xef, 0x80, 0xbf, 3], [0xf0, 0xf0, 0x90, 0xbf, 4],
  [0xf1, 0xf3, 0x80, 0xbf, 4], [0xf4, 0xf4, 0x80, 0x8f, 4],
];

/** The string of `bytes`: valid UTF-8 read as itself, each invalid byte as U+FFFD (Go's JSON form). */
function bytesString(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
      i += 1;
      continue;
    }
    const row = ACCEPT.find(([lo, hi]) => b >= lo && b <= hi);
    let ok = row !== undefined && i + row[4] <= bytes.length
      && bytes[i + 1] >= row[2] && bytes[i + 1] <= row[3];
    for (let k = 2; ok && k < row[4]; k += 1) ok = bytes[i + k] >= 0x80 && bytes[i + k] <= 0xbf;
    if (!ok) {
      out += '�';
      i += 1;
      continue;
    }
    let cp = b & (0x7f >> row[4]);
    for (let k = 1; k < row[4]; k += 1) cp = (cp << 6) | (bytes[i + k] & 0x3f);
    out += String.fromCodePoint(cp);
    i += row[4];
  }
  return out;
}

/** `bytes` in the base64 `alphabet`, padded to a multiple of four when `pad`. */
function encode64(bytes, alphabet, pad) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = bytes.length - i;
    const v = (bytes[i] << 16) | ((n > 1 ? bytes[i + 1] : 0) << 8) | (n > 2 ? bytes[i + 2] : 0);
    out += alphabet[(v >> 18) & 63] + alphabet[(v >> 12) & 63];
    out += n > 1 ? alphabet[(v >> 6) & 63] : (pad ? '=' : '');
    out += n > 2 ? alphabet[v & 63] : (pad ? '=' : '');
  }
  return out;
}

/**
 * The bytes of the base64 text `s` over `alphabet` under Go's quantum rules, or a thrown
 * builtinError of `name` at Go's byte position.
 */
function decode64(name, s, alphabet) {
  const bytes = stringBytes(s);
  const value = new Map([...alphabet].map((c, k) => [c.charCodeAt(0), k]));
  const out = [];
  const fail = (at) => { throw builtinError(name, `illegal base64 data at input byte ${at}`); };
  let quad = [];
  let padded = false;
  let i = 0;
  const skipNewlines = () => { while (i < bytes.length && (bytes[i] === 10 || bytes[i] === 13)) i += 1; };
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === 10 || b === 13) { i += 1; continue; }
    if (padded) fail(i);
    if (b === 61) { // '='
      if (quad.length < 2) fail(i);
      if (quad.length === 2) {
        i += 1;
        skipNewlines();
        if (i >= bytes.length) fail(i);
        if (bytes[i] !== 61) fail(i - 1);
        i += 1;
        out.push((quad[0] << 2) | (quad[1] >> 4));
      } else {
        i += 1;
        out.push((quad[0] << 2) | (quad[1] >> 4), ((quad[1] & 15) << 4) | (quad[2] >> 2));
      }
      quad = [];
      padded = true;
      continue;
    }
    const v = value.get(b);
    if (v === undefined) fail(i);
    quad.push(v);
    i += 1;
    if (quad.length === 4) {
      out.push((quad[0] << 2) | (quad[1] >> 4), ((quad[1] & 15) << 4) | (quad[2] >> 2), ((quad[2] & 3) << 6) | quad[3]);
      quad = [];
    }
  }
  if (quad.length > 0) fail(bytes.length - quad.length);
  return out;
}

/** The bytes of the base64url text `s` under OPA's padding rule, or a thrown builtinError. */
function decode64Url(name, s) {
  const bytes = stringBytes(s);
  let text = s;
  if (!s.endsWith('=')) {
    if (bytes.length % 4 === 1) throw builtinError(name, `illegal base64url string: ${s}`);
    if (bytes.length % 4 !== 0) text += '='.repeat(4 - (bytes.length % 4));
  }
  return decode64(name, text, URL_ALPHABET);
}

/** base64UrlDecode(text): the bytes of the base64url `text`, padded or not, or null. */
export function base64UrlDecode(text) {
  try {
    return new Uint8Array(decode64Url('base64url.decode', text));
  } catch {
    return null;
  }
}

const PRINTABLE = /^[\p{L}\p{M}\p{N}\p{P}\p{S}]$/u;

/** Go's %#U of the byte `b`: `U+00C3 'Ã'` when printable, else `U+0001`. */
function byteText(b) {
  const head = `U+${b.toString(16).toUpperCase().padStart(4, '0')}`;
  const ch = String.fromCharCode(b);
  return b === 0x20 || PRINTABLE.test(ch) ? `${head} '${ch}'` : head;
}

/** The bytes of the hex text `s` under Go's encoding/hex, or a thrown builtinError of `name`. */
function decodeHex(name, s) {
  const bytes = stringBytes(s);
  const nibble = (b) => {
    if (b >= 48 && b <= 57) return b - 48;
    if (b >= 97 && b <= 102) return b - 87;
    if (b >= 65 && b <= 70) return b - 55;
    return -1;
  };
  const out = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const hi = nibble(bytes[i]);
    if (hi < 0) throw builtinError(name, `encoding/hex: invalid byte: ${byteText(bytes[i])}`);
    const lo = nibble(bytes[i + 1]);
    if (lo < 0) throw builtinError(name, `encoding/hex: invalid byte: ${byteText(bytes[i + 1])}`);
    out.push((hi << 4) | lo);
  }
  if (bytes.length % 2 === 1) {
    const last = bytes[bytes.length - 1];
    if (nibble(last) < 0) throw builtinError(name, `encoding/hex: invalid byte: ${byteText(last)}`);
    throw builtinError(name, 'encoding/hex: odd length hex string');
  }
  return out;
}

const stringArg = (name, args) => operandOf(name, 1, args[0], 'string');

defineBuiltin('base64.encode', { fn: (args, bctx) => encode64(stringBytes(stringArg(bctx.name, args)), STD_ALPHABET, true) });
defineBuiltin('base64.decode', { fn: (args, bctx) => bytesString(decode64(bctx.name, stringArg(bctx.name, args), STD_ALPHABET)) });
defineBuiltin('base64.is_valid', {
  fn: (args, bctx) => {
    // OPA's is_valid answers false for a non-string operand rather than failing on its type.
    if (typeof args[0] !== 'string') return false;
    try {
      decode64(bctx.name, args[0], STD_ALPHABET);
      return true;
    } catch (e) {
      if (e.code === 'eval_builtin_error') return false;
      throw e;
    }
  },
});
defineBuiltin('base64url.encode', { fn: (args, bctx) => encode64(stringBytes(stringArg(bctx.name, args)), URL_ALPHABET, true) });
defineBuiltin('base64url.encode_no_pad', { fn: (args, bctx) => encode64(stringBytes(stringArg(bctx.name, args)), URL_ALPHABET, false) });
defineBuiltin('base64url.decode', { fn: (args, bctx) => bytesString(decode64Url(bctx.name, stringArg(bctx.name, args))) });
defineBuiltin('hex.encode', {
  fn: (args, bctx) => stringBytes(stringArg(bctx.name, args)).map((b) => HEX_DIGITS[b >> 4] + HEX_DIGITS[b & 15]).join(''),
});
defineBuiltin('hex.decode', { fn: (args, bctx) => bytesString(decodeHex(bctx.name, stringArg(bctx.name, args))) });

import './base64-hex/types.js';
