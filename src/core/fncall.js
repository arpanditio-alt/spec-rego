// Calls the core answers directly: the comparison builtins, which OPA decides by its total order
// of values (composites included), and user functions, whose value comes from every definition
// whose arguments match and whose body holds — two different values for the same inputs are OPA's
// conflict error, and a default answers when no definition does. `evaluate`, `match` and
// `evalBody` arrive as parameters, keeping the import one-way (core/eval.js calls in).

import { Env } from './env.js';
import { CODES, regoError } from './errors.js';
import { conflictLines, firstOrConflict, ruleValuesFrom } from './rulevalue.js';
import { refPathText } from './text.js';
import { num } from './number.js';
import { arrayOf, compare, equal, isArray, isNumber, isObject, isSet, keyOf } from './value.js';

export const COMPARE_OPS = {
  lt: (c) => c < 0,
  lte: (c) => c <= 0,
  gt: (c) => c > 0,
  gte: (c) => c >= 0,
  equal: (c) => c === 0,
  neq: (c) => c !== 0,
};

function* evalArgs(terms, env, evaluate, index = 0, acc = []) {
  if (index === terms.length) {
    yield [acc, env];
    return;
  }
  for (const [v, e] of evaluate(terms[index], env)) yield* evalArgs(terms, e, evaluate, index + 1, [...acc, v]);
}

function* emitResult(value, outputTerm, env, match) {
  if (outputTerm === null) {
    yield [value, env];
    return;
  }
  for (const e of match(outputTerm, value, env)) yield [value, e];
}

/** A comparison builtin's pairs: the total order decides, an output argument binds the boolean. */
export function* evalCompare(node, name, env, evaluate, match) {
  const hasOut = node.args.length === 3;
  if (node.args.length !== 2 && !hasOut) return;
  const inputTerms = hasOut ? node.args.slice(0, 2) : node.args;
  const outputTerm = hasOut ? node.args[2] : null;
  for (const [vals, e] of evalArgs(inputTerms, env, evaluate)) {
    yield* emitResult(COMPARE_OPS[name](compare(vals[0], vals[1])), outputTerm, e, match);
  }
}

function treeNodeAtPath(tree, path) {
  let node = tree;
  for (const seg of path) {
    if (node === undefined || node === null) return undefined;
    node = node.children.get(isNumber(seg) ? `n:${seg.text}` : keyOf(seg));
  }
  return node;
}

function* matchArgs(patterns, vals, env, match, index) {
  if (index === patterns.length) {
    yield env;
    return;
  }
  for (const e of match(patterns[index], vals[index], env)) yield* matchArgs(patterns, vals, e, match, index + 1);
}

/** One function definition's values for `vals`: argument matches whose body holds; the else
 * chain answers only when no argument match's body held. */
function functionRuleValues(rule, vals, ctx, evaluate, evalBody, match) {
  const values = [];
  let held = false;
  for (const e1 of matchArgs(rule.args ?? [], vals, Env.of(ctx), match, 0)) {
    const produced = ruleValuesFrom(rule, e1, evaluate, evalBody, false);
    held = held || produced.held;
    values.push(...produced.values);
  }
  if (!held && rule.else) return functionRuleValues(rule.else, vals, ctx, evaluate, evalBody, match);
  return values;
}

function callFunctionValues(ruleSet, vals, ctx, evaluate, evalBody, match) {
  const depth = (ctx.fnDepth ?? 0) + 1;
  if (depth > 100) throw regoError(CODES.recursion, `function ${refPathText(ruleSet.path)} is recursive`);
  ctx.fnDepth = depth;
  try {
    const perRule = ruleSet.rules.map((rule) => ({
      rule,
      values: functionRuleValues(rule, vals, ctx, evaluate, evalBody, match),
    }));
    const value = firstOrConflict(perRule, (first, differing) => (
      `function ${refPathText(ruleSet.path)} produced conflicting values for the same inputs:\n${conflictLines(first, differing)}`
    ));
    if (value !== undefined) return [value];
    if (ruleSet.default) {
      const values = functionRuleValues(ruleSet.default, vals, ctx, evaluate, evalBody, match);
      if (values.length > 0) return [values[0]];
    }
    return [];
  } finally {
    ctx.fnDepth = depth - 1;
  }
}

/** Whether `sub` is a subset of `super` as OPA's object.subset decides, or undefined when the
 * kinds do not pair: objects recurse by key, sets test membership (an array super counts as the
 * set of its elements), arrays test an exact prefix. */
function subsetOf(superVal, sub) {
  if (isObject(sub)) {
    if (!isObject(superVal)) return undefined;
    return sub.entries().every(([k, v]) => superVal.get(k) !== undefined && subsetOf(superVal.get(k), v) === true);
  }
  if (isSet(sub)) {
    if (isSet(superVal)) return sub.values().every((el) => superVal.has(el));
    if (isArray(superVal)) return sub.values().every((el) => superVal.some((x) => equal(x, el)));
    return undefined;
  }
  if (isArray(sub)) {
    if (!isArray(superVal)) return undefined;
    return sub.length <= superVal.length && sub.every((el, i) => equal(superVal[i], el));
  }
  return undefined;
}

/** An `object.subset(super, sub)` call's pairs, the output-argument form binding the boolean. */
export function* evalSubset(node, env, evaluate, match) {
  const hasOut = node.args.length === 3;
  if (node.args.length !== 2 && !hasOut) return;
  const inputTerms = hasOut ? node.args.slice(0, 2) : node.args;
  const outputTerm = hasOut ? node.args[2] : null;
  for (const [vals, e] of evalArgs(inputTerms, env, evaluate)) {
    const result = subsetOf(vals[0], vals[1]);
    if (result !== undefined) yield* emitResult(result, outputTerm, e, match);
  }
}

/** Every [path, value] pair of `value`: the value itself at the empty path, then each child. */
function* walkPairs(value, path) {
  yield [path, value];
  if (isArray(value)) {
    for (let i = 0; i < value.length; i++) yield* walkPairs(value[i], [...path, num(BigInt(i))]);
  } else if (isObject(value)) {
    for (const [k, v] of value.entries()) yield* walkPairs(v, [...path, k]);
  } else if (isSet(value)) {
    for (const el of value.values()) yield* walkPairs(el, [...path, el]);
  }
}

/** A `walk(x, [path, value])` call's pairs: each pair of the walk matched against the pattern. */
export function* evalWalk(node, env, evaluate, match) {
  if (node.args.length !== 2) return;
  for (const [x, e] of evaluate(node.args[0], env)) {
    for (const [path, value] of walkPairs(x, [])) {
      for (const e2 of match(node.args[1], arrayOf([arrayOf(path), value]), e)) yield [true, e2];
    }
  }
}

/** A user function call's pairs, the output-argument form binding the result. */
export function* evalFunctionCall(node, env, evaluate, match, evalBody) {
  const ruleSet = treeNodeAtPath(env.ctx.program.tree, node.target.path)?.rules;
  if (!ruleSet) return;
  const arity = ruleSet.rules[0]?.args?.length ?? ruleSet.default?.args?.length ?? 0;
  const hasOut = node.args.length === arity + 1;
  if (node.args.length !== arity && !hasOut) return;
  const inputTerms = hasOut ? node.args.slice(0, arity) : node.args;
  const outputTerm = hasOut ? node.args[arity] : null;
  for (const [vals, e] of evalArgs(inputTerms, env, evaluate)) {
    for (const res of callFunctionValues(ruleSet, vals, e.ctx, evaluate, evalBody, match)) {
      yield* emitResult(res, outputTerm, e, match);
    }
  }
}
