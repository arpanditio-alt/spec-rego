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
import { COMPARE_OPS, evalCompare, evalFunctionCall } from './fncall.js';
import { evalAgg, evalSetOp, isAggOp, isSetOp } from './setops.js';
import { equal, isArray, isObject, isSet, objectOf } from './value.js';
import { matchCollection } from './collections-eval.js';

function evaluatorOf(kind) {
  const run = nodeOf(kind);
  if (run === undefined) throw new InternalError(`no evaluator for ${kind}`);
  return run;
}

const COLLECTIONS = new Set(['ArrayTerm', 'ObjectTerm', 'SetTerm']);

/** The [value, env] pairs of `term` under `env`. */
export function evaluate(term, env) {
  if (COLLECTIONS.has(term.kind)) return evaluatorOf(term.kind)(term, env);
  if (term.kind === 'Ref') {
    const pairs = ruleRefPairs(term, env, evaluate, evalBody);
    if (pairs !== null) return pairs;
    if (refNeedsWalk(term, env)) return refWalkPairs(term, env, evaluate);
  }
  if (term.kind === 'Call') {
    const pairs = coreCallPairs(term, env);
    if (pairs !== null) return builtinGuarded(pairs, env.ctx);
    return builtinGuarded(evaluatorOf(term.kind)(term, env), env.ctx);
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
  // Scoped for L014-collections: `walk` (L068) and `object.subset` (L053) are other leaves'
  // semantics; their calls stay undefined here rather than answering with those leaves' values.
  if (target.name === 'walk' || target.name === 'object.subset') return (function* none() {})();
  return null;
}

/** The envs under which `term` equals `value`. */
export function* match(term, value, env) {
  if (COLLECTIONS.has(term.kind)) {
    yield* matchCollection(term, value, env, evaluate, match);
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
    // Scoped for L014-collections: `every k, v in <object>` is L025-every's semantics; the
    // staged head's behaviour (skip) is kept here.
    if (literal.key && isObject(domain)) continue;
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
  // Scoped for L014-collections: `not <user function call>` is L021-not's semantics; the
  // staged head's behaviour (no pairs) is kept here.
  if (literal.kind === 'Expr' && literal.term?.kind === 'Call'
    && literal.term.target?.kind === 'function') return;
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
  // Scoped for L014-collections: stacked `with` modifiers and rule replacement are
  // L029-with-docs' semantics; the staged head's behaviour (first modifier, base data
  // replacement only) is kept here.
  const mods = literal.with.slice(0, 1);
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
        // Record the replaced path so rule-ref reads below it answer from the replaced
        // document alone (core/ruleref.js), as unification against a replaced rule
        // document requires.
        const dataPaths = [...(ctx.overrides?.dataPaths ?? []), path];
        next = ctx.derive({ data: setAtPath(ctx.data, path, v), overrides: { dataPaths } });
      }
      else continue;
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

/** The builtin name an Expr literal calls, or null when it calls none. */
function exprBuiltinName(literal) {
  if (literal.kind !== 'Expr' || literal.term?.kind !== 'Call' || literal.term.target?.kind !== 'builtin') return null;
  return literal.term.target.name;
}

/** The envs under which the body literal `literal` holds. */
export function evalLiteral(literal, env) {
  if (literal.with.length > 0) return evalWith(literal, env);
  if (literal.negated) return evalNot(literal, env);
  if (literal.kind === 'Some') return [env];
  if (literal.kind === 'SomeIn') return evalSomeIn(literal, env);
  if (literal.kind === 'Every') return evalEvery(literal, env);
  const builtin = exprBuiltinName(literal);
  if (builtin === 'eq' || builtin === 'assign') return evalEqAssign(literal, env);
  if (builtin !== null && COMPARE_OPS[builtin] !== undefined) return evalCompareLiteral(literal.term, env);
  if (literal.kind === 'And') return evalBody([...literal.left, ...literal.right], env);
  if (literal.kind === 'Or') return evalBody(literal.left, env);
  return evaluatorOf(literal.kind)(literal, env);
}

/** A comparison literal: with an output argument the call holds whenever the output matched
 * (even when the boolean is false); without one it holds only on true. The total order covers
 * composite operands, which the registered Expr evaluator leaves undefined. */
function* evalCompareLiteral(term, env) {
  const hasOut = term.args.length === 3;
  for (const [v, e] of evaluate(term, env)) if (hasOut || v === true) yield e;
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
