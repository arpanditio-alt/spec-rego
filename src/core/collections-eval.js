// Collection term evaluation and matching (L014-collections' core half): a collection term's
// elements evaluate left to right, each env threading into the next, and a collection pattern
// destructures a value elementwise (arrays), by key (objects, the same key set on both sides,
// as OPA's unification needs), or not at all (sets are evaluated as values and compared, as in
// OPA). `evaluate` and `match` arrive as parameters, keeping the import one-way (core/eval.js
// and the L014 leaf call in).

import { arrayOf, equal, isArray, isObject, keyOf, objectOf, setOf } from './value.js';
import { foldedEntries, groundValue } from './walk.js';

function* evalItems(items, env, index, acc, evaluate) {
  if (index === items.length) {
    yield [acc, env];
    return;
  }
  for (const [val, e] of evaluate(items[index], env)) {
    yield* evalItems(items, e, index + 1, [...acc, val], evaluate);
  }
}

function* evalEntries(entries, env, index, acc, evaluate) {
  if (index === entries.length) {
    yield [acc, env];
    return;
  }
  const [keyTerm, valTerm] = entries[index];
  const isStatic = groundValue(keyTerm) !== undefined;
  for (const [k, e1] of evaluate(keyTerm, env)) {
    for (const [v, e2] of evaluate(valTerm, e1)) {
      yield* evalEntries(entries, e2, index + 1, [...acc, [k, v, isStatic]], evaluate);
    }
  }
}

/** The [value, env] pairs of a collection term: its elements evaluated left to right, each
 * env threading into the next; an element with no value makes the whole term undefined. The
 * L014-collections leaf registers this as its node evaluator. */
export function* evalCollection(term, env, evaluate) {
  if (term.kind === 'ObjectTerm') {
    // OPA folds ground-key entries into the object first (a later ground entry wins), then
    // inserts computed-key entries in order, overwriting any ground entry with the same key.
    for (const [pairs, e] of evalEntries(term.entries, env, 0, [], evaluate)) {
      const ordered = [...pairs.filter((p) => p[2]), ...pairs.filter((p) => !p[2])].map(([k, v]) => [k, v]);
      yield [objectOf(ordered), e];
    }
  } else {
    const build = term.kind === 'SetTerm' ? setOf : arrayOf;
    for (const [vals, e] of evalItems(term.items, env, 0, [], evaluate)) yield [build(vals), e];
  }
}

function* matchItems(items, values, env, index, match) {
  if (index === items.length) {
    yield env;
    return;
  }
  for (const e of match(items[index], values[index], env)) {
    yield* matchItems(items, values, e, index + 1, match);
  }
}

function* matchObject(entries, value, env, index, evaluate, match, used = new Set()) {
  if (index === entries.length) {
    yield env;
    return;
  }
  const [keyTerm, valTerm] = entries[index];
  const branches =
    keyTerm.kind === 'Var' && !env.isBound(keyTerm.name)
      ? value.entries().map(([k, v]) => [k, v, env.bind(keyTerm.name, k)])
      : [...evaluate(keyTerm, env)].map(([k, e1]) => [k, value.get(k), e1]);
  for (const [k, v, e1] of branches) {
    if (v === undefined || used.has(keyOf(k))) continue;
    used.add(keyOf(k));
    for (const e2 of match(valTerm, v, e1)) yield* matchObject(entries, value, e2, index + 1, evaluate, match, used);
    used.delete(keyOf(k));
  }
}

/** The envs under which collection term `term` equals `value`: an array pattern destructures
 * elementwise, an object pattern by key (a variable key iterates the object's keys, each key
 * used once), a set pattern binds nothing — it is evaluated as a value and compared, as in
 * OPA. */
export function* matchCollection(term, value, env, evaluate, match) {
  if (term.kind === 'ArrayTerm') {
    if (isArray(value) && value.length === term.items.length) {
      yield* matchItems(term.items, value, env, 0, match);
    }
    return;
  }
  if (term.kind === 'ObjectTerm') {
    // OPA object unification needs the same key set on both sides, not a subset.
    const entries = foldedEntries(term);
    if (isObject(value) && value.size === entries.length) yield* matchObject(entries, value, env, 0, evaluate, match);
    return;
  }
  if (term.kind === 'SetTerm') {
    for (const [v, e] of evaluate(term, env)) if (equal(v, value)) yield e;
  }
}
