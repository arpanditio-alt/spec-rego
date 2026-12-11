// The preparation refusals that run before the compile stages, in OPA's order: conflicting
// rules, shadowed names, the safety wordings the staged safety stage gets differently,
// declaration order, and recursion. core/prepare.js runs them before its transforms.

import { CODES, compileErrors, regoError } from './errors.js';
import { refPathText } from './text.js';
import { checkPatternSafety } from './pattern-safety.js';
import {
  bodyProduces, callName, eachRule, headHasBareWildcard, isWildcard, literalUses,
  patternVarNames, ruleSetsOf, segKeyOf, termHasSetPattern, termVars, termVarsInBody,
  termVarsUsed, walkBody, walkLiteral, walkRuleTerms,
} from './walk.js';

/** OPA's redeclaration refusal for `v` over a first declaration of `kind` in this scope. */
function redeclaredError(v, kind) {
  if (kind === 'arg') return { code: CODES.compile, message: `arg ${v} redeclared` };
  if (kind === 'assign') return { code: CODES.compile, message: `var ${v} assigned above` };
  return { code: CODES.compile, message: `var ${v} declared above` };
}

function declSome(state, lit) {
  for (const v of lit.vars.map((x) => x.name ?? x)) {
    const first = state.firstKind.get(v);
    if (first !== undefined) state.errors.push(redeclaredError(v, first));
    else if (state.used.has(v)) state.errors.push({ code: CODES.compile, message: `var ${v} referenced above` });
    else {
      state.firstKind.set(v, 'declared');
      state.ownSome.add(v);
    }
    state.declared.add(v);
    state.someDeclared.add(v);
  }
}

function declSomeIn(state, lit) {
  const vars = [...(lit.key ? patternVarNames(lit.key) : []), ...patternVarNames(lit.value)];
  for (const v of vars) {
    const first = state.firstKind.get(v);
    if (first !== undefined) state.errors.push(redeclaredError(v, first));
    else if (state.used.has(v)) state.errors.push({ code: CODES.compile, message: `var ${v} referenced above` });
    else state.firstKind.set(v, 'declared');
    state.declared.add(v);
    state.someDeclared.add(v);
  }
}

function declAssign(state, lit) {
  const rhsUses = new Set(termVarsUsed(lit.term.args[1]));
  for (const v of patternVarNames(lit.term.args[0])) {
    const first = state.firstKind.get(v);
    if (first !== undefined) state.errors.push(redeclaredError(v, first));
    else if (state.used.has(v) || rhsUses.has(v)) {
      state.errors.push({ code: CODES.compile, message: `var ${v} referenced above` });
    } else state.firstKind.set(v, 'assign');
    state.declared.add(v);
    state.assigned.add(v);
  }
}

function bodyVarsAll(body, out = []) {
  for (const lit of body) {
    if (lit.kind === 'Expr') termVars(lit.term, out);
    else if (lit.kind === 'SomeIn') {
      if (lit.key) termVars(lit.key, out);
      termVars(lit.value, out);
      termVars(lit.domain, out);
    } else if (lit.kind === 'Every') {
      termVars(lit.domain, out);
      bodyVarsAll(lit.body, out);
    } else if (lit.kind === 'And' || lit.kind === 'Or') {
      bodyVarsAll(lit.left, out);
      bodyVarsAll(lit.right, out);
    }
  }
  return out;
}

function declEvery(state, lit, checkBody) {
  const vars = [...(lit.key ? patternVarNames(lit.key) : []), ...patternVarNames(lit.value)];
  const innerUsed = new Set(bodyVarsAll(lit.body));
  checkBody(lit.body, {
    declared: new Set([...state.declared, ...vars]),
    used: new Set(),
    someDeclared: new Set(vars),
    firstKind: new Map(vars.map((v) => [v, 'declared'])),
    errors: state.errors,
    unused: state.unused,
  });
  for (const v of vars) {
    if (!innerUsed.has(v) && !isWildcard(v) && v !== '_') {
      state.unused.push({ code: CODES.compile, message: `declared var ${v} unused` });
    }
    state.declared.add(v);
  }
}

/** OPA's declaration-order refusals: a variable bound by `:=`, `some`, `some ... in` or `every`
 * must not be referenced above its declaration, a redeclaration in the same scope is refused by
 * the first declaration's kind (`arg X redeclared`, `var X assigned above`, `var X declared
 * above`), and a `some`/`every` variable must be used. Redeclaration refusals are collected in
 * body order and stand in place of the unused refusals, as OPA reports them. */
export function checkDeclarationOrder(program) {
  const errors = [];
  const unused = [];
  const checkBody = (body, above) => {
    const state = {
      declared: new Set(above.declared),
      someDeclared: new Set(above.someDeclared),
      ownSome: new Set(),
      assigned: new Set(),
      used: new Set(above.used),
      firstKind: new Map(above.firstKind ?? []),
      errors,
      unused,
    };
    const bodyUsed = new Set(bodyVarsAll(body));
    for (const lit of body) {
      if (lit.kind === 'Some') declSome(state, lit);
      else if (lit.kind === 'SomeIn') declSomeIn(state, lit);
      else if (lit.kind === 'Every') declEvery(state, lit, checkBody);
      else if (lit.kind === 'Expr' && callName(lit.term) === 'assign') declAssign(state, lit);
      else if (lit.kind === 'And' || lit.kind === 'Or') {
        checkBody(lit.left, state);
        checkBody(lit.right, state);
      }
      for (const u of literalUses(lit)) state.used.add(u);
    }
    for (const v of state.ownSome) {
      if (!bodyUsed.has(v)) unused.push({ code: CODES.compile, message: `declared var ${v} unused` });
    }
  };
  eachRule(program, (rule) => {
    for (let r = rule; r; r = r.else) {
      const argVars = new Set((r.args ?? []).flatMap((a) => patternVarNames(a)));
      checkBody(r.body, {
        declared: argVars,
        used: new Set(),
        someDeclared: argVars,
        firstKind: new Map([...argVars].map((v) => [v, 'arg'])),
      });
    }
  });
  checkBody(program.query, { declared: new Set(), used: new Set(), someDeclared: new Set(), firstKind: new Map() });
  if (errors.length > 0) throw compileErrors(errors);
  if (unused.length > 0) throw compileErrors(unused);
}

/** OPA's conflicting-rules refusal, with the rule path itself (never a `[key]` suffix). */
export function checkConflicts(program) {
  for (const set of ruleSetsOf(program)) {
    if (set.defaults > 1) {
      const spots = set.rules.filter((r) => r.default).map((r) => `module-${r.module}.rego:${r.line}`);
      throw regoError(CODES.type, `multiple default rules ${refPathText(set.path)} found at ${spots.join(', ')}`);
    }
    const kinds = [...set.kinds];
    const conflict = kinds.length > 1
      || (set.defaults === 1 && !kinds.every((k) => k === 'complete' || k === 'function'));
    if (conflict) throw regoError(CODES.type, `conflicting rules ${refPathText(set.path)} found`);
  }
}

/** OPA's shadow refusals: no rule or declared variable named `data` or `input`. */
export function checkShadow(program) {
  eachRule(program, (rule) => {
    const name = rule.ref.head.name;
    if (name === 'input' || name === 'data') {
      throw regoError(CODES.compile, `rules must not shadow ${name} (use a different rule name)`);
    }
  });
  const checkBody = (body) => {
    for (const lit of body) {
      const declared = [];
      if (lit.kind === 'Expr' && callName(lit.term) === 'assign') declared.push(...termVars(lit.term.args[0]));
      if (lit.kind === 'SomeIn') {
        if (lit.key) declared.push(...termVars(lit.key));
        declared.push(...termVars(lit.value));
      }
      if (lit.kind === 'Every') {
        if (lit.key) declared.push(...termVars(lit.key));
        declared.push(...termVars(lit.value));
        checkBody(lit.body);
      }
      if (lit.kind === 'Some') declared.push(...lit.vars.map((v) => v.name ?? v));
      if (lit.kind === 'And' || lit.kind === 'Or') {
        checkBody(lit.left);
        checkBody(lit.right);
      }
      for (const name of declared) {
        if (name === 'input' || name === 'data') {
          throw regoError(CODES.compile, `variables must not shadow ${name} (use a different variable name)`);
        }
      }
    }
  };
  eachRule(program, (rule) => {
    for (let r = rule; r; r = r.else) checkBody(r.body);
  });
  checkBody(program.query);
}

const CONTAINS_HINT = 'var contains is unsafe (hint: `import future.keywords.contains` to import a future keyword)';

/** OPA's safety refusals the staged safety stage words differently: a wildcard in a rule head or
 * in a negated literal is `var _ is unsafe`, an unproduced `contains` variable carries its hint,
 * and assigning to a set pattern is a compile error. */
export function checkSafetyLike(program) {
  const checkBody = (body) => {
    walkBody(body, (n) => {
      if (n.kind === 'Call' && callName(n) === 'assign' && termHasSetPattern(n.args[0])) {
        throw regoError(CODES.compile, 'cannot assign to set');
      }
    });
    for (const lit of body) {
      if (!lit.negated) continue;
      const vars = [];
      walkLiteral(lit, (n) => {
        if (n.kind === 'Var') vars.push(n.name);
      });
      if (vars.some(isWildcard)) throw regoError(CODES.unsafeVar, 'var _ is unsafe');
    }
  };
  eachRule(program, (rule) => {
    for (let r = rule; r; r = r.else) {
      const headTerms = [...r.ref.path, ...(r.key ? [r.key] : []), ...(r.value ? [r.value] : [])];
      if (headTerms.some(headHasBareWildcard)) throw regoError(CODES.unsafeVar, 'var _ is unsafe');
      checkBody(r.body);
      const argVars = (r.args ?? []).flatMap((a) => termVars(a));
      const produced = argVars.includes('contains') || bodyProduces(r.body, 'contains');
      if (!produced && termVarsInBody(r.body).includes('contains')) {
        throw regoError(CODES.unsafeVar, CONTAINS_HINT);
      }
      if (!produced && headTerms.some((t) => termVarsUsed(t).includes('contains'))) {
        throw regoError(CODES.unsafeVar, 'var contains is unsafe');
      }
    }
  });
  checkBody(program.query);
  if (termVarsInBody(program.query).includes('contains') && !bodyProduces(program.query, 'contains')) {
    throw regoError(CODES.unsafeVar, CONTAINS_HINT);
  }
  checkPatternSafety(program);
}

/** OPA's recursion refusal: `rule X is recursive: X -> ... -> X`, may-edges included. */
export function checkRecursion(program) {
  const sets = ruleSetsOf(program);
  const byPath = new Map(sets.map((s) => [s.path.map(segKeyOf).join('/'), s]));
  const edgesOf = new Map(sets.map((s) => [s, []]));
  const refEdges = (ref, out) => {
    for (const s of sets) {
      const target = s.path;
      const n = Math.min(ref.path.length, target.length);
      let matches = true;
      for (let i = 0; i < n; i++) {
        const seg = ref.path[i];
        if (seg.kind === 'Scalar' && segKeyOf(seg.value) !== segKeyOf(target[i])) {
          matches = false;
          break;
        }
      }
      if (matches && !out.includes(s)) out.push(s);
    }
  };
  for (const set of sets) {
    const out = edgesOf.get(set);
    for (const rule of set.rules) {
      walkRuleTerms(rule, (n) => {
        if (n.kind === 'Ref' && n.head.kind === 'Var' && n.head.name === 'data') refEdges(n, out);
      });
    }
  }
  const findCycle = (start) => {
    const safe = new Set();
    const visit = (node, path) => {
      for (const to of edgesOf.get(node) ?? []) {
        if (to === start) return [...path, start];
        if (path.includes(to) || safe.has(to)) continue;
        const found = visit(to, [...path, to]);
        if (found !== null) return found;
        safe.add(to);
      }
      return null;
    };
    return visit(start, [start]);
  };
  for (const set of sets) {
    const cycle = findCycle(set);
    if (cycle !== null) {
      const text = cycle.map((s) => refPathText(s.path)).join(' -> ');
      throw regoError(CODES.recursion, `rule ${refPathText(set.path)} is recursive: ${text}`);
    }
  }
  return byPath;
}

// ---- narrow type inference: the undefined refs and builtin argument errors that follow from
// rule value types (a partial set's element type, a complete rule's object keys). Types are
// unions of shapes; `any` absorbs, and a check fires only on a type known without `any`.
