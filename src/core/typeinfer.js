// Narrow type inference over rule values (a partial set's element type, a complete rule's
// object keys), for the type refusals in core/typecheck.js. Types are unions of shapes; `any`
// absorbs, and a check fires only on a type known without `any`.

import { isBoolean, isNumber } from './value.js';
import { callName, groundValue, segKeyOf } from './walk.js';

export const ANY = [{ t: 'any' }];

function scalarShape(v) {
  if (v === null) return 'null';
  if (isBoolean(v)) return 'boolean';
  if (isNumber(v)) return 'number';
  return 'string';
}

function mergeArrayShape(a, b) {
  const tuple = a.tuple && b.tuple && a.tuple.length === b.tuple.length
    ? a.tuple.map((t, i) => unionTypes([t, b.tuple[i]])) : null;
  return { t: 'array', elem: unionTypes([a.elem, b.elem]), tuple };
}

function mergeObjectShape(a, b) {
  let keys = null;
  if (a.keys !== null && b.keys !== null) {
    keys = new Map(a.keys);
    for (const [k, v] of b.keys) keys.set(k, keys.has(k) ? unionTypes([keys.get(k), v]) : v);
  }
  return { t: 'object', keys, value: unionTypes([a.value, b.value]) };
}

export function unionTypes(list) {
  const shapes = [];
  for (const type of list) for (const s of type) shapes.push(s);
  if (shapes.some((s) => s.t === 'any')) return ANY;
  const out = [];
  const scalars = new Set();
  let arr = null;
  let set = null;
  let obj = null;
  for (const s of shapes) {
    if (s.t === 'array') arr = arr === null ? s : mergeArrayShape(arr, s);
    else if (s.t === 'set') set = set === null ? s : { t: 'set', elem: unionTypes([set.elem, s.elem]) };
    else if (s.t === 'object') obj = obj === null ? s : mergeObjectShape(obj, s);
    else scalars.add(s.t);
  }
  for (const t of scalars) out.push({ t });
  if (arr) out.push(arr);
  if (set) out.push(set);
  if (obj) out.push(obj);
  return out.length > 0 ? out : ANY;
}

export function elemType(type) {
  const parts = [];
  for (const s of type) {
    if (s.t === 'any') return ANY;
    if (s.t === 'array' || s.t === 'set') parts.push(s.elem);
    else if (s.t === 'object') parts.push(s.value);
    else if (s.t === 'string') parts.push([{ t: 'string' }]);
  }
  return parts.length > 0 ? unionTypes(parts) : ANY;
}

function shapePairOverlaps(x, y) {
  if (x.t === 'any' || y.t === 'any') return true;
  if (x.t !== y.t) return false;
  if (x.t === 'array') {
    if (x.tuple && y.tuple) {
      return x.tuple.length === y.tuple.length && x.tuple.every((t, i) => shapesOverlap(t, y.tuple[i]));
    }
    if (x.tuple) return x.tuple.every((t) => shapesOverlap(t, y.elem));
    if (y.tuple) return y.tuple.every((t) => shapesOverlap(x.elem, t));
    return shapesOverlap(x.elem, y.elem);
  }
  if (x.t === 'set') return shapesOverlap(x.elem, y.elem);
  return true;
}

function shapesOverlap(a, b) {
  return a.some((x) => b.some((y) => shapePairOverlaps(x, y)));
}

/** The index a number literal's text names, or null when it is not integer syntax. */
function integerIndex(text) {
  if (!/^-?\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : (text.startsWith('-') ? -1 : Number.MAX_SAFE_INTEGER);
}

/** The type after an array segment, or null when the segment cannot be defined on `s`. */
function stepArray(s, seg, segIsVar, segType) {
  const idx = seg.kind === 'Scalar' && isNumber(seg.value) ? integerIndex(seg.value.text) : null;
  if (seg.kind === 'Scalar' && isNumber(seg.value) && idx === null) return null;
  if (idx !== null) {
    if (s.tuple) return idx >= 0 && idx < s.tuple.length ? s.tuple[idx] : null;
    return idx >= 0 ? s.elem : null;
  }
  return segIsVar || shapesOverlap(segType, [{ t: 'number' }]) ? s.elem : null;
}

/** The type after an object segment, or null when the segment cannot be defined on `s`. */
function stepObject(s, seg) {
  const gv = groundValue(seg);
  if (s.keys !== null && gv !== undefined) return s.keys.get(segKeyOf(gv)) ?? null;
  return s.value;
}

/** The type after one ref segment, or null when the segment cannot be defined on `type`. */
export function stepType(type, seg, env, ctx) {
  const results = [];
  const segIsVar = seg.kind === 'Var' && !env.has(seg.name);
  const segType = segIsVar ? ANY : typeOfTerm(seg, env, ctx);
  for (const s of type) {
    let next = null;
    if (s.t === 'any') next = ANY;
    else if (s.t === 'set') next = segIsVar || shapesOverlap(segType, s.elem) ? s.elem : null;
    else if (s.t === 'array') next = stepArray(s, seg, segIsVar, segType);
    else if (s.t === 'object') next = stepObject(s, seg);
    if (next !== null) results.push(next);
  }
  return results.length > 0 ? unionTypes(results) : null;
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
    case 'ArrayTerm': {
      const tuple = term.items.map((i) => typeOfTerm(i, env, ctx));
      return [{ t: 'array', elem: tuple.length > 0 ? unionTypes(tuple) : ANY, tuple }];
    }
    case 'SetTerm':
      return [{ t: 'set', elem: term.items.length > 0 ? unionTypes(term.items.map((i) => typeOfTerm(i, env, ctx))) : ANY }];
    case 'ObjectTerm': {
      let keys = new Map();
      for (const [k, v] of term.entries) {
        const gv = groundValue(k);
        if (gv === undefined) {
          keys = null;
          break;
        }
        keys.set(segKeyOf(gv), typeOfTerm(v, env, ctx));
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

