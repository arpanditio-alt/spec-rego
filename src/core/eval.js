// The evaluator's calling convention (DESIGN.md "Evaluation"), the one place it lives:
//   evaluate(term, env)          the [value, env] pairs of `term` under `env`, lazily: each env binds whatever
//                                unbound variables the term bound (a ref `data.users[i]` yields once per key)
//   match(term, value, env)      the envs under which `term` equals `value`: a variable binds, a pattern
//                                destructures, anything else is evaluated and compared
//   evalLiteral(literal, env)    the envs under which a body literal holds (each `with` and `not` applied first)
//   evalBody(body, env)          the envs under which every literal holds, left to right (a conjunction)
//
// A term's or a literal's evaluator is the registry's `node` entry for its kind; an evaluator is normally a
// generator, and a consumer may stop early, so never rely on running to the end. An error OPA reports is a
// thrown RegoError. Collection terms are evaluated here, in the core, as their values are core values.

import { CODES, InternalError, RegoError } from './errors.js';
import { num } from './number.js';
import { matchOf, nodeOf } from './registry.js';
import { ruleRefPairs } from './ruleref.js';
import { unifyTerms2 } from './unify.js';
import { refNeedsWalk, refWalkPairs } from './refwalk.js';
import { COMPARE_OPS, evalCompare, evalFunctionCall, evalSubset, evalWalk } from './fncall.js';
import { evalAgg, evalSetOp, isAggOp, isSetOp } from './setops.js';
import { arrayOf, equal, isArray, isObject, isSet, keyOf, objectOf, setOf } from './value.js';

function evaluatorOf(kind) {
  const run = nodeOf(kind);
  if (run === undefined) throw new InternalError(`no evaluator for ${kind}`);
  return run;
}

function* evalItems(items, env, index, acc) {
  if (index === items.length) {
    yield [acc, env];
    return;
  }
  for (const [val, e] of evaluate(items[index], env)) {
    yield* evalItems(items, e, index + 1, [...acc, val]);
  }
}

function* evalEntries(entries, env, index, acc) {
  if (index === entries.length) {
    yield [acc, env];
    return;
  }
  const [keyTerm, valTerm] = entries[index];
  for (const [k, e1] of evaluate(keyTerm, env)) {
    for (const [v, e2] of evaluate(valTerm, e1)) {
      yield* evalEntries(entries, e2, index + 1, [...acc, [k, v]]);
    }
  }
}

function* evalCollection(term, env) {
  if (term.kind === 'ObjectTerm') {
    for (const [pairs, e] of evalEntries(term.entries, env, 0, [])) yield [objectOf(pairs), e];
  } else {
    const build = term.kind === 'SetTerm' ? setOf : arrayOf;
    for (const [vals, e] of evalItems(term.items, env, 0, [])) yield [build(vals), e];
  }
}

const COLLECTIONS = new Set(['ArrayTerm', 'ObjectTerm', 'SetTerm']);

/** The [value, env] pairs of `term` under `env`. */
export function evaluate(term, env) {
  if (COLLECTIONS.has(term.kind)) return evalCollection(term, env);
  if (term.kind === 'Ref') {
    const pairs = ruleRefPairs(term, env, evaluate, evalBody);
    if (pairs !== null) return pairs;
    if (refNeedsWalk(term, env)) return refWalkPairs(term, env, evaluate);
  }
  if (term.kind === 'Call') {
    const pairs = coreCallPairs(term, env);
    if (pairs !== null) return pairs;
  }
  return evaluatorOf(term.kind)(term, env);
}

/** The pairs of a call the core answers itself, or null to leave it to the registered evaluator. */
function coreCallPairs(term, env) {
  const target = term.target;
  if (target?.kind === 'function') return evalFunctionCall(term, env, evaluate, match, evalBody);
  if (target?.kind !== 'builtin') return null;
  if (target.name === 'eq') {
    return (function* eqPairs() {
      for (const e of unifyTerms2(term.args[0], term.args[1], env, evaluate, match)) yield [true, e];
    })();
  }
  if (COMPARE_OPS[target.name] !== undefined) return evalCompare(term, target.name, env, evaluate, match);
  if (isSetOp(target.name)) return evalSetOp(term, target.name, env, evaluate, match);
  if (isAggOp(target.name)) return evalAgg(term, target.name, env, evaluate, match);
  if (target.name === 'walk') return evalWalk(term, env, evaluate, match);
  if (target.name === 'object.subset') return evalSubset(term, env, evaluate, match);
  return null;
}

function* matchItems(items, values, env, index) {
  if (index === items.length) {
    yield env;
    return;
  }
  for (const e of match(items[index], values[index], env)) {
    yield* matchItems(items, values, e, index + 1);
  }
}

function* matchObject(term, value, env, index, used = new Set()) {
  if (index === term.entries.length) {
    yield env;
    return;
  }
  const [keyTerm, valTerm] = term.entries[index];
  const branches =
    keyTerm.kind === 'Var' && !env.isBound(keyTerm.name)
      ? value.entries().map(([k, v]) => [k, v, env.bind(keyTerm.name, k)])
      : [...evaluate(keyTerm, env)].map(([k, e1]) => [k, value.get(k), e1]);
  for (const [k, v, e1] of branches) {
    if (v === undefined || used.has(keyOf(k))) continue;
    used.add(keyOf(k));
    for (const e2 of match(valTerm, v, e1)) yield* matchObject(term, value, e2, index + 1, used);
    used.delete(keyOf(k));
  }
}

/** The envs under which `term` equals `value`. */
export function* match(term, value, env) {
  if (term.kind === 'ArrayTerm') {
    if (isArray(value) && value.length === term.items.length) {
      yield* matchItems(term.items, value, env, 0);
    }
    return;
  }
  if (term.kind === 'ObjectTerm') {
    if (isObject(value) && value.size === term.entries.length) {
      yield* matchObject(term, value, env, 0);
    }
    return;
  }
  if (term.kind === 'SetTerm') {
    // A set pattern binds nothing in OPA: it is evaluated as a value and compared.
    for (const [v, e] of evaluate(term, env)) if (equal(v, value)) yield e;
    return;
  }
  const m = matchOf(term.kind);
  if (m !== undefined) {
    yield* m(term, value, env);
    return;
  }
  for (const [v, e] of evaluate(term, env)) if (equal(v, value)) yield e;
}

function domainPairs(domain) {
  if (isArray(domain)) return domain.map((v, i) => [num(BigInt(i)), v]);
  if (isObject(domain)) return domain.entries();
  if (isSet(domain)) return domain.values().map((v) => [v, v]);
  return null;
}

function* evalSomeIn(literal, env) {
  for (const [domain, e] of evaluate(literal.domain, env)) {
    const pairs = domainPairs(domain);
    if (pairs === null) continue;
    for (const [k, v] of pairs) {
      const keyEnvs = literal.key ? match(literal.key, k, e) : [e];
      for (const e1 of keyEnvs) yield* match(literal.value, v, e1);
    }
  }
}

function* evalEvery(literal, env) {
  for (const [domain, e] of evaluate(literal.domain, env)) {
    const pairs = domainPairs(domain);
    if (pairs === null) continue;
    let holds = true;
    for (const [k, v] of pairs) {
      let pairHolds = false;
      const keyEnvs = literal.key ? match(literal.key, k, e) : [e];
      for (const e1 of keyEnvs) {
        for (const e2 of match(literal.value, v, e1)) {
          const it = evalBody(literal.body, e2)[Symbol.iterator]();
          if (!it.next().done) pairHolds = true;
          it.return?.();
          if (pairHolds) break;
        }
        if (pairHolds) break;
      }
      if (!pairHolds) {
        holds = false;
        break;
      }
    }
    if (holds) yield e;
  }
}

function* evalNot(literal, env) {
  const inner = { ...literal, negated: false };
  const it = evalLiteral(inner, env)[Symbol.iterator]();
  const any = !it.next().done;
  it.return?.();
  if (!any) yield env;
}

function setAtPath(doc, path, value) {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  const pairs = isObject(doc) ? doc.entries().filter(([k]) => !equal(k, head)) : [];
  const child = isObject(doc) ? doc.get(head) : undefined;
  pairs.push([head, setAtPath(child, rest, value)]);
  return objectOf(pairs);
}

function* evalWith(literal, env) {
  const mods = literal.with;
  function* apply(index, ctx, e) {
    if (index === mods.length) {
      const inner = { ...literal, with: [] };
      for (const e2 of evalLiteral(inner, e.withContext(ctx))) yield e2.withContext(env.ctx);
      return;
    }
    const { target, value } = mods[index];
    for (const [v, e2] of evaluate(value, e)) {
      const path = target.path.map((s) => (s.kind === 'Scalar' ? s.value : undefined));
      if (path.includes(undefined)) continue;
      let next;
      if (target.head.name === 'input') next = ctx.derive({ input: setAtPath(ctx.input, path, v) });
      else if (target.head.name === 'data') {
        const dataPaths = [...(ctx.overrides?.dataPaths ?? []), path];
        next = ctx.derive({ data: setAtPath(ctx.data, path, v), overrides: { dataPaths } });
      } else continue;
      yield* apply(index + 1, next, e2);
    }
  }
  yield* apply(0, env.ctx, env);
}

/** The envs of an `=` or `:=` Expr literal under the two-sided unify (core/unify.js). */
function* evalEqAssign(literal, env) {
  const { args } = literal.term;
  const { name } = literal.term.target;
  if (name === 'eq') {
    yield* unifyTerms2(args[0], args[1], env, evaluate, match);
    return;
  }
  for (const [val, e] of evaluate(args[1], env)) yield* match(args[0], val, e);
}

/** The envs under which the body literal `literal` holds. */
export function evalLiteral(literal, env) {
  if (literal.with.length > 0) return evalWith(literal, env);
  if (literal.negated) return evalNot(literal, env);
  if (literal.kind === 'Some') return [env];
  if (literal.kind === 'SomeIn') return evalSomeIn(literal, env);
  if (literal.kind === 'Every') return evalEvery(literal, env);
  const eqAssign =
    literal.kind === 'Expr' && literal.term?.kind === 'Call' && literal.term.target?.kind === 'builtin' &&
    (literal.term.target.name === 'eq' || literal.term.target.name === 'assign');
  if (eqAssign) return evalEqAssign(literal, env);
  if (literal.kind === 'And') return evalBody([...literal.left, ...literal.right], env);
  if (literal.kind === 'Or') return evalBody(literal.left, env);
  return evaluatorOf(literal.kind)(literal, env);
}

/** Whether `err` is a builtin evaluation error (a type error or a builtin's own failure). */
function isBuiltinEvalError(err) {
  return err instanceof RegoError && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);
}

/** The pairs of `pairs`, a builtin evaluation error set aside as undefined when not strict. */
export function* builtinGuarded(pairs, ctx) {
  try {
    yield* pairs;
  } catch (err) {
    if (ctx.strict || !isBuiltinEvalError(err)) throw err;
    ctx.builtinErrors.push(err);
  }
}

/** The envs under which every literal of `body` from the `from`-th on holds. */
export function* evalBody(body, env, from = 0) {
  if (from === body.length) {
    yield env;
    return;
  }
  try {
    for (const e of evalLiteral(body[from], env)) yield* evalBody(body, e, from + 1);
  } catch (err) {
    if (env.ctx.strict || !isBuiltinEvalError(err)) throw err;
    env.ctx.builtinErrors.push(err);
  }
}

/** The first [value, env] pair of `term` under `env`, or undefined when the term is undefined. */
export function first(term, env) {
  const it = evaluate(term, env)[Symbol.iterator]();
  const step = it.next();
  if (step.done) return undefined;
  it.return?.();
  return step.value;
}
