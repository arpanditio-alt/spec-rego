# L070-base64-hex

`base64.encode`, `base64.decode`, `base64.is_valid`, `base64url.encode`,
`base64url.encode_no_pad`, `base64url.decode`, `hex.encode`, `hex.decode` over the UTF-8 bytes
of strings.

- `src/builtins/base64-hex.js` registers the eight builtins and exports `base64UrlDecode(text)`
  (the bytes of a base64url text, padded or not, or null) for L088-jwt-decode.
- A string's bytes are its UTF-8 encoding. A decoded byte sequence that is not valid UTF-8
  reads as U+FFFD per invalid byte, as Go's JSON encoding of OPA's string writes it; the UTF-8
  accept ranges (overlong forms, surrogates and values past U+10FFFF refused one byte at a
  time) follow Go's `utf8` package, so `count` of a decoded text matches OPA's rune count.
- Decoding follows Go's `encoding/base64` quantum rules with its byte positions: CR and LF are
  skipped anywhere, padding closes the input (anything but CR/LF after it is illegal at its
  position), a lone `=` after one or two quantum characters is illegal at its position, a
  missing second `=` is illegal at the position after the skipped newlines (or at the first
  `=` when another character stands there), and an unfinished final quantum reports the
  position where that quantum began. Errors are `illegal base64 data at input byte N` as
  `eval_builtin_error`, undefined when not strict.
- `base64.is_valid` answers the same decode as a boolean, and false for a non-string operand
  (OPA answers rather than failing on the operand's type).
- `src/builtins/base64-hex/types.js` registers the `types` compile stage for these eight
  builtins only: a call whose argument's kind is known on its face to miss the declaration — a
  composite literal, a comprehension, a variable an earlier literal bound to a known kind, a
  data ref of a complete rule of known kind, or an output argument whose known kind is not the
  result kind — is refused as `rego_type_error: <name>: invalid argument(s)`, as OPA's type
  checker refuses it. The general type checker remains L035's leaf.
- `base64url.decode` is OPA's padding rule: a text ending in `=` decodes as it stands;
  otherwise a length of 1 mod 4 is refused as `illegal base64url string: <text>` and a short
  tail is padded before the URL alphabet decodes it.
- Hex follows Go's `encoding/hex`: either case reads, an invalid byte is named in Go's `%#U`
  form (`U+0067 'g'` when printable, else `U+0001`), and an odd length with a valid last digit
  is `encoding/hex: odd length hex string`.

Re-verified 2026-12-12 against campaign main `cee8630` (L007/L008/L011/L013/L014 landed):
all 19 public L070 examples pass (baseline 0), full public-pool Delta is exactly
`[L070-base64-hex]` with 0 regressions, leaf tests 17/17, and the campaign gate is clean
(ESLint 0, dependency-cruiser 0, duplication 0%).
