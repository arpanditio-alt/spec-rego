// Rule-set values computed in the core for refs the ordinary rule dispatch reads narrowly: a
// complete rule set with ground multi-segment heads or `=` composite values, an object rule set's
// pairs beside its ground-key children, and a user function's values across all its definitions.
// `evaluate` and `evalBody` arrive as parameters, keeping the import one-way (core/eval.js calls in).

import { Env } from './env.js';
import { CODES, regoError } from './errors.js';
import { refPathText, textOfCapped } from './text.js';
import { equal, keyOf, objectOf, setOf } from './value.js';

/** The values one rule produces from starting env `env0`, and whether its body held at all. An
 * else chain answers only when the body never held, unless `handleElse` is false. */
export function ruleValuesFrom(rule, env0, evaluate, evalBody, handleElse = true) {
  const values = [];
  let held = false;
  for (const env of evalBody(rule.body, env0)) {
    held = true;
    if (rule.value === null) values.push(true);
    else for (const [v] of evaluate(rule.value, env)) values.push(v);
  }
  if (!held && handleElse && rule.else) return ruleValuesFrom(rule.else, env0, evaluate, evalBody, handleElse);
  return { values, held };
}

/** The value of a set rule set: the set of every value its rules' key terms take over the envs
 * their bodies yield, in rule order; empty when it has no element (a partial set is always
 * defined). The L009-partial-set leaf's entry replaces this fallback when it lands. */
export function setValue(rs, ctx, evaluate, evalBody) {
  const values = [];
  for (const rule of rs.rules) {
    for (const env of evalBody(rule.body, Env.of(ctx))) {
      for (const [v] of evaluate(rule.key, env)) values.push(v);
    }
  }
  return setOf(values);
}

/** The `value at module-N.rego:L` lines of a conflict error, first value then each differing rule. */
export function conflictLines(first, differing) {
  return [first, ...differing]
    .map(({ value, rule }) => `  ${textOfCapped(value, 80)} at module-${rule.module}.rego:${rule.line}`)
    .join('\n');
}

/** The first value across per-rule value lists, undefined when no rule produced one; rules that
 * disagree are OPA's conflict error, worded by `conflictMessage(first, differing)`. */
export function firstOrConflict(perRule, conflictMessage) {
  let first = null;
  const differing = [];
  for (const { rule, values } of perRule) {
    for (const v of values) {
      if (first === null) first = { value: v, rule };
      else if (!equal(v, first.value)) {
        differing.push({ value: v, rule });
        break;
      }
    }
  }
  if (first === null) return undefined;
  if (differing.length > 0) throw regoError(CODES.evalConflict, conflictMessage(first, differing));
  return first.value;
}

/** A complete rule set's value: every rule's values, conflicts and the default as OPA reports. */
export function completeValue(rs, ctx, evaluate, evalBody) {
  const perRule = rs.rules.map((rule) => ({ rule, values: ruleValuesFrom(rule, Env.of(ctx), evaluate, evalBody).values }));
  const value = firstOrConflict(perRule, (first, differing) => (
    `rule ${refPathText(rs.path)} produced conflicting values:\n${conflictLines(first, differing)}`
  ));
  if (value !== undefined) return value;
  if (rs.default) return ruleValuesFrom(rs.default, Env.of(ctx), evaluate, evalBody).values[0];
  return undefined;
}

/** An object rule set's value at ground `key`: the value its rules produce for it; two different
 * values for one key are OPA's object key conflict. */
export function objectValueAtKey(rs, key, ctx, evaluate, evalBody) {
  let found;
  for (const rule of rs.rules) {
    for (const env of evalBody(rule.body, Env.of(ctx))) {
      for (const [k, e2] of evaluate(rule.key, env)) {
        if (!equal(k, key)) continue;
        const values = rule.value === null ? [true] : [...evaluate(rule.value, e2)].map(([v]) => v);
        for (const v of values) {
          if (found === undefined) found = v;
          else if (!equal(found, v)) throw regoError(CODES.evalConflict, 'object keys must be unique');
        }
      }
    }
  }
  return found;
}

/** An object rule set's pairs: each key its rules produce, at its first value (the key-conflict
 * error is L010's own; a key whose value never materializes is absent). */
export function objectValue(rs, ctx, evaluate, evalBody) {
  const keys = [];
  const seen = new Set();
  for (const rule of rs.rules) {
    for (const env of evalBody(rule.body, Env.of(ctx))) {
      for (const [k] of evaluate(rule.key, env)) {
        if (!seen.has(keyOf(k))) {
          seen.add(keyOf(k));
          keys.push(k);
        }
      }
    }
  }
  const pairs = [];
  for (const k of keys) {
    const v = objectValueAtKey(rs, k, ctx, evaluate, evalBody);
    if (v !== undefined) pairs.push([k, v]);
  }
  return objectOf(pairs);
}
