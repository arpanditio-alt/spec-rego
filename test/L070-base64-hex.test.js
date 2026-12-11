import assert from 'node:assert/strict';
import { test } from 'node:test';

import { rego } from '../src/index.js';

const rows = (query, opts = {}) => JSON.parse(rego({ modules: [], query, ...opts }));
const bound = (query, opts) => rows(query, opts).map((r) => r.bindings ?? {});
const one = (query, opts) => bound(query, opts)[0]?.x;
const strictErr = (query) => {
  try {
    rego({ modules: [], query, strict: true });
  } catch (e) {
    return `${e.code}: ${e.message}`;
  }
  return null;
};

test('base64.encode pads the standard alphabet over UTF-8 bytes', () => {
  assert.equal(one('x := base64.encode("")'), '');
  assert.equal(one('x := base64.encode("a")'), 'YQ==');
  assert.equal(one('x := base64.encode("ab")'), 'YWI=');
  assert.equal(one('x := base64.encode("abc")'), 'YWJj');
  assert.equal(one('x := base64.encode("hello world")'), 'aGVsbG8gd29ybGQ=');
  assert.equal(one('x := base64.encode("✓")'), '4pyT');
  assert.equal(one('x := base64.encode("a/b+c")'), 'YS9iK2M=');
});

test('base64.decode reads Go quanta, skipping CR and LF', () => {
  assert.equal(one('x := base64.decode("aGVsbG8=")'), 'hello');
  assert.equal(one('x := base64.decode("YQ==")'), 'a');
  assert.equal(one('x := base64.decode("YWI=")'), 'ab');
  assert.equal(one('x := base64.decode("YWJj")'), 'abc');
  assert.equal(one('x := base64.decode("YW\\nJj\\r\\nZA==")'), 'abcd');
  assert.equal(one('x := base64.decode("YQ\\n==")'), 'a');
  assert.equal(one('x := base64.decode("")'), '');
});

test('base64.decode refuses unfinished and misplaced padding at Go byte positions', () => {
  assert.deepEqual(bound('x := base64.decode("YQ")'), []);
  assert.equal(strictErr('x := base64.decode("YQ")'),
    'eval_builtin_error: base64.decode: illegal base64 data at input byte 0');
  assert.equal(strictErr('x := base64.decode("YWJjZA")'),
    'eval_builtin_error: base64.decode: illegal base64 data at input byte 4');
  assert.equal(strictErr('x := base64.decode("YQ==YQ==")'),
    'eval_builtin_error: base64.decode: illegal base64 data at input byte 4');
  assert.equal(strictErr('x := base64.decode("Y!Q=")'),
    'eval_builtin_error: base64.decode: illegal base64 data at input byte 1');
  assert.equal(strictErr('x := base64.decode("Y===")'),
    'eval_builtin_error: base64.decode: illegal base64 data at input byte 1');
  assert.equal(strictErr('x := base64.decode("YQ=")'),
    'eval_builtin_error: base64.decode: illegal base64 data at input byte 3');
  assert.equal(strictErr('x := base64.decode("YQ== ")'),
    'eval_builtin_error: base64.decode: illegal base64 data at input byte 4');
});

test('base64.is_valid answers instead of throwing', () => {
  assert.equal(one('x := base64.is_valid("YQ==")'), true);
  assert.equal(one('x := base64.is_valid("YQ")'), false);
  assert.equal(one('x := base64.is_valid("YQ==\\n")'), true);
  assert.equal(one('x := base64.is_valid("")'), true);
  assert.equal(one('x := base64.is_valid("####")'), false);
});

test('decoded invalid UTF-8 reads as U+FFFD per byte', () => {
  assert.equal(one('x := base64.decode("/w==")'), '�');
  assert.equal(one('x := base64.decode("//79")'), '���');
  assert.equal(one('x := count(base64.decode("2E84ZuPUd7zfvCZSNEchVpDEIj6PL7JfLpIqyxVG16k="))'), 30);
});

test('base64url uses the URL alphabet, with and without padding', () => {
  assert.equal(one('x := base64url.encode("a/b+c")'), 'YS9iK2M=');
  assert.equal(one('x := base64url.encode("\\u00fb\\u00ff")'), 'w7vDvw==');
  assert.equal(one('x := base64url.encode_no_pad("a")'), 'YQ');
  assert.equal(one('x := base64url.encode_no_pad("ab")'), 'YWI');
  assert.equal(one('x := base64url.decode("YQ")'), 'a');
  assert.equal(one('x := base64url.decode("YWI")'), 'ab');
  assert.equal(one('x := base64url.decode("YQ==")'), 'a');
  assert.equal(one('x := base64url.decode("-_8")'), '��');
  assert.equal(one('x := base64url.decode("YQ\\n==")'), 'a');
});

test('base64url.decode refuses a 1-mod-4 tail without padding, in OPA words', () => {
  assert.equal(strictErr('x := base64url.decode("Y")'),
    'eval_builtin_error: base64url.decode: illegal base64url string: Y');
  assert.equal(strictErr('x := base64url.decode("YQ==\\n")'),
    'eval_builtin_error: base64url.decode: illegal base64url string: YQ==\n');
  assert.equal(strictErr('x := base64url.decode(" YQ==")'),
    'eval_builtin_error: base64url.decode: illegal base64 data at input byte 0');
});

test('hex.encode writes lowercase hex of the UTF-8 bytes', () => {
  assert.equal(one('x := hex.encode("")'), '');
  assert.equal(one('x := hex.encode("hello")'), '68656c6c6f');
  assert.equal(one('x := hex.encode("é")'), 'c3a9');
  assert.equal(one('x := hex.encode("✓")'), 'e29c93');
});

test('hex.decode reads either case and names Go invalid bytes', () => {
  assert.equal(one('x := hex.decode("68656C6C6F")'), 'hello');
  assert.equal(one('x := hex.decode("c3a9")'), 'é');
  assert.equal(one('x := hex.decode("")'), '');
  assert.equal(strictErr('x := hex.decode("0g")'),
    "eval_builtin_error: hex.decode: encoding/hex: invalid byte: U+0067 'g'");
  assert.equal(strictErr('x := hex.decode("g0")'),
    "eval_builtin_error: hex.decode: encoding/hex: invalid byte: U+0067 'g'");
  assert.equal(strictErr('x := hex.decode("abc")'),
    'eval_builtin_error: hex.decode: encoding/hex: odd length hex string');
  assert.equal(strictErr('x := hex.decode("abg")'),
    "eval_builtin_error: hex.decode: encoding/hex: invalid byte: U+0067 'g'");
  assert.equal(strictErr('x := hex.decode("a\\u0001")'),
    'eval_builtin_error: hex.decode: encoding/hex: invalid byte: U+0001');
});

test('round trips through encode and decode are the identity on text', () => {
  for (const s of ['héllo', '𝄞 music', 'a/b+c=', 'line1\nline2']) {
    const lit = JSON.stringify(s);
    assert.equal(one(`x := base64.decode(base64.encode(${lit}))`), s);
    assert.equal(one(`x := base64url.decode(base64url.encode_no_pad(${lit}))`), s);
    assert.equal(one(`x := hex.decode(hex.encode(${lit}))`), s);
  }
});

test('a wrong operand type is the operand error, undefined when not strict', () => {
  assert.deepEqual(bound('x := base64.encode(input.x)', { input: '{"x":1}' }), []);
  assert.equal(
    (() => {
      try {
        rego({ modules: [], query: 'x := base64.encode(input.x)', input: '{"x":1}', strict: true });
      } catch (e) {
        return `${e.code}: ${e.message}`;
      }
      return null;
    })(),
    'eval_type_error: base64.encode: operand 1 must be string but got number');
  assert.equal(
    (() => {
      try {
        rego({ modules: [], query: 'x := hex.decode(input.x)', input: '{"x":null}', strict: true });
      } catch (e) {
        return `${e.code}: ${e.message}`;
      }
      return null;
    })(),
    'eval_type_error: hex.decode: operand 1 must be string but got null');
});

test('the output argument form binds the result', () => {
  assert.deepEqual(bound('base64.encode("a", x)'), [{ x: 'YQ==' }]);
  assert.deepEqual(bound('hex.decode("61", x)'), [{ x: 'a' }]);
});

test('base64.is_valid answers false for a non-string operand', () => {
  assert.equal(one('x := base64.is_valid(input.x)', { input: '{"x":42}' }), false);
  assert.equal(one('x := base64.is_valid(input.x)', { input: '{"x":null}' }), false);
  assert.equal(one('x := base64.is_valid(input.x)', { input: '{"x":[1]}' }), false);
  assert.equal(one('x := base64.is_valid(input.x)', { input: '{"x":"YQ=="}' }), true);
});

test('a composite argument is a compile-time type error', () => {
  for (const q of [
    'x := base64.encode([1])',
    'x := base64.decode({"a": 1})',
    'x := hex.encode({1, 2})',
    'x := base64url.decode(["YQ=="])',
  ]) {
    assert.match(strictErr(q) ?? '', /^rego_type_error: (base64|base64url|hex)\.(encode|decode): invalid argument\(s\)$/);
  }
});

test('a variable bound to a known kind is a compile-time type error', () => {
  assert.equal(strictErr('y := 3; x := base64.encode(y)'),
    'rego_type_error: base64.encode: invalid argument(s)');
  assert.equal(strictErr('y = [1]; x := hex.decode(y)'),
    'rego_type_error: hex.decode: invalid argument(s)');
  assert.equal(strictErr('some y in [1, 2]; x := base64.is_valid(y)'),
    'rego_type_error: base64.is_valid: invalid argument(s)');
  assert.equal(one('y := "a"; x := base64.encode(y)'), 'YQ==');
});

test('an output argument of the wrong kind is a compile-time type error', () => {
  assert.equal(strictErr('base64.encode("a", [x])'),
    'rego_type_error: base64.encode: invalid argument(s)');
  assert.equal(strictErr('base64.encode("a", 1)'),
    'rego_type_error: base64.encode: invalid argument(s)');
  assert.equal(strictErr('base64.is_valid("YQ==", "x")'),
    'rego_type_error: base64.is_valid: invalid argument(s)');
  assert.deepEqual(bound('base64.encode("a", "YQ==")'), [{}]);
});

test('a data ref of a complete rule of known kind is a compile-time type error', () => {
  const modules = ['package test\np := 3\nq := "a"'];
  assert.equal(
    (() => {
      try {
        rego({ modules, query: 'x := base64.encode(data.test.p)' });
      } catch (e) {
        return `${e.code}: ${e.message}`;
      }
      return null;
    })(),
    'rego_type_error: base64.encode: invalid argument(s)');
  assert.equal(rows('x := base64.encode(data.test.q)', { modules })[0].bindings.x, 'YQ==');
});
