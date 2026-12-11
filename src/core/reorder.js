// Stable body reordering, as OPA's compiler reorders a body so every literal's inputs are bound
// before it runs: repeatedly take the first literal whose required variables are available, and
// add the variables it produces. A literal that never becomes ready keeps its place at the end,
// where the safety check reports it exactly as it would have in the written order.

import { catalogueEntry } from './catalogue.js';

const RESERVED = new Set(['data', 'input']);

/** Whether `term` is an `eq` call as the parser writes it (its target unresolved yet). */
export function isEqCall(term) {
  return term.kind === 'Call' && term.args.length === 2
    && term.fn.kind === 'Ref' && term.fn.head.kind === 'Var' && term.fn.head.name === 'eq' && term.fn.path.length === 0;
}

/** Whether `term` is an `assign` call as the parser writes it. */
export function isAssignCall(term) {
  return term.kind === 'Call' && term.args.length === 2
    && term.fn.kind === 'Ref' && term.fn.head.kind === 'Var' && term.fn.head.name === 'assign' && term.fn.path.length === 0;
}

/** Every variable name mentioned under `node`, call targets and texts aside. */
function collectVars(node, out) {
  if (Array.isArray(node)) {
    for (const item of node) collectVars(item, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  if (node.kind === 'Var') {
    if (!RESERVED.has(node.name)) out.add(node.name);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'fn' || key === 'target' || key === 'text') continue;
    collectVars(value, out);
  }
}

function varsOf(term) {
  const out = new Set();
  collectVars(term, out);
  return out;
}

/** The variables a pattern term binds: variables in value positions of arrays, sets and objects. */
function patternVarsOf(term, out = new Set()) {
  if (!term || typeof term !== 'object') return out;
  if (term.kind === 'Var') {
    if (!RESERVED.has(term.name)) out.add(term.name);
  } else if (term.kind === 'Ref' && term.head.kind === 'Var' && term.path.length === 0) {
    if (!RESERVED.has(term.head.name)) out.add(term.head.name);
  } else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
    for (const item of term.items) patternVarsOf(item, out);
  } else if (term.kind === 'ObjectTerm') {
    for (const [, v] of term.entries) patternVarsOf(v, out);
  }
  return out;
}

/** The variables a ref's variable segments bind when the ref is evaluated. */
function refSegVars(term, out = new Set()) {
  if (!term || typeof term !== 'object') return out;
  if (term.kind === 'Ref') {
    for (const s of term.path) {
      if (s.kind === 'Var' && !RESERVED.has(s.name)) out.add(s.name);
      else refSegVars(s, out);
    }
  } else if (term.kind === 'Call') {
    for (const a of term.args) refSegVars(a, out);
  } else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
    for (const item of term.items) refSegVars(item, out);
  } else if (term.kind === 'ObjectTerm') {
    for (const [k, v] of term.entries) {
      refSegVars(k, out);
      refSegVars(v, out);
    }
  }
  return out;
}

function subsetOf(set, avail) {
  for (const v of set) if (!avail.has(v)) return false;
  return true;
}

/** The variables `lit` can bind when it runs (an over-approximation is safe: it only orders). */
function producedCandidates(lit, out = new Set()) {
  if (lit.negated) return out;
  if (lit.kind === 'Expr') {
    const t = lit.term;
    if (isEqCall(t)) {
      patternVarsOf(t.args[0], out);
      patternVarsOf(t.args[1], out);
    } else if (isAssignCall(t)) {
      patternVarsOf(t.args[0], out);
    } else if (t.kind === 'Call') {
      const entry = t.fn.kind === 'Ref' && t.fn.path.length === 0 ? catalogueEntry(t.fn.head.name) : undefined;
      if (entry !== undefined && t.args.length === entry.arity + 1) patternVarsOf(t.args[entry.arity], out);
      if (t.fn.kind === 'Ref' && t.fn.head.name === 'walk' && t.args.length === 2) patternVarsOf(t.args[1], out);
      refSegVars(t, out);
    } else {
      refSegVars(t, out);
    }
  } else if (lit.kind === 'SomeIn') {
    if (lit.key) patternVarsOf(lit.key, out);
    patternVarsOf(lit.value, out);
  } else if (lit.kind === 'And') {
    for (const l of lit.left) producedCandidates(l, out);
    for (const l of lit.right) producedCandidates(l, out);
  }
  return out;
}

/** Whether every variable `lit` needs is in `avail`. */
function literalReady(lit, avail) {
  for (const m of lit.with ?? []) if (!subsetOf(varsOf(m.value), avail)) return false;
  if (lit.kind === 'Expr') {
    const t = lit.term;
    if (lit.negated) return subsetOf(varsOf(t), avail);
    if (isEqCall(t)) return subsetOf(varsOf(t.args[0]), avail) || subsetOf(varsOf(t.args[1]), avail);
    if (isAssignCall(t)) return subsetOf(varsOf(t.args[1]), avail);
    if (t.kind === 'Call') {
      if (t.fn.kind === 'Ref' && t.fn.head.name === 'walk' && t.args.length === 2) {
        return subsetOf(varsOf(t.args[0]), avail);
      }
      const entry = t.fn.kind === 'Ref' && t.fn.path.length === 0 ? catalogueEntry(t.fn.head.name) : undefined;
      if (entry !== undefined && t.args.length === entry.arity + 1) {
        const needed = new Set();
        t.args.slice(0, entry.arity).forEach((a) => collectVars(a, needed));
        return subsetOf(needed, avail);
      }
    }
    const needed = varsOf(t);
    for (const v of refSegVars(t)) needed.delete(v);
    return subsetOf(needed, avail);
  }
  if (lit.kind === 'SomeIn' || lit.kind === 'Every') return subsetOf(varsOf(lit.domain), avail);
  return true;
}

/** `body` stably reordered so each literal runs after the literals producing its inputs. */
export function reorderBody(body) {
  if (body.length < 2) return body;
  const bound = new Set();
  for (const lit of body) producedCandidates(lit, bound);
  const avail = new Set();
  const all = new Set();
  collectVars(body, all);
  for (const v of all) if (!bound.has(v)) avail.add(v);
  const remaining = [...body];
  const out = [];
  let progressed = true;
  while (remaining.length > 0 && progressed) {
    progressed = false;
    for (let i = 0; i < remaining.length; i++) {
      if (literalReady(remaining[i], avail)) {
        const [lit] = remaining.splice(i, 1);
        out.push(lit);
        producedCandidates(lit, avail);
        progressed = true;
        break;
      }
    }
  }
  return [...out, ...remaining];
}
