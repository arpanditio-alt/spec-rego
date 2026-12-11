// Two-sided unification for `=` (DESIGN.md "Evaluation"), called by core/eval.js's eq
// intercept. The evaluation core's own unify (src/eval) leaves a composite pattern against
// a ref or call undefined; this module answers those: a pattern term (array, object or set)
// unifies with the values the other side takes, patterns unify entry by entry, and a set
// pattern matches a set element by element. `evaluate` and `match` are core/eval.js's,
// passed in to keep the import one-way.

import { isSet } from './value.js';
import { foldedEntries } from './walk.js';

const PATTERNS = new Set(['ArrayTerm', 'ObjectTerm', 'SetTerm']);
const isPattern = (t) => PATTERNS.has(t.kind);
const isUnboundVar = (t, env) => t.kind === 'Var' && env.lookup(t.name) === undefined;

/** The envs pairing each of `n` left items with a distinct one of `m` right items: `pair(i, j, env)`
 * yields the envs under which left `i` goes with right `j`. */
function* matchEach(n, m, env, pair) {
  function* go(i, used, e) {
    if (i === n) {
      yield e;
      return;
    }
    for (let j = 0; j < m; j += 1) {
      if (used.has(j)) continue;
      for (const e2 of pair(i, j, e)) {
        used.add(j);
        yield* go(i + 1, used, e2);
        used.delete(j);
      }
    }
  }
  yield* go(0, new Set(), env);
}

/** The envs matching set pattern `term` against set `value`, element by element. */
export function* matchSetPattern(term, value, env, match) {
  if (!isSet(value) || value.size !== term.items.length) return;
  const elems = value.values();
  yield* matchEach(term.items.length, elems.length, env, (i, j, e) => match(term.items[i], elems[j], e));
}

function* unifyItems(as, bs, env, i, evaluate, match) {
  if (i === as.length) {
    yield env;
    return;
  }
  for (const e of unifyTerms2(as[i], bs[i], env, evaluate, match)) {
    yield* unifyItems(as, bs, e, i + 1, evaluate, match);
  }
}


function* unifyEntries(a, b, env, evaluate, match) {
  function* pair(i, j, e) {
    for (const e1 of unifyTerms2(a[i][0], b[j][0], e, evaluate, match)) {
      yield* unifyTerms2(a[i][1], b[j][1], e1, evaluate, match);
    }
  }
  yield* matchEach(a.length, b.length, env, pair);
}

/** The envs of two pattern terms of one kind unified part by part, or null when `a` and `b` are
 * not both patterns of a kind. */
function unifyPatterns(a, b, env, evaluate, match) {
  if (a.kind !== b.kind) return null;
  if (a.kind === 'ArrayTerm') {
    return a.items.length === b.items.length ? unifyItems(a.items, b.items, env, 0, evaluate, match) : [];
  }
  if (a.kind === 'ObjectTerm') {
    const ea = foldedEntries(a);
    const eb = foldedEntries(b);
    return ea.length === eb.length ? unifyEntries(ea, eb, env, evaluate, match) : [];
  }
  if (a.kind === 'SetTerm') {
    const pair = (i, j, e) => unifyTerms2(a.items[i], b.items[j], e, evaluate, match);
    return a.items.length === b.items.length ? matchEach(a.items.length, b.items.length, env, pair) : [];
  }
  return null;
}

/** The envs under which terms `a` and `b` are equal: OPA's unification. */
export function* unifyTerms2(a, b, env, evaluate, match) {
  const sides = [
    [a, b],
    [b, a],
  ];
  for (const [side, other] of sides) {
    if (isUnboundVar(side, env)) {
      for (const [val, e] of evaluate(other, env)) yield e.bind(side.name, val);
      return;
    }
  }
  const patterned = unifyPatterns(a, b, env, evaluate, match);
  if (patterned !== null) {
    yield* patterned;
    return;
  }
  for (const [side, other] of sides) {
    if (!isPattern(side)) continue;
    for (const [val, e] of evaluate(other, env)) yield* match(side, val, e);
    return;
  }
  for (const [side, other] of sides) {
    let any = false;
    for (const [val, e] of evaluate(side, env)) {
      for (const e2 of match(other, val, e)) {
        any = true;
        yield e2;
      }
    }
    if (any) return;
  }
}
