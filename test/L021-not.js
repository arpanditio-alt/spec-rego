// L021-not: negation `not expr`, undefined as true (DESIGN.md "Leaves"). Expected
// outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => JSON.parse(rego({ modules, query, ...extra })).map((row) => ({ bindings: row.bindings }));

test('not over false and undefined holds, over true and defined fails', () => {
  const mod = ['package t\np if { not false }\nq if { not true }\nr if { not input.missing }\ns if { not input.x }'];
  assert.deepEqual(run(mod, 'data.t = x', { input: '{"x":1}' }), [{ bindings: { x: { p: true, r: true } } }]);
});

test('not over a call and a unification', () => {
  const mod = ['package t\np if { not count([1]) == 2 }\nq if { not 1 = 1 }\nr if { not 1 = 2 }'];
  assert.deepEqual(run(mod, 'data.t = x'), [{ bindings: { x: { p: true, r: true } } }]);
});

test('bindings inside not do not escape, outer bindings are read', () => {
  const mod = ['package t\np := y if { y := "v0"; not data.t.q[y] }\nq contains x if { data.b[x] = v }'];
  assert.deepEqual(run(mod, 'data.t.p = x', { data: '{"b":{"v1":"hello"}}' }), [{ bindings: { x: 'v0' } }]);
});

test('explicit body with the keyword imported, shadowing declaration', () => {
  const mod = ['package t\nimport future.keywords.not\np if { a = 2; not { a := 1; a == 3 }; a == 2 }'];
  assert.deepEqual(run(mod, 'data.t.p = x'), [{ bindings: { x: true } }]);
});

test('not in a query', () => {
  assert.deepEqual(run([], 'not input.missing; x := 1', { input: '{}' }), [{ bindings: { x: 1 } }]);
  assert.deepEqual(run([], 'not input.x; x := 1', { input: '{"x":true}' }), []);
});
