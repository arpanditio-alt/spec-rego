// Refs into set, object and complete rule sets, read by evaluate() in core/eval.js. The rule
// dispatch (src/eval) computes a set rule set narrowly (its first rule only) and refuses complete
// rule sets with ground multi-segment heads, so this module answers a `data` ref reaching such a
// rule set (or an extent holding one) through the registry's entries and the core fallbacks in
// rulevalue.js, honoring documents `with` replaced. A ref it does not answer returns null.

import { Env } from './env.js';
import { CODES, regoError } from './errors.js';
import { isInteger, num, toBigInt } from './number.js';
import { replacedAt, safePairs, treeVarBranches } from './refwalk.js';
import { ruleOf } from './registry.js';
import { completeValue, objectValue, objectValueAtKey } from './rulevalue.js';
import { refPathText } from './text.js';
import { isArray, isNumber, isObject, isSet, isString, keyOf, objectOf } from './value.js';

/** One step into a replaced document: sets answer by membership, the rest as the store reads. */
const replacedStep = (val, key) => (isSet(val) ? valueStep(val, key) : baseStep(val, key));

/** The tree child map key for a segment value: numbers by exact text, others by canonical key. */
function writtenKey(v) {
  return isNumber(v) ? `n:${v.text}` : keyOf(v);
}

/** Whether a rule set of `kind` is answered here: set through its entry, complete and object
 * through the core fallbacks below (multi-segment ground heads and `=` composite values included). */
function handled(kind) {
  if (kind === 'complete' || kind === 'object') return true;
  const entry = kind === 'set' ? ruleOf(kind) : null;
  return entry !== null && typeof entry === 'object' && typeof entry.value === 'function';
}

const handledSubtrees = new WeakMap();

/** Whether the subtree under tree `node` holds a handled rule set. */
function subtreeHasHandled(node) {
  if (node === undefined) return false;
  let found = handledSubtrees.get(node);
  if (found === undefined) {
    found = handled(node.rules?.kind) || [...node.children.values()].some(subtreeHasHandled);
    handledSubtrees.set(node, found);
  }
  return found;
}

/** OPA's recursion error for re-entering the rule set computation on the stack at `at`. */
function recursionError(stack, at, rs) {
  const cycle = [...stack.slice(at).map((s) => s.rs), rs].map((s) => refPathText(s.path)).join(' -> ');
  return regoError(CODES.recursion, `rule ${refPathText(rs.path)} is recursive: ${cycle}`);
}

/** Runs `compute` for rule set `rs` under stack tag `tag`, cached on the context under `cacheKey`. */
function guarded(rs, ctx, tag, cacheKey, compute) {
  if (ctx.ruleCache === undefined) {
    ctx.ruleCache = new Map();
    ctx.ruleStack = [];
  }
  if (ctx.ruleCache.has(cacheKey)) return ctx.ruleCache.get(cacheKey);
  const at = ctx.ruleStack.findIndex((s) => s.rs === rs && s.tag === tag);
  if (at !== -1) throw recursionError(ctx.ruleStack, at, rs);
  ctx.ruleStack.push({ rs, tag });
  try {
    const value = compute();
    ctx.ruleCache.set(cacheKey, value);
    return value;
  } finally {
    ctx.ruleStack.pop();
  }
}

/** The whole value of rule set `rs`: its registry entry when implemented, else the core fallback. */
function ruleValue(rs, ctx, evaluate, evalBody) {
  return guarded(rs, ctx, 'value', rs, () => {
    const entry = ruleOf(rs.kind);
    if (entry !== null && typeof entry === 'object' && typeof entry.value === 'function') return entry.value(rs, ctx);
    if (rs.kind === 'complete') return completeValue(rs, ctx, evaluate, evalBody);
    return objectValue(rs, ctx, evaluate, evalBody);
  });
}

/** The value of object rule set `rs` at ground `key`, cached. */
function objectLookup(rs, key, ctx, evaluate, evalBody) {
  const tag = `lookup:${keyOf(key)}`;
  return guarded(rs, ctx, tag, `${refPathText(rs.path)}|${tag}`, () => {
    const entry = ruleOf('object');
    const hasLookup = entry !== null && typeof entry === 'object' && typeof entry.lookup === 'function';
    return hasLookup ? entry.lookup(rs, key, ctx) : objectValueAtKey(rs, key, ctx, evaluate, evalBody);
  });
}

/** Whether a number key is an array index at all: integer value, no exponent in its text. */
function indexable(key) {
  return isNumber(key) && isInteger(key) && !/[eE]/.test(key.text);
}

/** One step into a program value (ast.Value Get): a set answers the key it was asked by. */
function valueStep(val, key) {
  if (isSet(val)) return val.has(key) ? key : undefined;
  if (isObject(val)) return val.get(key);
  if (!isArray(val) || !indexable(key)) return undefined;
  const i = toBigInt(key);
  return i !== null && i >= 0n && i < BigInt(val.length) ? val[Number(i)] : undefined;
}

/** The array index a base-document key names, or null: a number, or its numeric text form. */
function baseArrayIndex(key) {
  if (isNumber(key)) return indexable(key) ? toBigInt(key) : null;
  if (!isString(key)) return null;
  let text = key;
  let negative = false;
  if (text.startsWith('+') || text.startsWith('-')) {
    negative = text[0] === '-';
    text = text.slice(1);
  }
  const dot = text.indexOf('.');
  const whole = dot === -1 ? text : text.slice(0, dot);
  const frac = dot === -1 ? '' : text.slice(dot + 1);
  if (!/^0*$/.test(frac)) return null;
  if (whole === '') return frac.length > 0 ? 0n : null;
  if (!/^[0-9]+$/.test(whole)) return null;
  return negative ? -BigInt(whole) : BigInt(whole);
}

/** One step into the base document (the store's path read): a number finds its text's key. */
function baseStep(val, key) {
  if (isObject(val)) {
    if (isString(key)) return val.get(key);
    return isNumber(key) ? val.get(key.text) : undefined;
  }
  if (!isArray(val)) return undefined;
  const i = baseArrayIndex(key);
  return i === null || i < 0n || i >= BigInt(val.length) ? undefined : val[Number(i)];
}

/** The [next value, env] branches an unbound variable segment takes over `val`. */
function varBranches(val, seg, env) {
  if (isArray(val)) return val.map((v, i) => [v, env.bind(seg.name, num(i))]);
  if (isObject(val)) return val.entries().map(([k, v]) => [v, env.bind(seg.name, k)]);
  if (isSet(val)) return val.values().map((v) => [v, env.bind(seg.name, v)]);
  return [[val, env.bind(seg.name, val)]];
}

/** The [next value, env] branches a ground segment takes into `val` under `step`. */
function* groundBranches(val, seg, env, step, evaluate) {
  for (const [k, e] of safePairs(evaluate(seg, env), env.ctx)) {
    const next = step(val, k);
    if (next !== undefined) yield [next, e];
  }
}

/** The pairs of walking `path` from `idx` into `val` with `step`. */
function* walkValue(val, path, idx, env, step, evaluate) {
  if (val === undefined) return;
  if (idx === path.length) {
    yield [val, env];
    return;
  }
  const seg = path[idx];
  const branches =
    seg.kind === 'Var' && !env.isBound(seg.name)
      ? varBranches(val, seg, env)
      : groundBranches(val, seg, env, step, evaluate);
  for (const [next, e] of branches) yield* walkValue(next, path, idx + 1, e, step, evaluate);
}

/** The first value `pairs` yields, or undefined. */
function firstValue(pairs) {
  for (const [v] of pairs) return v;
  return undefined;
}

/** The `data` ref of the ground key path `prefix`, for reading a child through the ordinary evaluator. */
function synthRef(prefix) {
  const path = prefix.map((value) => ({ kind: 'Scalar', value }));
  return { kind: 'Ref', head: { kind: 'Var', name: 'data' }, path, viaRuleRef: true };
}

/** Base document `base` with extent `ext` merged over it, as the lookup helpers merge. */
function mergeValues(base, ext) {
  if (!isObject(ext)) return ext;
  if (ext.size === 0) return base;
  if (!isObject(base)) return ext;
  const pending = new Map(ext.entries().map(([k, v]) => [keyOf(k), [k, v]]));
  const pairs = [];
  for (const [k, v] of base.entries()) {
    const hit = pending.get(keyOf(k));
    pairs.push(hit === undefined ? [k, v] : [hit[0], mergeValues(v, hit[1])]);
    pending.delete(keyOf(k));
  }
  for (const pair of pending.values()) pairs.push(pair);
  return objectOf(pairs);
}

/** The [key, document] pairs of `node`'s children that have a document. */
function childPairs(node, base, ctx, evaluate, prefix, evalBody) {
  const pairs = [];
  for (const child of node.children.values()) {
    const baseChild = base === undefined ? undefined : baseStep(base, child.key);
    const v = childDoc(child, baseChild, ctx, evaluate, [...prefix, child.key], evalBody);
    if (v !== undefined) pairs.push([child.key, v]);
  }
  return pairs;
}

/** The whole document of object rule set node `node`: its pairs over the base document. */
function objectDoc(node, base, ctx, evaluate, prefix, evalBody) {
  let value = ruleValue(node.rules, ctx, evaluate, evalBody);
  if (node.children.size > 0) value = mergeValues(value, objectOf(childPairs(node, base, ctx, evaluate, prefix, evalBody)));
  return base === undefined ? value : mergeValues(base, value);
}

/** The document tree node `child` contributes to its parent's extent. */
function childDoc(child, baseChild, ctx, evaluate, prefix, evalBody) {
  if (child.rules?.kind === 'function' || replacedAt(ctx, prefix)) return child.rules?.kind === 'function' ? undefined : baseChild;
  if (child.rules?.kind === 'object' && handled('object')) {
    return objectDoc(child, baseChild, ctx, evaluate, prefix, evalBody);
  }
  if (handled(child.rules?.kind)) return ruleValue(child.rules, ctx, evaluate, evalBody);
  if (child.rules === null) return extentDoc(child, baseChild, ctx, evaluate, prefix, evalBody);
  return firstValue(evaluate(synthRef(prefix), Env.of(ctx)));
}

/** The extent of a rule-tree node with no rules of its own, base document merged under it. */
function extentDoc(node, base, ctx, evaluate, prefix, evalBody) {
  const ext = objectOf(childPairs(node, base, ctx, evaluate, prefix, evalBody));
  return base === undefined ? ext : mergeValues(base, ext);
}

/** The pairs of walking `path` from `idx` through object rule set node `node` over base `base`. */
function* walkObject(node, base, path, idx, env, evaluate, prefix, evalBody) {
  const seg = idx < path.length ? path[idx] : null;
  if (seg !== null && !(seg.kind === 'Var' && !env.isBound(seg.name))) {
    for (const [k, e] of safePairs(evaluate(seg, env), env.ctx)) {
      const hit = objectLookup(node.rules, k, e.ctx, evaluate, evalBody);
      if (hit !== undefined) yield* walkValue(hit, path, idx + 1, e, valueStep, evaluate);
      else {
        const baseChild = base === undefined ? undefined : baseStep(base, k);
        yield* walk(node.children.get(writtenKey(k)), baseChild, path, idx + 1, e, evaluate, [...prefix, k], evalBody);
      }
    }
    return;
  }
  yield* walkValue(objectDoc(node, base, env.ctx, evaluate, prefix, evalBody), path, idx, env, valueStep, evaluate);
}

/** The pairs of walking `path` from `idx` through tree `node` over base document `base`. */
function* walk(node, base, path, idx, env, evaluate, prefix, evalBody) {
  if (replacedAt(env.ctx, prefix)) {
    yield* walkValue(base, path, idx, env, replacedStep, evaluate);
    return;
  }
  if (node !== undefined && handled(node.rules?.kind)) {
    if (node.rules.kind === 'object') yield* walkObject(node, base, path, idx, env, evaluate, prefix, evalBody);
    else yield* walkValue(ruleValue(node.rules, env.ctx, evaluate, evalBody), path, idx, env, valueStep, evaluate);
    return;
  }
  if (node === undefined) return yield* walkValue(base, path, idx, env, baseStep, evaluate);
  if (node.rules?.kind === 'function') return;
  if (node.rules !== null) {
    const v = firstValue(evaluate(synthRef(prefix), env));
    if (v !== undefined) yield* walkValue(v, path, idx, env, valueStep, evaluate);
    return;
  }
  if (idx === path.length) return yield [extentDoc(node, base, env.ctx, evaluate, prefix, evalBody), env];
  const seg = path[idx];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    for (const b of treeVarBranches(node, base, baseStep)) {
      const e = env.bind(seg.name, b.key);
      if (b.child !== null) yield* walk(b.child, b.baseChild, path, idx + 1, e, evaluate, [...prefix, b.key], evalBody);
      else yield* walkValue(b.baseChild, path, idx + 1, e, baseStep, evaluate);
    }
    return;
  }
  for (const [k, e] of safePairs(evaluate(seg, env), env.ctx)) {
    const child = node.children.get(writtenKey(k));
    const baseChild = base === undefined ? undefined : baseStep(base, k);
    yield* walk(child, baseChild, path, idx + 1, e, evaluate, [...prefix, k], evalBody);
  }
}

/** Whether this module answers `term`: a data ref whose ground prefix reaches a handled rule set. */
function applicable(term, env) {
  if (term.viaRuleRef === true) return false;
  if (term.head.kind !== 'Var' || term.head.name !== 'data' || env.isBound('data')) return false;
  let node = env.ctx.program.tree;
  let i = 0;
  while (i < term.path.length && term.path[i].kind === 'Scalar') {
    node = node.children.get(writtenKey(term.path[i].value));
    if (node === undefined) return false;
    if (node.rules !== null) return handled(node.rules.kind) || (node.rules.kind !== 'object' && i < term.path.length - 1);
    i += 1;
  }
  return subtreeHasHandled(node);
}

/** The [value, env] pairs of a `data` ref this module answers, or null to leave it to the
 * ordinary Ref evaluator. `evaluate` is core/eval.js's, passed in to keep the import one-way. */
export function ruleRefPairs(term, env, evaluate, evalBody) {
  if (!applicable(term, env)) return null;
  return walk(env.ctx.program.tree, env.ctx.data, term.path, 0, env, evaluate, [], evalBody);
}
