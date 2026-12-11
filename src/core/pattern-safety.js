// Pattern safety (OPA's safety stage for composite patterns): a variable no literal
// produces (core/pattern-produced.js computes production) is `var X is unsafe`, in the head
// or the body. Every bodies and negated literals check against their own produced sets.

import { CODES, regoError } from './errors.js';
import { computeProduced, patternBoundVars, refSegVars, termUsedLocal } from './pattern-produced.js';
import { callName, eachRule, isWildcard, patternVarNames, ruleNodePath, ruleSetsOf, segKeyOf } from './walk.js';

function usedOuterVars(body, ruleNames, out = []) {
  for (const lit of body) {
    for (const m of lit.with ?? []) termUsedLocal(m.value, ruleNames, out);
    if (lit.negated) continue;
    if (lit.kind === 'Expr' && callName(lit.term) === 'assign') {
      const bound = new Set(patternBoundVars(lit.term.args[0]));
      const used = [];
      termUsedLocal(lit.term.args[0], ruleNames, used);
      termUsedLocal(lit.term.args[1], ruleNames, used);
      for (const v of used) if (!bound.has(v)) out.push(v);
    } else if (lit.kind === 'Expr') termUsedLocal(lit.term, ruleNames, out);
    else if (lit.kind === 'SomeIn' || lit.kind === 'Every') termUsedLocal(lit.domain, ruleNames, out);
    else if (lit.kind === 'And' || lit.kind === 'Or') {
      usedOuterVars(lit.left, ruleNames, out);
      usedOuterVars(lit.right, ruleNames, out);
    }
  }
  return out;
}

function checkBodyPatternSafety(body, initial, headVars, ruleNames, pkg, fnArities) {
  const produced = computeProduced(body, initial, ruleNames, pkg, fnArities);
  const candidates = [];
  const seen = new Set();
  for (const v of [...headVars, ...usedOuterVars(body, ruleNames)]) {
    if (isWildcard(v) || v === 'contains' || seen.has(v)) continue;
    seen.add(v);
    candidates.push(v);
  }
  for (const v of candidates) {
    if (!produced.has(v)) throw regoError(CODES.unsafeVar, `var ${v} is unsafe`);
  }
  const visit = (lits) => {
    for (const lit of lits) {
      if (lit.kind === 'And' || lit.kind === 'Or') {
        visit(lit.left);
        visit(lit.right);
        continue;
      }
      if (lit.kind === 'Every') {
        const inner = [...produced, ...(lit.key ? patternVarNames(lit.key) : []), ...patternVarNames(lit.value)];
        checkBodyPatternSafety(lit.body, inner, [], ruleNames, pkg, fnArities);
        continue;
      }
      if (lit.negated) {
        const inner = computeProduced([{ ...lit, negated: false }], produced, ruleNames, pkg, fnArities);
        const used = [];
        if (lit.kind === 'Expr') termUsedLocal(lit.term, ruleNames, used);
        else if (lit.kind === 'SomeIn' || lit.kind === 'Every') termUsedLocal(lit.domain, ruleNames, used);
        const segs = new Set(lit.kind === 'Expr' ? refSegVars(lit.term) : []);
        for (const v of used) {
          if (isWildcard(v) || v === 'contains') continue;
          if (!inner.has(v) && !segs.has(v)) throw regoError(CODES.unsafeVar, `var ${v} is unsafe`);
        }
      }
    }
  };
  visit(body);
}

export function checkPatternSafety(program) {
  const fnArities = new Map();
  const ruleNames = new Set();
  for (const set of ruleSetsOf(program)) {
    if (set.kinds.has('function')) fnArities.set(set.path.map(segKeyOf).join('/'), set.rules[0]?.args?.length ?? 0);
  }
  eachRule(program, (rule, pkg) => {
    const name = ruleNodePath(pkg, rule)[pkg.length];
    if (typeof name === 'string') ruleNames.add(name);
  });
  for (const mod of program.modules ?? []) {
    for (const imp of mod.imports ?? []) {
      const alias = imp.alias ?? imp.path?.[imp.path.length - 1];
      if (typeof alias === 'string') ruleNames.add(alias);
    }
  }
  eachRule(program, (rule, pkg) => {
    for (let r = rule; r; r = r.else) {
      const headVars = [];
      for (const s of r.ref.path) termUsedLocal(s, ruleNames, headVars);
      if (r.key) termUsedLocal(r.key, ruleNames, headVars);
      if (r.value) termUsedLocal(r.value, ruleNames, headVars);
      const initial = (r.args ?? []).flatMap((a) => patternVarNames(a));
      checkBodyPatternSafety(r.body, initial, headVars, ruleNames, pkg, fnArities);
    }
  });
  checkBodyPatternSafety(program.query, [], [], new Set(), [], fnArities);
}

