// Rule value types by node path (complete/set/object) and function return types, inferred
// from rule heads over three passes so bodies can read the types of the rules they name
// (core/typeinfer.js types terms; core/typecheck.js refuses on these).

import { ANY, elemType, typeOfTerm, unionTypes } from './typeinfer.js';
import { callName, eachRule, groundValue, ruleNodePath, segKeyOf } from './walk.js';

function bindPattern(pattern, type, env) {
  if (pattern.kind === 'Var') {
    env.set(pattern.name, type);
    return;
  }
  if (pattern.kind === 'ArrayTerm') {
    const elem = elemType(type);
    for (const item of pattern.items) bindPattern(item, elem, env);
    return;
  }
  if (pattern.kind === 'ObjectTerm') {
    for (const [k, v] of pattern.entries) {
      let vt = elemType(type);
      const gv = groundValue(k);
      if (gv !== undefined) {
        for (const s of type) if (s.t === 'object' && s.keys !== null) vt = s.keys.get(segKeyOf(gv)) ?? vt;
      }
      bindPattern(v, vt, env);
      if (k.kind === 'Var') env.set(k.name, ANY);
    }
  }
}

/** The var types a body produces, in literal order (assigns, bare-var unifies, some-in). */
export function bodyEnv(body, ctx, initial = new Map()) {
  const env = new Map(initial);
  for (const lit of body) {
    if (lit.kind === 'SomeIn') {
      const domain = typeOfTerm(lit.domain, env, ctx);
      if (lit.key) bindPattern(lit.key, ANY, env);
      bindPattern(lit.value, elemType(domain), env);
      continue;
    }
    if (lit.kind !== 'Expr' || lit.term?.kind !== 'Call') continue;
    const name = callName(lit.term);
    if (name === 'assign') bindPattern(lit.term.args[0], typeOfTerm(lit.term.args[1], env, ctx), env);
    else if (name === 'eq') {
      const [a, b] = lit.term.args;
      if (a.kind === 'Var') bindPattern(a, typeOfTerm(b, env, ctx), env);
      if (b.kind === 'Var') bindPattern(b, typeOfTerm(a, env, ctx), env);
      if (a.kind === 'ArrayTerm' || a.kind === 'ObjectTerm') bindPattern(a, typeOfTerm(b, env, ctx), env);
      if (b.kind === 'ArrayTerm' || b.kind === 'ObjectTerm') bindPattern(b, typeOfTerm(a, env, ctx), env);
    }
  }
  return env;
}

/** Rule value types by node path (complete/set/object) and function return types. */
export function inferRuleTypes(program) {
  const ctx = { ruleTypes: new Map(), fnTypes: new Map(), pkg: [] };
  for (let pass = 0; pass < 3; pass++) {
    eachRule(program, (rule, pkg) => {
      ctx.pkg = pkg;
      const path = ruleNodePath(pkg, rule);
      const id = path.map(segKeyOf).join('/');
      const collect = (r) => {
        const env = bodyEnv(r.body, ctx);
        if (r.kind === 'set') return r.key ? typeOfTerm(r.key, env, ctx) : ANY;
        if (r.kind === 'object') return r.value ? typeOfTerm(r.value, env, ctx) : ANY;
        if (r.kind === 'complete' || r.kind === 'function') return r.value ? typeOfTerm(r.value, env, ctx) : [{ t: 'boolean' }];
        return ANY;
      };
      const parts = [];
      for (let r = rule; r; r = r.else) parts.push(collect(r));
      const value = unionTypes(parts);
      if (rule.kind === 'set') {
        const prev = ctx.ruleTypes.get(id);
        ctx.ruleTypes.set(id, prev === undefined ? [{ t: 'set', elem: value }] : [{ t: 'set', elem: unionTypes([prev[0].elem, value]) }]);
      } else if (rule.kind === 'object') {
        const prev = ctx.ruleTypes.get(id);
        ctx.ruleTypes.set(id, prev === undefined ? [{ t: 'object', keys: null, value }] : [{ t: 'object', keys: null, value: unionTypes([prev[0].value, value]) }]);
      } else if (rule.kind === 'complete') {
        const prev = ctx.ruleTypes.get(id);
        ctx.ruleTypes.set(id, prev === undefined ? value : unionTypes([prev, value]));
      } else if (rule.kind === 'function') {
        ctx.fnTypes.set(id, value);
      }
    });
  }
  return ctx;
}
