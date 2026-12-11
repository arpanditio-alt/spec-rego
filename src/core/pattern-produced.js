// The variables a body literal produces for pattern safety (core/pattern-safety.js): ref
// segments iterate, `=` binds what unification can decompose, `:=` binds its pattern when
// the right side is safe, membership and call outputs bind their patterns. A composite
// pattern binds only against a side that can decompose or a ref/call value; object key
// variables and set element variables are never bound by a pattern.

import { catalogueEntry } from './catalogue.js';
import { keyOf } from './value.js';
import { callName, foldedEntries, groundValue, isWildcard, patternVarNames, segKeyOf, termVars, walkTerm } from './walk.js';

export function refSegVars(term, out = []) {
  walkTerm(term, (n) => {
    if (n.kind === 'Ref') for (const s of n.path) termVars(s, out);
  });
  return out;
}

export function patternBoundVars(term, out = []) {
  if (!term || typeof term !== 'object') return out;
  if (term.kind === 'Var') out.push(term.name);
  else if (term.kind === 'ArrayTerm') for (const i of term.items) patternBoundVars(i, out);
  else if (term.kind === 'ObjectTerm') {
    for (const [k, v] of term.entries) {
      if (k.kind === 'Var') out.push(k.name);
      patternBoundVars(v, out);
    }
  }
  return out;
}


export function termUsedLocal(term, ruleNames, out = []) {
  if (!term || typeof term !== 'object') return out;
  if (term.kind === 'Var') {
    if (!ruleNames.has(term.name)) out.push(term.name);
  } else if (term.kind === 'Ref') {
    if (term.head.kind !== 'Var') termUsedLocal(term.head, ruleNames, out);
    for (const s of term.path) termUsedLocal(s, ruleNames, out);
  } else if (term.kind === 'Call') {
    termUsedLocal(term.fn, ruleNames, out);
    for (const a of term.args) termUsedLocal(a, ruleNames, out);
  } else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
    for (const i of term.items) termUsedLocal(i, ruleNames, out);
  } else if (term.kind === 'ObjectTerm') {
    for (const [k, v] of term.entries) {
      termUsedLocal(k, ruleNames, out);
      termUsedLocal(v, ruleNames, out);
    }
  }
  return out;
}

function termSafeGiven2(term, produced, ruleNames) {
  const segs = new Set(refSegVars(term));
  return termUsedLocal(term, ruleNames).every((v) => isWildcard(v) || produced.has(v) || segs.has(v));
}

function callInputsSafe(term, produced, ruleNames, pkg, fnArities) {
  const name = callName(term);
  const arity = fnArityOf(term, pkg, fnArities) ?? catalogueEntry(name ?? '')?.arity;
  const inputs = arity !== null && arity !== undefined && term.args.length === arity + 1
    ? term.args.slice(0, arity) : term.args;
  return inputs.every((a) => termSafeGiven2(a, produced, ruleNames));
}

function sideSafe(term, produced, ruleNames, pkg, fnArities) {
  if (term.kind === 'Scalar') return true;
  if (term.kind === 'Var') return ruleNames.has(term.name) || produced.has(term.name);
  if (term.kind === 'Ref') {
    if (term.head.kind === 'Var') {
      return term.head.name === 'data' || term.head.name === 'input'
        || ruleNames.has(term.head.name) || produced.has(term.head.name);
    }
    return termSafeGiven2(term.head, produced, ruleNames);
  }
  if (term.kind === 'Call') return callInputsSafe(term, produced, ruleNames, pkg, fnArities);
  return termSafeGiven2(term, produced, ruleNames);
}

function produceFrom(p, other, ruleNames, out) {
  if (p.kind === 'Var') {
    if (!ruleNames.has(p.name)) out.add(p.name);
    return;
  }
  if (p.kind === 'ArrayTerm' || p.kind === 'ObjectTerm') {
    if (other.kind === 'Ref' || other.kind === 'Call' || other.kind === 'Var') {
      for (const v of patternBoundVars(p)) out.add(v);
    }
  }
}

/** The value pairs of two object terms whose keys pair up (equal ground keys, or the same
 * already-produced key variable on both sides), or null when they do not decompose. */
function objectValuePairs(x, y, produced) {
  const ex = foldedEntries(x);
  const ey = foldedEntries(y);
  if (ex.length !== ey.length) return null;
  const used = new Set();
  const pairs = [];
  for (const [kx, vx] of ex) {
    const gx = groundValue(kx);
    let hit = -1;
    for (let j = 0; j < ey.length; j++) {
      if (used.has(j)) continue;
      const ky = ey[j][0];
      const gy = groundValue(ky);
      if (gx !== undefined && gy !== undefined && keyOf(gx) === keyOf(gy)) hit = j;
      else if (kx.kind === 'Var' && ky.kind === 'Var' && kx.name === ky.name && produced.has(kx.name)) hit = j;
      if (hit !== -1) break;
    }
    if (hit === -1) return null;
    used.add(hit);
    pairs.push([vx, ey[hit][1]]);
  }
  return pairs;
}

function eqPairProduced(x, y, produced, ruleNames, pkg, fnArities, out) {
  if (x.kind === 'ArrayTerm' && y.kind === 'ArrayTerm') {
    if (x.items.length === y.items.length) {
      x.items.forEach((xi, i) => eqPairProduced(xi, y.items[i], produced, ruleNames, pkg, fnArities, out));
    }
    return;
  }
  if (x.kind === 'ObjectTerm' && y.kind === 'ObjectTerm') {
    const pairs = objectValuePairs(x, y, produced);
    if (pairs !== null) {
      for (const [vx, vy] of pairs) eqPairProduced(vx, vy, produced, ruleNames, pkg, fnArities, out);
      return;
    }
    // Variable keys pair with the entries left over after ground keys match: the key
    // variables bind (each object entry is used once), and the values unify pairwise.
    const ex = foldedEntries(x);
    const ey = foldedEntries(y);
    if (ex.length === ey.length) {
      const usedY = new Set();
      const rest = [];
      for (const [kx, vx] of ex) {
        const gx = groundValue(kx);
        let hit = -1;
        if (gx !== undefined) {
          for (let j = 0; j < ey.length; j++) {
            const gy = groundValue(ey[j][0]);
            if (!usedY.has(j) && gy !== undefined && keyOf(gx) === keyOf(gy)) hit = j;
          }
        }
        if (hit === -1) rest.push([kx, vx]);
        else {
          usedY.add(hit);
          eqPairProduced(vx, ey[hit][1], produced, ruleNames, pkg, fnArities, out);
        }
      }
      const leftY = ey.filter((_, j) => !usedY.has(j));
      rest.forEach(([kx, vx], i) => {
        const [ky, vy] = leftY[i];
        if (kx.kind === 'Var' && !ruleNames.has(kx.name)) out.add(kx.name);
        if (ky.kind === 'Var' && !ruleNames.has(ky.name)) out.add(ky.name);
        eqPairProduced(vx, vy, produced, ruleNames, pkg, fnArities, out);
      });
    }
    return;
  }
  if (sideSafe(y, produced, ruleNames, pkg, fnArities)) produceFrom(x, y, ruleNames, out);
  if (sideSafe(x, produced, ruleNames, pkg, fnArities)) produceFrom(y, x, ruleNames, out);
}

function assignBindProduced(lhs, rhs, out) {
  if (lhs.kind === 'Var') {
    out.add(lhs.name);
    return;
  }
  if (lhs.kind === 'ArrayTerm' && rhs.kind === 'ArrayTerm') {
    if (lhs.items.length === rhs.items.length) lhs.items.forEach((li, i) => assignBindProduced(li, rhs.items[i], out));
    return;
  }
  if (lhs.kind === 'ObjectTerm' && rhs.kind === 'ObjectTerm') {
    const el = foldedEntries(lhs);
    const er = foldedEntries(rhs);
    const keyMap = (entries) => {
      const m = new Map();
      for (const [k, v] of entries) {
        const gv = groundValue(k);
        if (gv === undefined) return null;
        m.set(keyOf(gv), v);
      }
      return m;
    };
    const ml = keyMap(el);
    const mr = keyMap(er);
    if (ml !== null && mr !== null && ml.size === mr.size && [...ml.keys()].every((k) => mr.has(k))) {
      for (const [k, v] of ml) assignBindProduced(v, mr.get(k), out);
    }
    return;
  }
  if ((lhs.kind === 'ArrayTerm' || lhs.kind === 'ObjectTerm') && (rhs.kind === 'Ref' || rhs.kind === 'Call' || rhs.kind === 'Var')) {
    for (const v of patternBoundVars(lhs)) out.add(v);
  }
}

function termSafeGiven(term, produced, ruleNames) {
  return termSafeGiven2(term, produced, ruleNames);
}

function fnArityOf(term, pkg, fnArities) {
  if (term.fn?.kind !== 'Ref') return null;
  let path = null;
  if (term.fn.head.kind === 'Var' && term.fn.head.name === 'data') {
    path = term.fn.path.map((s) => (s.kind === 'Scalar' ? s.value : null));
  } else if (term.fn.head.kind === 'Var' && term.fn.path.length === 0) {
    path = [...pkg, term.fn.head.name];
  }
  if (path === null || path.includes(null)) return null;
  return fnArities.get(path.map(segKeyOf).join('/')) ?? null;
}

function someInProduced(lit, out) {
  for (const v of refSegVars(lit.domain)) out.add(v);
  if (lit.key) for (const v of patternVarNames(lit.key)) out.add(v);
  for (const v of patternVarNames(lit.value)) out.add(v);
}

function literalProduced(lit, produced, ruleNames, pkg, fnArities, out) {
  for (const m of lit.with ?? []) for (const v of refSegVars(m.value)) out.add(v);
  if (lit.negated) return;
  if (lit.kind === 'Some') {
    for (const v of lit.vars ?? []) out.add(v.name ?? v);
    return;
  }
  if (lit.kind === 'SomeIn') {
    someInProduced(lit, out);
    return;
  }
  if (lit.kind === 'Every') {
    for (const v of refSegVars(lit.domain)) out.add(v);
    return;
  }
  if (lit.kind === 'And' || lit.kind === 'Or') {
    for (const l of [...lit.left, ...lit.right]) literalProduced(l, produced, ruleNames, pkg, fnArities, out);
    return;
  }
  if (lit.kind !== 'Expr') return;
  const term = lit.term;
  for (const v of refSegVars(term)) out.add(v);
  if (term.kind === 'Call') callProduced(term, produced, ruleNames, pkg, fnArities, out);
}

function callProduced(term, produced, ruleNames, pkg, fnArities, out) {
  const name = callName(term);
  if (name === 'eq') {
    eqPairProduced(term.args[0], term.args[1], produced, ruleNames, pkg, fnArities, out);
    return;
  }
  if (name === 'assign') {
    if (termSafeGiven(term.args[1], produced, ruleNames)) assignBindProduced(term.args[0], term.args[1], out);
    return;
  }
  if (name === 'internal.member_2' || name === 'internal.member_3') {
    memberProduced(term, produced, ruleNames, out);
    return;
  }
  outputProduced(term, name, produced, ruleNames, pkg, fnArities, out);
}

function memberProduced(term, produced, ruleNames, out) {
  const domain = term.args[term.args.length - 1];
  if (!termSafeGiven(domain, produced, ruleNames)) return;
  for (const arg of term.args.slice(0, -1)) for (const v of patternBoundVars(arg)) out.add(v);
}

function outputProduced(term, name, produced, ruleNames, pkg, fnArities, out) {
  const arity = fnArityOf(term, pkg, fnArities) ?? catalogueEntry(name ?? '')?.arity;
  if (arity === null || arity === undefined || term.args.length !== arity + 1) return;
  const inputs = term.args.slice(0, arity);
  if (inputs.every((a) => termSafeGiven(a, produced, ruleNames))) {
    for (const v of patternBoundVars(term.args[arity])) out.add(v);
  }
}

export function computeProduced(body, initial, ruleNames, pkg, fnArities) {
  const produced = new Set(initial);
  let changed = true;
  while (changed) {
    changed = false;
    for (const lit of body) {
      const out = new Set();
      literalProduced(lit, produced, ruleNames, pkg, fnArities, out);
      for (const v of out) {
        if (!produced.has(v)) {
          produced.add(v);
          changed = true;
        }
      }
    }
  }
  return produced;
}

