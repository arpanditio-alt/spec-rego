import assert from 'node:assert/strict';
import { test } from 'node:test';

import { rego } from '../src/index.js';

const rows = (modules, query, opts = {}) => JSON.parse(rego({ modules, query, ...opts }));
const bound = (modules, query, opts) => rows(modules, query, opts).map((r) => r.bindings ?? {});

test('a set rule set is the union of its rules values', () => {
  const m = ['package test\np contains 1\np contains 2 if { input.x }'];
  assert.deepEqual(bound(m, 'data.test.p = x', { input: '{"x":true}' }), [{ x: [1, 2] }]);
  assert.deepEqual(bound(m, 'data.test.p = x'), [{ x: [1] }]);
});

test('a body yielding many envs contributes every value, duplicates once', () => {
  const m = ['package test\np contains x if { x := input[_] }'];
  assert.deepEqual(bound(m, 'data.test.p = x', { input: '[3,1,3]' }), [{ x: [1, 3] }]);
});

test('a set rule set with no element is the empty set, not undefined', () => {
  const m = ['package test\np contains 1 if { false }'];
  assert.deepEqual(bound(m, 'data.test.p = x'), [{ x: [] }]);
  assert.deepEqual(bound(m, 'data.test = x'), [{ x: { p: [] } }]);
});

test('an undefined key term contributes nothing', () => {
  const m = ['package test\np contains input.x\np contains 2'];
  assert.deepEqual(bound(m, 'data.test.p = x'), [{ x: [2] }]);
});

test('equal values keep the first spelling', () => {
  const m = ['package test\np contains 1.0\np contains 1'];
  assert.equal(rego({ modules: m, query: 'data.test.p = x' }).includes('"x":[1.0]'), true);
});

test('a variable segment iterates the elements', () => {
  const m = ['package test\np contains 2\np contains 1'];
  assert.deepEqual(bound(m, 'data.test.p[x]'), [{ x: 1 }, { x: 2 }]);
});

test('a ground segment is membership, answering the asked key', () => {
  const m = ['package test\np contains 1.0'];
  assert.deepEqual(bound(m, 'data.test.p[1] = x'), [{ x: 1 }]);
  assert.deepEqual(rows(m, 'data.test.p[9]'), []);
});

test('the walk continues into composite elements', () => {
  const m = ['package test\np contains [1, 2]'];
  assert.deepEqual(bound(m, 'data.test.p[x][0] = y'), [{ x: [1, 2], y: 1 }]);
});

test('a variable segment over a scalar element binds the scalar', () => {
  const m = ['package test\np contains [7]'];
  assert.deepEqual(bound(m, 'data.test.p[i][j] = y'), [{ i: [7], j: 0, y: 7 }]);
  // OPA refuses a further segment into the number the walk reaches.
  assert.throws(
    () => rego({ modules: m, query: 'data.test.p[i][j][x] = y' }),
    (e) => e.code === 'rego_type_error' && e.message === 'undefined ref: data.test.p[i][j][x]',
  );
});

test('set rule sets read each other and complete rules read them', () => {
  const m = ['package test\nq contains 1\nq contains 2\np contains x if { data.test.q[x] }\nr := count(data.test.p)'];
  assert.deepEqual(bound(m, 'data.test.p = x'), [{ x: [1, 2] }]);
  assert.deepEqual(bound(m, 'data.test.r = x'), [{ x: 2 }]);
});

test('the package extent holds the set beside the base document', () => {
  const m = ['package test\np contains 1'];
  assert.deepEqual(bound(m, 'data.test = x', { data: '{"test":{"q":5}}' }), [{ x: { p: [1], q: 5 } }]);
  assert.deepEqual(bound(m, 'data = x', { data: '{"z":9}' }), [{ x: { test: { p: [1] }, z: 9 } }]);
});

test('a multi-key head places the set at its ground path', () => {
  const m = ['package test\np.q contains 1'];
  assert.deepEqual(bound(m, 'data.test = x'), [{ x: { p: { q: [1] } } }]);
});

test('two modules contribute to one set rule set', () => {
  const m = ['package test\np contains 1', 'package test\np contains 2'];
  assert.deepEqual(bound(m, 'data.test.p = x'), [{ x: [1, 2] }]);
});

test('a recursive set rule set is a recursion error, not a hang', () => {
  const m = ['package test\np contains x if { data.test.p[x] }'];
  assert.throws(
    () => rego({ modules: m, query: 'data.test.p = x' }),
    (e) => e.code === 'rego_recursion_error',
  );
});
