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
const withModule = (body, query, opts = {}) => rego({ modules: [`package test\n\n${body}\n`], query, ...opts });
const errModule = (body, query, opts = {}) => {
  try {
    withModule(body, query, opts);
  } catch (e) {
    return `${e.code}: ${e.message}`;
  }
  return null;
};

test('assign declares a local in queries and bodies', () => {
  assert.equal(one('x := 1'), 1);
  assert.equal(one('x := 1; y := x + 1'), 1);
  assert.deepEqual(bound('x := 1; y := x + 1'), [{ x: 1, y: 2 }]);
  assert.deepEqual(bound('x := [1, 2]; y := x[1]'), [{ x: [1, 2], y: 2 }]);
  assert.equal(JSON.parse(withModule('p := y if { y := 1 }', 'data.test.p = x'))[0].bindings.x, 1);
  assert.equal(JSON.parse(withModule('p := z if { x := 1; y := x + 1; z := y + 1 }', 'data.test.p = x'))[0].bindings.x, 3);
});

test('assign evaluates a generating right side once per value', () => {
  assert.deepEqual(bound('x := [10, 20, 30][_]'), [{ x: 10 }, { x: 20 }, { x: 30 }]);
  assert.deepEqual(bound('x := [10, 20, 30][i]; i == 1'), [{ i: 1, x: 20 }]);
  assert.deepEqual(bound('x := [1, 2, 3][_]; x > 1'), [{ x: 2 }, { x: 3 }]);
  assert.deepEqual(bound('x := data.missing'), []);
  assert.deepEqual(bound('_ := 1'), [{}]);
});

test('assign in a nested body shadows the outer declaration', () => {
  assert.deepEqual(bound('x := 1; every y in [1, 2] { x := y; x == y }; x == 1'), [{ x: 1 }]);
  assert.deepEqual(bound('x := 1; every y in [1, 2] { x := x + y; x > 1 }; x == 1'), [{ x: 1 }]);
  assert.deepEqual(bound('x := 1; every y in [1, 2] { x := x + y; x == 1 }'), []);
  assert.deepEqual(bound('y := 99; every y in [1, 2] { y > 0 }; y == 99'), [{ y: 99 }]);
  assert.deepEqual(bound('[10, 20][i] == 10; every y in [1] { i := y; [10, 20][i] == 20 }; i == 0'), [{ i: 0 }]);
  assert.deepEqual(bound('x := 9; every y in [1] { [x] := [y]; x == 1 }; x == 9'), [{ x: 9 }]);
  assert.equal(JSON.parse(withModule('p := x if { x := 1; every y in [2] { x := y; x == 2 } }', 'data.test.p = x'))[0].bindings.x, 1);
});

test('nested every bodies shadow independently', () => {
  assert.deepEqual(bound('x := 1; every y in [1, 2] { x := y; every z in [3] { x := z; x == 3 }; x == y }; x == 1'), [{ x: 1 }]);
  assert.deepEqual(bound('x := 1; every y in [1] { x := y + 1; x == 2 }; every z in [1] { x := z + 2; x == 3 }; x == 1'), [{ x: 1 }]);
});

test('array patterns destructure and shadow', () => {
  assert.deepEqual(bound('[x, y] := [1, 2]'), [{ x: 1, y: 2 }]);
  assert.deepEqual(bound('[x, [y, z]] := [1, [2, 3]]'), [{ x: 1, y: 2, z: 3 }]);
  assert.equal(err('[x, x] := [1, 1]'), 'rego_compile_error: var x assigned above');
});

test('some and every declarations are checked as OPA checks them', () => {
  assert.equal(err('some x'), 'rego_compile_error: declared var x unused');
  assert.equal(err('every y in [1, 2] { x := 1 }'), 'rego_compile_error: declared var y unused');
  assert.equal(err('every k, v in {"a": 1} { k == "a" }'), 'rego_compile_error: declared var v unused');
  assert.equal(err('every y in [1, 2] { y := 3 }'), 'rego_compile_error: var y declared above');
  assert.equal(err('every y in [1] { some y; y == 1 }'), 'rego_compile_error: var y declared above');
  assert.deepEqual(bound('some x; x = 1'), [{ x: 1 }]);
  assert.deepEqual(bound('some x; every y in [1] { x := 2; x == y + 1 }; x = 1'), [{ x: 1 }]);
});

test('redeclaration refusals follow the first declaration kind', () => {
  assert.equal(err('x := 1; x := 2'), 'rego_compile_error: var x assigned above');
  assert.equal(err('some x; some x'), 'rego_compile_error: var x declared above');
  assert.equal(err('some x; x := 1'), 'rego_compile_error: var x declared above');
  assert.equal(err('x := 1; some x'), 'rego_compile_error: var x assigned above');
  assert.equal(err('some x in [1]; x := 2'), 'rego_compile_error: var x declared above');
  assert.equal(err('x := 1; some x in [2]'), 'rego_compile_error: var x assigned above');
  assert.equal(err('some x in [1]; some x in [2]'), 'rego_compile_error: var x declared above');
  assert.equal(err('some x; some y; some y'), 'rego_compile_error: var y declared above');
  assert.deepEqual(bound('x := 1; every v in [2] { some x in [3]; x == v + 1 }; x == 1'), [{ x: 1 }]);
});

test('shadowing a rule argument at body scope is arg redeclared', () => {
  assert.equal(errModule('f(x) := y if { x := 1; y := x }', 'data.test.f(5) = z'), 'rego_compile_error: arg x redeclared');
  assert.equal(errModule('f(x) := y if { some x in [1]; y := x }', 'data.test.f(5) = z'), 'rego_compile_error: arg x redeclared');
  assert.equal(JSON.parse(withModule('f(x) := y if { every x in [1] { x == 1 }; y := x }', 'data.test.f(5) = z'))[0].bindings.z, 5);
});
