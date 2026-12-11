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
const moduleErr = (body, query) => {
  try {
    withModule(body, query);
  } catch (e) {
    return `${e.code}: ${e.message}`;
  }
  return null;
};

test('array, object and set terms evaluate their elements', () => {
  assert.deepEqual(one('x := [1, 2 + 3, [4]]'), [1, 5, [4]]);
  assert.deepEqual(one('x := {"a": 1, "b": [2]}'), { a: 1, b: [2] });
  assert.deepEqual(one('x := {3, 1, 3}'), [1, 3]);
  assert.deepEqual(one('x := set()'), []);
  assert.deepEqual(one('x := {}'), {});
  assert.deepEqual(one('x := {[1, 2], {"a": 1}}'), [[1, 2], { a: 1 }]);
});

test('any value is an object key, composite keys included', () => {
  assert.deepEqual(one('x := {[1, 2]: "v"}[[1, 2]]'), 'v');
  assert.deepEqual(one('x := {{1, 2}: "v"}[{2, 1}]'), 'v');
  assert.deepEqual(one('k := [1]; x := {k: 5}'), { '[1]': 5 });
});

test('a repeated object key keeps the later entry, computed keys overwrite ground ones', () => {
  assert.deepEqual(one('x := {"a": 1, "a": 2}'), { a: 2 });
  assert.deepEqual(one('k := "a"; x := {k: 1, "a": 2}'), { a: 1 });
  assert.deepEqual(one('k := "a"; x := {"a": 2, k: 1}'), { a: 1 });
});

test('collection patterns destructure by unify and assign', () => {
  assert.deepEqual(bound('[a, [b, c]] = [1, [2, 3]]'), [{ a: 1, b: 2, c: 3 }]);
  assert.deepEqual(bound('{"a": a} = {"a": 1}'), [{ a: 1 }]);
  assert.deepEqual(bound('[a, b] := [1, 2]'), [{ a: 1, b: 2 }]);
  assert.equal(err('{"a": a} = {"a": 1, "b": 2}'), 'rego_unsafe_var_error: var a is unsafe');
  assert.equal(err('[a] = [1, 2]'), 'rego_unsafe_var_error: var a is unsafe');
});

test('refs index into collections and iterate composite elements', () => {
  assert.deepEqual(one('x := [10, 20][1]'), 20);
  assert.deepEqual(bound('x := {[1, 2], [3]}[[1, 2]]'), [{ x: [1, 2] }]);
  assert.deepEqual(bound('v := [[1, 2], [3]][i][j]'), [{ i: 0, j: 0, v: 1 }, { i: 0, j: 1, v: 2 }, { i: 1, j: 0, v: 3 }]);
});

test('collections compare in the total order', () => {
  assert.deepEqual(rows('[1, 2] < [1, 3]'), [{ expressions: [{ text: '[1, 2] < [1, 3]', value: true }] }]);
  assert.deepEqual(one('x := [1] < {"a": 1}'), true);
  assert.deepEqual(bound('lt([1, 2], [1, 3], x)'), [{ x: true }]);
});

test('unsafe pattern variables match OPA', () => {
  assert.equal(err('{"a": x} = {"a": 1, "b": 2}'), 'rego_unsafe_var_error: var x is unsafe');
  assert.equal(err('[x] := [1, 2]'), 'rego_unsafe_var_error: var x is unsafe');
  assert.equal(err('{k: v} = {"a": 1}'), 'rego_unsafe_var_error: var k is unsafe');
  assert.equal(moduleErr('p contains x if { {"a": x} = y }', 'data.test.p = x'), 'rego_unsafe_var_error: var x is unsafe');
});

test('undefined refs into ground collections match OPA', () => {
  assert.equal(err('x := [1, 2][5]'), 'rego_type_error: undefined ref: [1, 2][5]');
  assert.equal(err('x := [1, 2][-1]'), 'rego_type_error: undefined ref: [1, 2][-1]');
  assert.equal(err('x := [1, 2][1.0]'), 'rego_type_error: undefined ref: [1, 2][1.0]');
  assert.equal(err('x := {"a": 1}.b'), 'rego_type_error: undefined ref: {"a": 1}.b');
  assert.equal(err('x := set() == {}'), 'rego_type_error: match error');
});

test('a builtin error inside an element is undefined when not strict', () => {
  assert.deepEqual(rows('x := [1 / 0]'), []);
  assert.equal(err('x := [1 / 0]', { strict: true }), 'eval_builtin_error: div: divide by zero');
});

test('partial sets of composite elements answer refs and iteration', () => {
  const body = 's contains [1, 2]\ns contains {"a": 1}\np := data.test.s[[1, 2]]';
  assert.deepEqual(JSON.parse(withModule(body, 'data.test.p = x'))[0].bindings.x, [1, 2]);
  const iter = 's contains [1, 2]\np contains y if { data.test.s[i] = y }';
  assert.deepEqual(JSON.parse(withModule(iter, 'data.test.p = x'))[0].bindings.x, [[1, 2]]);
});
