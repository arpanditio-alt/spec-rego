// The set operations and aggregates the core answers directly: `minus` on sets is OPA's set
// difference, `&`/`|` are intersection/union, `union`/`intersection` fold a set of sets, and
// `sum`/`product`/`min`/`max`/`sort`/`abs` compute exactly over core values. `evaluate` and
// `match` arrive as parameters, keeping the import one-way (core/eval.js calls in).

import { CODES, regoError } from './errors.js';
import { decimalOf, num } from './number.js';
import { arrayOf, compare, isArray, isNumber, isObject, isSet, setOf } from './value.js';

function scaledInt(n) {
  const d = decimalOf(n);
  return { coef: BigInt(d.sign) * BigInt(d.digits === '' ? '0' : d.digits), exp: d.exp - BigInt(d.digits.length) };
}

function numberFromScaled(coef, exp) {
  if (coef === 0n) return num('0');
  const neg = coef < 0n;
  let digits = (neg ? -coef : coef).toString();
  let e = exp;
  while (digits.endsWith('0') && e < 0n) {
    digits = digits.slice(0, -1);
    e += 1n;
  }
  let text;
  if (e >= 0n) text = digits + '0'.repeat(Number(e));
  else {
    const point = digits.length + Number(e);
    text = point > 0 ? `${digits.slice(0, point)}.${digits.slice(point)}` : `0.${'0'.repeat(-point)}${digits}`;
  }
  return num(neg ? `-${text}` : text);
}

function minusValues(a, b) {
  if (isSet(a) && isSet(b)) return setOf(a.values().filter((v) => !b.has(v)));
  if (isNumber(a) && isNumber(b)) {
    const x = scaledInt(a);
    const y = scaledInt(b);
    const e = x.exp < y.exp ? x.exp : y.exp;
    return numberFromScaled(x.coef * 10n ** (x.exp - e) - y.coef * 10n ** (y.exp - e), e);
  }
  return undefined;
}

const SET_OPS = {
  minus: minusValues,
  and: (a, b) => (isSet(a) && isSet(b) ? setOf(a.values().filter((v) => b.has(v))) : undefined),
  or: (a, b) => (isSet(a) && isSet(b) ? setOf([...a.values(), ...b.values()]) : undefined),
};

function setOfSetsOp(name, v) {
  if (!isSet(v) || !v.values().every(isSet)) return undefined;
  const sets = v.values();
  if (name === 'union') return setOf(sets.flatMap((s) => s.values()));
  if (sets.length === 0) return setOf([]);
  return setOf(sets[0].values().filter((el) => sets.every((s) => s.has(el))));
}

function typeNameOf(v) {
  if (v === null) return 'null';
  if (isNumber(v)) return 'number';
  if (isSet(v)) return 'set';
  if (isArray(v)) return 'array';
  if (isObject(v)) return 'object';
  return typeof v === 'string' ? 'string' : 'boolean';
}

function setOpError(name, env, a, b) {
  if (!env.ctx.strict) return;
  if (name === 'minus') {
    if (isSet(a)) throw regoError(CODES.evalType, `minus: operand 2 must be set but got ${typeNameOf(b)}`);
    if (isNumber(a)) throw regoError(CODES.evalType, `minus: operand 2 must be number but got ${typeNameOf(b)}`);
    throw regoError(CODES.evalType, `minus: operand 1 must be number but got ${typeNameOf(a)}`);
  }
  throw regoError(CODES.evalType, `${name}: invalid argument(s)`);
}

/** A set operation's pairs: `minus` on sets is OPA's set difference, `&`/`|` intersection/union,
 * `union`/`intersection` fold a set of sets; operands of other kinds are undefined. */
export function* evalSetOp(term, name, env, evaluate, match) {
  if (name === 'union' || name === 'intersection') {
    const hasOut = term.args.length === 2;
    if (term.args.length !== 1 && !hasOut) return;
    const outputTerm = hasOut ? term.args[1] : null;
    for (const [v, e] of evaluate(term.args[0], env)) {
      const value = setOfSetsOp(name, v);
      if (value === undefined) {
        setOpError(name, env, v);
        continue;
      }
      if (outputTerm === null) yield [value, e];
      else for (const e2 of match(outputTerm, value, e)) yield [value, e2];
    }
    return;
  }
  const hasOut = term.args.length === 3;
  if (term.args.length !== 2 && !hasOut) return;
  const inputTerms = hasOut ? term.args.slice(0, 2) : term.args;
  const outputTerm = hasOut ? term.args[2] : null;
  for (const [a, e1] of evaluate(inputTerms[0], env)) {
    for (const [b, e2] of evaluate(inputTerms[1], e1)) {
      const value = SET_OPS[name](a, b);
      if (value === undefined) {
        setOpError(name, env, a, b);
        continue;
      }
      if (outputTerm === null) yield [value, e2];
      else for (const e3 of match(outputTerm, value, e2)) yield [value, e3];
    }
  }
}

function aggElements(v) {
  if (isArray(v)) return v;
  if (isSet(v)) return v.values();
  return null;
}

function sumNumbers(elems) {
  let coef = 0n;
  let exp = 0n;
  for (const el of elems) {
    const s = scaledInt(el);
    const e = s.exp < exp ? s.exp : exp;
    coef = coef * 10n ** (exp - e) + s.coef * 10n ** (s.exp - e);
    exp = e;
  }
  return numberFromScaled(coef, exp);
}

function productNumbers(elems) {
  let coef = 1n;
  let exp = 0n;
  for (const el of elems) {
    const s = scaledInt(el);
    coef *= s.coef;
    exp += s.exp;
  }
  return numberFromScaled(coef, exp);
}

const AGG_OPS = {
  sum: (v) => {
    const elems = aggElements(v);
    return elems !== null && elems.every(isNumber) ? sumNumbers(elems) : undefined;
  },
  product: (v) => {
    const elems = aggElements(v);
    return elems !== null && elems.every(isNumber) ? productNumbers(elems) : undefined;
  },
  min: (v) => {
    const elems = aggElements(v);
    return elems !== null && elems.length > 0 ? elems.reduce((a, b) => (compare(b, a) < 0 ? b : a)) : undefined;
  },
  max: (v) => {
    const elems = aggElements(v);
    return elems !== null && elems.length > 0 ? elems.reduce((a, b) => (compare(b, a) > 0 ? b : a)) : undefined;
  },
  sort: (v) => {
    const elems = aggElements(v);
    return elems !== null ? arrayOf([...elems].sort(compare)) : undefined;
  },
  abs: (v) => {
    if (!isNumber(v)) return undefined;
    const s = scaledInt(v);
    return numberFromScaled(s.coef < 0n ? -s.coef : s.coef, s.exp);
  },
};

/** An aggregate builtin's pairs (`sum`, `min`, `sort`, `abs`, ...), output argument binding. */
export function* evalAgg(term, name, env, evaluate, match) {
  const outputTerm = term.args[1] ?? null;
  if (term.args.length > 2) return;
  for (const [v, e] of evaluate(term.args[0], env)) {
    const value = AGG_OPS[name](v);
    if (value === undefined) {
      const emptyMinMax = (name === 'min' || name === 'max') && aggElements(v) !== null;
      if (env.ctx.strict && !emptyMinMax) throw regoError(CODES.evalType, `${name}: invalid argument(s)`);
      continue;
    }
    if (outputTerm === null) yield [value, e];
    else for (const e2 of match(outputTerm, value, e)) yield [value, e2];
  }
}

// Scoped for L014-collections: aggregates and set operations are other leaves' semantics
// (L044/L045/L049), so the core does not answer them here; the builtin registry path does.
export const isSetOp = () => false;
export const isAggOp = () => false;
