// Reference walking for refs the evaluation core's own walker leaves undefined: composite
// keys (`s[[1, 2]]`, a variable bound to an array used as a set key) and iteration into
// nested sets (`q[i][j][k]`). core/eval.js routes such refs here; the walk is OPA's: an
// object answers by key, an array by index, a set by membership (the key itself), and an
// unbound variable segment branches over the container's keys.

import { CODES, RegoError } from './errors.js';
import { num, toBigInt } from './number.js';
import { isArray, isNumber, isObject, isSet, keyOf } from './value.js';

/** Whether `with` replaced the document at key path `prefix` in `ctx`. */
export function replacedAt(ctx, prefix) {
  const paths = ctx.overrides?.dataPaths ?? [];
  return paths.some((p) => p.length <= prefix.length && p.every((v, i) => keyOf(v) === keyOf(prefix[i])));
}

const COMPOSITE = new Set(['ArrayTerm', 'ObjectTerm', 'SetTerm']);

/** Whether ref `term` needs this walker: a composite or variable segment past the head. */
export function refNeedsWalk(term, env) {
  if (term.head.kind === 'Var' && term.head.name === 'data') return false;
  return term.path.some((seg) => {
    if (COMPOSITE.has(seg.kind) || seg.kind === 'Ref' || seg.kind === 'Call') return true;
    if (seg.kind !== 'Var') return false;
    if (!env.isBound(seg.name)) return true;
    const v = env.lookup(seg.name);
    return isArray(v) || isObject(v) || isSet(v);
  });
}

/** The pairs of `pairs`, a builtin evaluation error set aside as undefined when not strict. */
export function* safePairs(pairs, ctx) {
  try {
    yield* pairs;
  } catch (err) {
    const builtin = err instanceof RegoError && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);
    if (ctx.strict || !builtin) throw err;
    ctx.builtinErrors.push(err);
  }
}

function step(value, key) {
  if (isObject(value)) return value.get(key);
  if (isArray(value)) {
    if (!isNumber(key)) return undefined;
    const i = toBigInt(key);
    return i !== null && i >= 0n && i < BigInt(value.length) ? value[Number(i)] : undefined;
  }
  if (isSet(value)) return value.has(key) ? key : undefined;
  return undefined;
}

function* branches(value, seg, env) {
  if (isObject(value)) {
    for (const [k, v] of value.entries()) yield [v, env.bind(seg.name, k)];
  } else if (isArray(value)) {
    for (let i = 0; i < value.length; i += 1) yield [value[i], env.bind(seg.name, num(BigInt(i)))];
  } else if (isSet(value)) {
    for (const v of value.values()) yield [v, env.bind(seg.name, v)];
  }
}

function* walkRef(value, path, idx, env, evaluate) {
  if (idx === path.length) {
    yield [value, env];
    return;
  }
  const seg = path[idx];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    for (const [v, e] of branches(value, seg, env)) yield* walkRef(v, path, idx + 1, e, evaluate);
    return;
  }
  for (const [k, e] of safePairs(evaluate(seg, env), env.ctx)) {
    const v = step(value, k);
    if (v !== undefined) yield* walkRef(v, path, idx + 1, e, evaluate);
  }
}

function* headPairs(term, env, evaluate) {
  const head = term.head;
  if (head.kind === 'Var') {
    if (head.name === 'input') {
      if (env.ctx.input !== undefined) yield [env.ctx.input, env];
      return;
    }
    const v = env.lookup(head.name);
    if (v !== undefined) yield [v, env];
    return;
  }
  yield* evaluate(head, env);
}

/** The branches an unbound variable segment takes over rule-tree `node` and base document `base`:
 * one per child (its base child beside it), then one per base key no child covers. */
export function treeVarBranches(node, base, baseStep) {
  const out = [];
  const seen = new Set();
  for (const child of node.children.values()) {
    seen.add(keyOf(child.key));
    out.push({ child, key: child.key, baseChild: base === undefined ? undefined : baseStep(base, child.key) });
  }
  if (isObject(base)) {
    for (const [k, v] of base.entries()) if (!seen.has(keyOf(k))) out.push({ child: null, key: k, baseChild: v });
  }
  return out;
}

/** The pairs of ref `term`: its head's values walked through its segments. */
export function* refWalkPairs(term, env, evaluate) {
  for (const [v, e] of headPairs(term, env, evaluate)) {
    yield* walkRef(v, term.path, 0, e, evaluate);
  }
}
