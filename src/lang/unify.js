// L013-unify: Unification `=` and destructuring `:=`: unbound variables on either side,
// arrays and objects as patterns, refs and calls on either side. The `eq` special runs the
// two-sided unify in core/unify.js; the match entries destructure array and object patterns
// (object keys may themselves be unbound variables, each key used once). A set pattern binds
// nothing: core match evaluates it as a value and compares, as OPA does.

import { evaluate, match } from '../core/eval.js';
import { defineMatch, defineSpecial } from '../core/registry.js';
import { unifyTerms2 } from '../core/unify.js';

/** The envs under which the `=` call `term` holds: both sides unified, either binding. */
function* evalEq(term, env) {
  yield* unifyTerms2(term.args[0], term.args[1], env, evaluate, match);
}

defineSpecial('eq', evalEq);
defineMatch('ArrayTerm', (term, value, env) => match(term, value, env));
defineMatch('ObjectTerm', (term, value, env) => match(term, value, env));

// unifyTerms(a, b, env): the envs under which the terms `a` and `b` are equal.
export function unifyTerms(a, b, env) {
  return unifyTerms2(a, b, env, evaluate, match);
}
