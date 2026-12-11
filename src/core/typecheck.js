// OPA's type refusals that follow from rule value types (core/typeinfer.js): undefined refs into
// closed rule values, and builtin arguments of a known wrong type.

import { CODES, regoError } from './errors.js';
import { bodyEnv, inferRuleTypes } from './ruletypes.js';
import { rulePrefixOf, stepType, typeOfTerm } from './typeinfer.js';
import { callName, eachRule, renderRef } from './walk.js';

const ARG_CHECKS = {
  plus: { arity: 2, ok: (t) => t.some((s) => s.t === 'number') },
  mul: { arity: 2, ok: (t) => t.some((s) => s.t === 'number') },
  div: { arity: 2, ok: (t) => t.some((s) => s.t === 'number') },
  rem: { arity: 2, ok: (t) => t.some((s) => s.t === 'number') },
  abs: { arity: 1, ok: (t) => t.some((s) => s.t === 'number') },
  count: { arity: 1, ok: (t) => t.some((s) => ['string', 'array', 'object', 'set'].includes(s.t)) },
  sum: { arity: 1, ok: (t) => t.some((s) => (s.t === 'array' || s.t === 'set') && s.elem.some((e) => e.t === 'number' || e.t === 'any')) },
  product: { arity: 1, ok: (t) => t.some((s) => (s.t === 'array' || s.t === 'set') && s.elem.some((e) => e.t === 'number' || e.t === 'any')) },
  min: { arity: 1, ok: (t) => t.some((s) => s.t === 'array' || s.t === 'set') },
  max: { arity: 1, ok: (t) => t.some((s) => s.t === 'array' || s.t === 'set') },
  sort: { arity: 1, ok: (t) => t.some((s) => s.t === 'array' || s.t === 'set') },
  and: { arity: 2, ok: (t) => t.some((s) => s.t === 'set') },
  or: { arity: 2, ok: (t) => t.some((s) => s.t === 'set') },
  union: { arity: 1, ok: (t) => t.some((s) => s.t === 'set' && s.elem.some((e) => e.t === 'set' || e.t === 'any')) },
  intersection: { arity: 1, ok: (t) => t.some((s) => s.t === 'set' && s.elem.some((e) => e.t === 'set' || e.t === 'any')) },
};

function checkRef(term, env, ctx) {
  const head = term.head;
  let type;
  let idx = 0;
  if (head.kind === 'Var' && head.name === 'data') {
    const found = rulePrefixOf(term, ctx);
    if (found === null) return;
    type = found.type;
    idx = found.idx;
  } else if (head.kind === 'Var' && head.name !== 'input') {
    type = env.get(head.name) ?? null;
    if (type === null) return;
  } else if (head.kind !== 'Var') {
    type = typeOfTerm(head, env, ctx);
  } else {
    return;
  }
  for (; idx < term.path.length; idx++) {
    const next = stepType(type, term.path[idx], env, ctx);
    if (next === null) throw regoError(CODES.type, `undefined ref: ${renderRef(term)}`);
    type = next;
  }
}

/** The composite kinds a type is known to be, or null when it is not known composite-only. */
function compositeKinds(type) {
  const kinds = new Set(type.filter((s) => s.t !== 'any').map((s) => s.t));
  return kinds.size > 0 && [...kinds].every((k) => ['array', 'object', 'set'].includes(k)) ? kinds : null;
}

function checkCallTerm(term, env, ctx) {
  const name = callName(term);
  if ((name === 'equal' || name === 'eq') && term.args.length >= 2) {
    const ka = compositeKinds(typeOfTerm(term.args[0], env, ctx));
    const kb = compositeKinds(typeOfTerm(term.args[1], env, ctx));
    if (ka !== null && kb !== null && ![...ka].some((k) => kb.has(k))) {
      throw regoError(CODES.type, 'match error');
    }
  }
  const check = name === null ? undefined : ARG_CHECKS[name];
  if (check !== undefined) {
    for (const arg of term.args.slice(0, check.arity)) {
      const t = typeOfTerm(arg, env, ctx);
      if (!t.some((s) => s.t === 'any') && !check.ok(t)) {
        throw regoError(CODES.type, `${name}: invalid argument(s)`);
      }
    }
  }
}

function checkTerm(term, env, ctx) {
  switch (term.kind) {
    case 'Ref':
      checkRef(term, env, ctx);
      if (term.head.kind !== 'Var') checkTerm(term.head, env, ctx);
      for (const seg of term.path) if (seg.kind !== 'Scalar') checkTerm(seg, env, ctx);
      return;
    case 'Call': {
      for (const a of term.args) checkTerm(a, env, ctx);
      checkCallTerm(term, env, ctx);
      return;
    }
    case 'ArrayTerm':
    case 'SetTerm':
      for (const item of term.items) checkTerm(item, env, ctx);
      return;
    case 'ObjectTerm':
      for (const [k, v] of term.entries) {
        checkTerm(k, env, ctx);
        checkTerm(v, env, ctx);
      }
      return;
    default:
      return;
  }
}

function checkBodyTypes(body, ctx, initial = new Map()) {
  const env = bodyEnv(body, ctx, initial);
  for (const lit of body) {
    if (lit.kind === 'Expr') checkTerm(lit.term, env, ctx);
    else if (lit.kind === 'SomeIn') {
      checkTerm(lit.domain, env, ctx);
      if (lit.key) checkTerm(lit.key, env, ctx);
      checkTerm(lit.value, env, ctx);
    } else if (lit.kind === 'Every') {
      checkTerm(lit.domain, env, ctx);
      checkBodyTypes(lit.body, ctx, env);
    } else if (lit.kind === 'And' || lit.kind === 'Or') {
      checkBodyTypes(lit.left, ctx, env);
      checkBodyTypes(lit.right, ctx, env);
    }
    for (const m of lit.with ?? []) checkTerm(m.value, env, ctx);
  }
}

/** OPA's type refusals that follow from rule value types: undefined refs into closed rule
 * values, and builtin arguments of a known wrong type. */
export function checkTypes(program) {
  const ctx = inferRuleTypes(program);
  eachRule(program, (rule, pkg) => {
    ctx.pkg = pkg;
    for (let r = rule; r; r = r.else) {
      const env = bodyEnv(r.body, ctx);
      if (r.key) checkTerm(r.key, env, ctx);
      if (r.value) checkTerm(r.value, env, ctx);
      for (const seg of r.ref.path) if (seg.kind !== 'Scalar') checkTerm(seg, env, ctx);
      checkBodyTypes(r.body, ctx);
    }
  });
  checkBodyTypes(program.query, ctx);
}
