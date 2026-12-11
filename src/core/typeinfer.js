// Narrow type inference over rule values (a partial set's element type, a complete rule's
// object keys), for the type refusals in core/typecheck.js. Types are unions of shapes; `any`
// absorbs, and a check fires only on a type known without `any`.

import { isBoolean, isNumber } from './value.js';
import { callName, eachRule, groundValue, ruleNodePath, segKeyOf } from './walk.js';

export const ANY = [{ t: 'any' }];

function scalarShape(v) {
  if (v === null) return 'null';
  if (isBoolean(v)) return 'boolean';
  if (isNumber(v)) return 'number';
  return 'string';
}

function unionTypes(list) {
  const shapes = [];
  for (const type of list) for (const s of type) shapes.push(s);
  if (shapes.some((s) => s.t === 'any')) return ANY;
  const out = [];
  const scalars = new Set();
  let arr = null;
  let set = null;
  let obj = null;
  for (const s of shapes) {
    if (s.t === 'array') arr = arr === null ? s : { t: 'array', elem: unionTypes([arr.elem, s.elem]) };
    else if (s.t === 'set') set = set === null ? s : { t: 'set', elem: unionTypes([set.elem, s.elem]) };
    else if (s.t === 'object') {
      if (obj === null) obj = s;
      else {
        let keys = null;
        if (obj.keys !== null && s.keys !== null) {
          keys = new Map(obj.keys);
          for (const [k, v] of s.keys) keys.set(k, keys.has(k) ? unionTypes([keys.get(k), v]) : v);
        }
        obj = { t: 'object', keys, value: unionTypes([obj.value, s.value]) };
      }
    } else scalars.add(s.t);
  }
  for (const t of scalars) out.push({ t });
  if (arr) out.push(arr);
  if (set) out.push(set);
  if (obj) out.push(obj);
  return out.length > 0 ? out : ANY;
}

function elemType(type) {
  const parts = [];
  for (const s of type) {
    if (s.t === 'any') return ANY;
    if (s.t === 'array' || s.t === 'set') parts.push(s.elem);
    else if (s.t === 'object') parts.push(s.value);
    else if (s.t === 'string') parts.push([{ t: 'string' }]);
  }
  return parts.length > 0 ? unionTypes(parts) : ANY;
}

function shapesOverlap(a, b) {
  return a.some((x) => b.some((y) => x.t === 'any' || y.t === 'any' || x.t === y.t));
}

/** The type after one ref segment, or null when the segment cannot be defined on `type`. */
export function stepType(type, seg, env, ctx) {
  const results = [];
  let defined = false;
  const segIsVar = seg.kind === 'Var' && !env.has(seg.name);
  const segType = segIsVar ? ANY : typeOfTerm(seg, env, ctx);
  for (const s of type) {
    if (s.t === 'any') {
      defined = true;
      results.push(ANY);
    } else if (s.t === 'set') {
      if (segIsVar || shapesOverlap(segType, s.elem)) {
        defined = true;
        results.push(s.elem);
      }
    } else if (s.t === 'array') {
      if (segIsVar || shapesOverlap(segType, [{ t: 'number' }])) {
        defined = true;
        results.push(s.elem);
      }
    } else if (s.t === 'object') {
      const gv = groundValue(seg);
      if (s.keys !== null && gv !== undefined) {
        const hit = s.keys.get(segKeyOf(gv));
        if (hit !== undefined) {
          defined = true;
          results.push(hit);
        }
      } else {
        defined = true;
        results.push(s.value);
      }
    }
    // scalar shapes: no segment is defined on them
  }
  return defined ? unionTypes(results) : null;
}

/** The rule value type a `data` ref's ground prefix names, and the segment after it. */
export function rulePrefixOf(term, ctx) {
  const prefix = [];
  for (let i = 0; i < term.path.length && term.path[i].kind === 'Scalar'; i++) {
    prefix.push(term.path[i].value);
    const hit = ctx.ruleTypes.get(prefix.map(segKeyOf).join('/'));
    if (hit !== undefined) return { type: hit, idx: i + 1 };
  }
  return null;
}

function typeOfRef(term, env, ctx) {
  const head = term.head;
  let type;
  let idx = 0;
  if (head.kind === 'Var' && head.name === 'data') {
    const found = rulePrefixOf(term, ctx);
    if (found === null) return ANY;
    type = found.type;
    idx = found.idx;
  } else if (head.kind === 'Var' && head.name === 'input') {
    return ANY;
  } else if (head.kind === 'Var') {
    type = env.get(head.name) ?? ANY;
  } else {
    type = typeOfTerm(head, env, ctx);
  }
  for (; idx < term.path.length; idx++) {
    const next = stepType(type, term.path[idx], env, ctx);
    if (next === null) return ANY;
    type = next;
  }
  return type;
}

const CALL_RETURNS = {
  count: () => [{ t: 'number' }],
  sum: () => [{ t: 'number' }],
  product: () => [{ t: 'number' }],
  abs: () => [{ t: 'number' }],
  min: (args) => elemType(args[0]),
  max: (args) => elemType(args[0]),
  sort: (args) => [{ t: 'array', elem: elemType(args[0]) }],
  plus: () => [{ t: 'number' }],
  mul: () => [{ t: 'number' }],
  div: () => [{ t: 'number' }],
  rem: () => [{ t: 'number' }],
  minus: (args) => (args.every((a) => a.every((s) => s.t === 'set')) ? [{ t: 'set', elem: elemType(args[0]) }] : [{ t: 'number' }]),
  type_name: () => [{ t: 'string' }],
  'json.marshal': () => [{ t: 'string' }],
  concat: (args) => [{ t: 'array', elem: elemType(args[1] ?? ANY) }],
  'array.concat': (args) => [{ t: 'array', elem: unionTypes([elemType(args[0]), elemType(args[1] ?? ANY)]) }],
  'object.keys': () => [{ t: 'set', elem: ANY }],
  keys: () => [{ t: 'set', elem: ANY }],
};

export function typeOfTerm(term, env, ctx) {
  switch (term.kind) {
    case 'Scalar':
      return [{ t: scalarShape(term.value) }];
    case 'Var':
      return env.get(term.name) ?? ANY;
    case 'ArrayTerm':
      return [{ t: 'array', elem: term.items.length > 0 ? unionTypes(term.items.map((i) => typeOfTerm(i, env, ctx))) : ANY }];
    case 'SetTerm':
      return [{ t: 'set', elem: term.items.length > 0 ? unionTypes(term.items.map((i) => typeOfTerm(i, env, ctx))) : ANY }];
    case 'ObjectTerm': {
      let keys = new Map();
      for (const [k, v] of term.entries) {
        if (k.kind !== 'Scalar') {
          keys = null;
          break;
        }
        keys.set(segKeyOf(k.value), typeOfTerm(v, env, ctx));
      }
      return [{
        t: 'object',
        keys,
        value: term.entries.length > 0 ? unionTypes(term.entries.map(([, v]) => typeOfTerm(v, env, ctx))) : ANY,
      }];
    }
    case 'Ref':
      return typeOfRef(term, env, ctx);
    case 'Call': {
      const name = callName(term);
      const argTypes = term.args.map((a) => typeOfTerm(a, env, ctx));
      if (name !== null && CALL_RETURNS[name] !== undefined) return CALL_RETURNS[name](argTypes);
      const fnType = functionReturnType(term, ctx);
      return fnType ?? ANY;
    }
    default:
      return ANY;
  }
}

function functionReturnType(term, ctx) {
  if (term.fn?.kind !== 'Ref') return null;
  let path = null;
  if (term.fn.head.kind === 'Var' && term.fn.head.name === 'data') {
    path = term.fn.path.map((s) => (s.kind === 'Scalar' ? s.value : null));
  } else if (term.fn.head.kind === 'Var' && term.fn.path.length === 0) {
    path = [...ctx.pkg, term.fn.head.name];
  }
  if (path === null || path.includes(null)) return null;
  return ctx.fnTypes.get(path.map(segKeyOf).join('/')) ?? null;
}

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
        ctx.ruleTypes.set(id, [{ t: 'set', elem: value }]);
      } else if (rule.kind === 'object') {
        ctx.ruleTypes.set(id, [{ t: 'object', keys: null, value }]);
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
