// Refs into set, object and complete rule sets, read by evaluate() in core/eval.js. The rule
// dispatch (src/eval) computes a set rule set narrowly (its first rule only) and refuses complete
// rule sets with ground multi-segment heads, so this module answers a `data` ref reaching such a
// rule set (or an extent holding one) through the registry's entries and the core fallbacks in
// rulevalue.js, honoring documents `with` replaced. A ref it does not answer returns null.

import { Env } from './env.js';
import { CODES, regoError } from './errors.js';
import { baseStep, replacedAt, replacedStep, safePairs, treeVarBranches, valueStep, walkBase, walkValue } from './refwalk.js';
import { ruleOf } from './registry.js';
import { completeValue, objectValue, objectValueAtKey, setValue } from './rulevalue.js';
import { refPathText } from './text.js';
import { isNumber, isObject, keyOf, objectOf } from './value.js';

/** The tree child map key for a segment value: numbers by exact text, others by canonical key. */
function writtenKey(v) {
  return isNumber(v) ? `n:${v.text}` : keyOf(v);
}

/** Whether `rs` is ref-headed: its rules carry path segments before the rule name's own
 * segment (an object rule's key segment is its own). Scoped for L014-collections: ref-headed
 * rule sets (`a.b.c.p := …`) are L018/L019 territory and stay unanswered here. */
function isRefHeaded(rs) {
  const first = rs?.rules?.[0];
  if (!first) return false;
  const own = rs.kind === 'object' ? 1 : 0;
  return (first.ref?.path?.length ?? 0) > own;
}

/** Whether a rule set of `kind` is answered here: set, complete and object through the core
 * fallbacks below (`=` composite values included), a leaf's registry entry taking precedence
 * when implemented. */
function handled(kind) {
  return kind === 'complete' || kind === 'object' || kind === 'set';
}

/** Whether rule set `rs` is answered here: handled by kind and not ref-headed. */
function handledRs(rs) {
  if (rs === undefined || rs === null || !handled(rs.kind)) return false;
  // A complete rule set under a ref head (`a.b.c.p := 1`) is answered here: unification
  // against its value needs the multi-segment head read, which the ordinary dispatch
  // refuses. Ref-headed set/object sets stay with their own leaves.
  return !isRefHeaded(rs) || rs.kind === 'complete';
}

const handledSubtrees = new WeakMap();

/** Whether the subtree under tree `node` holds a handled rule set. */
function subtreeHasHandled(node) {
  if (node === undefined) return false;
  let found = handledSubtrees.get(node);
  if (found === undefined) {
    found = handledRs(node.rules) || [...node.children.values()].some(subtreeHasHandled);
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
    if (rs.kind === 'set') return setValue(rs, ctx, evaluate, evalBody);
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
  if (child.rules?.kind === 'object' && handledRs(child.rules)) {
    return objectDoc(child, baseChild, ctx, evaluate, prefix, evalBody);
  }
  if (handledRs(child.rules)) return ruleValue(child.rules, ctx, evaluate, evalBody);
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

/** The pairs of walking `path` from `idx` into base document `base` below tree prefix `prefix`:
 * steps at or below a `with`-replaced path read the replaced document (sets by membership). */

/** The pairs of walking `path` from `idx` through tree `node` over base document `base`. */
function* walk(node, base, path, idx, env, evaluate, prefix, evalBody) {
  if (replacedAt(env.ctx, prefix)) {
    yield* walkValue(base, path, idx, env, replacedStep, evaluate);
    return;
  }
  if (node !== undefined && handledRs(node.rules)) {
    if (node.rules.kind === 'object') yield* walkObject(node, base, path, idx, env, evaluate, prefix, evalBody);
    else yield* walkValue(ruleValue(node.rules, env.ctx, evaluate, evalBody), path, idx, env, valueStep, evaluate);
    return;
  }
  if (node === undefined) return yield* walkBase(base, path, idx, env, prefix, evaluate);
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

/** Whether this module answers `term`: a data ref whose ground prefix reaches a handled rule set,
 * or whose ground prefix `with` replaced (a replaced set document answers by membership). */
function applicable(term, env) {
  if (term.viaRuleRef === true) return false;
  if (term.head.kind !== 'Var' || term.head.name !== 'data' || env.isBound('data')) return false;
  const ground = [];
  for (const seg of term.path) {
    if (seg.kind !== 'Scalar') break;
    ground.push(seg.value);
  }
  if (replacedAt(env.ctx, ground)) return true;
  let node = env.ctx.program.tree;
  let i = 0;
  while (i < term.path.length && term.path[i].kind === 'Scalar') {
    node = node.children.get(writtenKey(term.path[i].value));
    if (node === undefined) return false;
    if (node.rules !== null) return handledRs(node.rules) || (!isRefHeaded(node.rules) && node.rules.kind !== 'object' && i < term.path.length - 1);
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
