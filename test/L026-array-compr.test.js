import assert from 'node:assert/strict';
import { test } from 'node:test';

import { rego } from '../src/index.js';

const rows = (query, opts = {}) => JSON.parse(rego({ modules: [], query, ...opts }));
const bound = (query, opts) => rows(query, opts).map((r) => r.bindings ?? {});
const one = (query, opts) => bound(query, opts)[0]?.x;
const err = (query, opts = {}) => {
  try {
    rego({ modules: [], query, ...opts });
  } catch (e) {
    return `${e.code}: ${e.message}`;
  }
  return null;
};

test('an array comprehension collects the term once per body binding, in order', () => {
  assert.deepEqual(one('x := [v | v := [3, 1, 2][_]]'), [3, 1, 2]);
  assert.deepEqual(one('x := [v | v := [3, 1, 2][_]; v > 1]'), [3, 2]);
  assert.deepEqual(one('x := [v | v := 1; false]'), []);
  assert.deepEqual(one('x := [[v, v] | v := [1, 2][_]]'), [[1, 1], [2, 2]]);
  assert.deepEqual(one('x := [(a + b) | [a, b] := [[1, 2], [3, 4]][_]]'), [3, 7]);
  assert.equal(err('x := [a + b | [a, b] := [[1, 2]][_]]')?.startsWith('rego_parse_error'), true);
});

test('comprehension variables are local; bound outer variables are captured', () => {
  assert.deepEqual(one('v := 1; x := [v | v := 2]'), [2]);
  assert.deepEqual(one('v := 5; x := [w | w := v]'), [5]);
  assert.deepEqual(bound('x := [v | v := 2]'), [{ x: [2] }]);
  assert.deepEqual(one('x := [[w | w := v] | v := [1, 2][_]]'), [[1], [2]]);
  assert.deepEqual(one('x := [[v | v := 2] | v := 1]'), [[2]]);
});

test('some, some-in, every and not work inside a comprehension body', () => {
  assert.deepEqual(one('x := [v | some v in [1, 2]]'), [1, 2]);
  assert.deepEqual(one('x := [v | v := [1, 2, 3][_]; not v == 2]'), [1, 3]);
  assert.deepEqual(one('x := [v | v := [1, 2][_]; every w in [v] { w > 0 }]'), [1, 2]);
});

test('a term undefined for a binding contributes nothing', () => {
  assert.deepEqual(one('x := [input.nope | true]', { input: '{}' }), []);
  assert.deepEqual(one('x := [input.a[i] | i := 1]', { input: '{"a":[10,20]}' }), [20]);
});

test('unsafe and declaration errors match OPA', () => {
  assert.equal(err('x := [v | w := 1]'), 'rego_unsafe_var_error: var v is unsafe');
  assert.equal(err('x := [v | v := w]'), 'rego_unsafe_var_error: var w is unsafe');
  assert.equal(err('x := [v | v := 1; v := 2]'), 'rego_compile_error: var v assigned above');
  assert.equal(err('x := [v | v = 1; v := 2]'), 'rego_compile_error: var v referenced above');
  assert.equal(err('x := [v | some v; v := 1]'), 'rego_compile_error: var v declared above');
  assert.equal(err('x := [1 | some v; true]'), 'rego_compile_error: declared var v unused');
  assert.equal(err('x := [v | ]'), 'rego_parse_error: unexpected "]" token');
});
