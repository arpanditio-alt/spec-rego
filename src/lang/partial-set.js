// L009-partial-set: Multi-value rules: `p contains x if …`, the set of every body's values
// (DESIGN.md "Leaves", "Rules and documents").
//
// The value of a set rule set is the set of every value its rules' key terms take over every env
// their bodies yield, across all of the set's rules in tree order. Equal values are one element
// (setOf keeps the first spelling, as OPA's set insertion does). A set rule set that produces no
// value is the empty set, as in OPA: a partial set is always defined.

import { Env } from '../core/env.js';
import { builtinGuarded, evalBody, evaluate } from '../core/eval.js';
import { defineRule } from '../core/registry.js';
import { setOf } from '../core/value.js';

/** Every value the key terms of `rs` take over the envs its bodies yield, in rule order. */
function* keyValues(rs, ctx) {
  for (const rule of rs.rules) {
    for (const env of evalBody(rule.body, Env.of(ctx))) {
      for (const pair of builtinGuarded(evaluate(rule.key, env), ctx)) yield pair[0];
    }
  }
}

/** The value of the set rule set `rs` under `ctx`: a RegoSet, empty when it has no element. */
function setValue(rs, ctx) {
  return setOf([...keyValues(rs, ctx)]);
}

defineRule('set', { value: setValue });
