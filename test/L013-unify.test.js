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
const moduleOne = (body, query, opts) => JSON.parse(withModule(body, query, opts))[0]?.bindings?.r;
const moduleErr = (body, query) => {
  try {
    withModule(body, query);
  } catch (e) {
    return `${e.code}: ${e.message}`;
  }
  return null;
};

test('unbound variables bind on either side of =', () => {
  assert.equal(one('x = 1'), 1);
  assert.equal(one('1 = x'), 1);
  assert.deepEqual(bound('x = y; x = 1'), [{ x: 1, y: 1 }]);
});

test('array patterns destructure two-sidedly', () => {
  assert.deepEqual(bound('[1, x, 3] = [y, 2, 3]'), [{ x: 2, y: 1 }]);
  assert.match(err('[x, [y, 2]] = [[1, z], [3, 2]]'), /var x is unsafe/);
  assert.deepEqual(bound('[x, x] = [3, 3]'), [{ x: 3 }]);
  assert.deepEqual(bound('[x, x] = [1, 2]'), []);
  assert.match(err('[x] = [1, 2]'), /var x is unsafe/);
});

test('object patterns destructure, variable keys bind once', () => {
  assert.deepEqual(bound('{"a": x, "b": y} = {"b": 2, "a": 1}'), [{ x: 1, y: 2 }]);
  assert.match(err('{k: v} = {"a": 1}'), /var k is unsafe/);
  assert.deepEqual(bound('x := {"a": 1}; {k: v} = x; k = "a"'), [{ k: 'a', v: 1, x: { a: 1 } }]);
  assert.match(err('{"a": 1} = {"a": 1, "b": 2}'), /match error/);
});

test('patterns unify against refs and calls', () => {
  assert.equal(moduleOne('q := {"a": [1, 2]}\np := x if { {"a": [1, x]} = data.test.q }', 'data.test.p = r'), 2);
  assert.equal(moduleOne('f(a) := [a, a + 1]\np := x if { [1, x] = f(1) }', 'data.test.p = r'), 2);
  assert.equal(moduleOne('p := x if { data.a[i] = x; i = 1 }', 'data.test.p = r', { data: '{"a":[10,20,30]}' }), 20);
  assert.throws(
    () => withModule('p := x if { {"x": x} = data.obj[_] }', 'data.test.p = r', { data: '{"obj":[{"x":1},{"x":2}]}' }),
    /conflicting values/,
  );
});

test('destructuring := binds composite left sides', () => {
  assert.deepEqual(bound('[x, y] := [1, 2]'), [{ x: 1, y: 2 }]);
  assert.deepEqual(bound('{"a": x, "b": y} := {"a": 1, "b": 2}'), [{ x: 1, y: 2 }]);
  assert.deepEqual(bound('{k: v} := {"z": 9}'), [{ k: 'z', v: 9 }]);
});

test('set patterns bind nothing', () => {
  assert.match(err('{1, x} = {1, 2}'), /unsafe/);
  assert.deepEqual(bound('x := 2; {1, x} = {1, 2}'), [{ x: 2 }]);
  assert.deepEqual(bound('x = {[1, 2], [3]}'), [{ x: [[1, 2], [3]] }]);
});

test('rule values unify whole: sets, objects, ref heads', () => {
  assert.deepEqual(moduleOne('s contains x if { x = 1 }\ns contains x if { x = 2 }', 'data.test.s = r'), [1, 2]);
  assert.equal(moduleOne('p[0] := 1', 'data.test.p[0] = r'), 1);
  assert.equal(moduleOne('p[true] := 1', 'data.test.p[true] = r'), 1);
  assert.equal(moduleOne('a.b.c.p := 1', 'data.test.a.b.c.p = r'), 1);
});

test('conflicts and match errors match OPA', () => {
  assert.match(moduleErr('p := 1\np := 2', 'data.test.p = r'), /eval_conflict_error/);
  assert.match(moduleErr('f(x) := 1 if { x = 1 }\nf(x) := 2 if { x = 1 }\np := f(1)', 'data.test.p = r'), /eval_conflict_error/);
  assert.match(err('{"a": 1} = {"a": 1, "b": 2}'), /match error/);
  assert.match(moduleErr('p := x if { x = 1; x = "a" }', 'data.test.p = r'), /match error/);
});

test('numeric unification is exact', () => {
  assert.deepEqual(bound('x = 1.50; x = 1.5'), [{ x: 1.5 }]);
  assert.match(rego({ modules: [], query: '[x] = [9007199254740993]' }), /9007199254740993/);
  assert.deepEqual(bound('0.1 + 0.2 = 0.3'), [{}]);
});

test('with-replaced rule documents unify against the replacement', () => {
  const body = 'q["a"] := 1\n\nq["b"] := 2\n\np[x] := y if {\n\tdata.test.q[x] = y with data.test.q as {"a": 3, "c": 4}\n}';
  assert.deepEqual(moduleOne(body, 'data.test.p = r'), { a: 3, c: 4 });
});
