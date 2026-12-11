// The beforeModules pass of L012-assign: renames just the shadowing assigns whose right side
// mentions the assigned name (`x := x + 1` in a nested body, the right side's `x` the outer
// declaration). The modules stage's declaration check reads such an assign as a reference
// above the assign, so the rename happens before that stage runs; the locals stage proper
// then respects the renames (see preRenamedSource in locals.js).

import { Scope, freshName, isAssignCall, isRootDocument, isWildcard, resetFreshCount, walkTerm } from './locals.js';

function patternVarsOf(pattern, out = []) {
  if (pattern === null || pattern === undefined) return out;
  switch (pattern.kind) {
    case 'Var':
      out.push(pattern);
      return out;
    case 'ArrayTerm':
    case 'SetTerm':
      for (const item of pattern.items) patternVarsOf(item, out);
      return out;
    case 'ObjectTerm':
      for (const [k, v] of pattern.entries) {
        patternVarsOf(k, out);
        patternVarsOf(v, out);
      }
      return out;
    default:
      return out;
  }
}

function termVarsOf(term, out = new Set()) {
  if (term === null || term === undefined) return out;
  switch (term.kind) {
    case 'Var':
      out.add(term.name);
      return out;
    case 'Ref':
      termVarsOf(term.head, out);
      for (const segment of term.path) termVarsOf(segment, out);
      return out;
    case 'Call':
      for (const arg of term.args) termVarsOf(arg, out);
      return out;
    case 'ArrayTerm':
    case 'SetTerm':
      for (const item of term.items) termVarsOf(item, out);
      return out;
    case 'ObjectTerm':
      for (const [k, v] of term.entries) {
        termVarsOf(k, out);
        termVarsOf(v, out);
      }
      return out;
    default:
      return out;
  }
}

function preWalkAssign(term, scope) {
  const vars = patternVarsOf(term.args[0]);
  const rhsVars = termVarsOf(term.args[1]);
  const renames = [];
  for (const v of vars) {
    if (isWildcard(v.name) || isRootDocument(v.name)) continue;
    if (scope.visible(v.name) !== undefined && rhsVars.has(v.name)) renames.push(v);
  }
  walkTerm(term.args[1], scope, 'pre', preWalkBody);
  for (const v of vars) {
    if (isWildcard(v.name) || isRootDocument(v.name)) continue;
    if (renames.includes(v)) {
      const internal = freshName(v.name);
      scope.decls.set(v.name, internal);
      v.name = internal;
    } else if (!scope.decls.has(v.name)) {
      scope.decls.set(v.name, v.name);
    }
  }
}

function preWalkEvery(literal, scope) {
  walkTerm(literal.domain, scope, 'pre', preWalkBody);
  const body = scope.child();
  for (const pattern of [literal.key, literal.value]) {
    for (const v of patternVarsOf(pattern)) {
      if (!isWildcard(v.name)) body.decls.set(v.name, v.name);
    }
  }
  preWalkBody(literal.body, body);
}

function preWalkLiteral(literal, scope) {
  for (const mod of literal.with ?? []) walkTerm(mod.value, scope, 'pre', preWalkBody);
  const inner = literal.negated ? scope.child() : scope;
  switch (literal.kind) {
    case 'Expr':
      if (isAssignCall(literal.term)) preWalkAssign(literal.term, inner);
      else walkTerm(literal.term, inner, 'pre', preWalkBody);
      return;
    case 'Some':
      for (const v of literal.vars) {
        if (!isWildcard(v.name) && !isRootDocument(v.name)) inner.decls.set(v.name, v.name);
      }
      return;
    case 'SomeIn':
      walkTerm(literal.domain, inner, 'pre', preWalkBody);
      for (const pattern of [literal.key, literal.value]) {
        for (const v of patternVarsOf(pattern)) {
          if (!isWildcard(v.name)) inner.gens.add(v.name);
        }
      }
      return;
    case 'Every':
      preWalkEvery(literal, inner);
      return;
    case 'And':
      preWalkBody(literal.left, inner);
      preWalkBody(literal.right, inner);
      return;
    case 'Or':
      preWalkBody(literal.left, inner.child());
      preWalkBody(literal.right, inner.child());
      return;
    default:
      if (literal.term) walkTerm(literal.term, inner, 'pre', preWalkBody);
  }
}

function preWalkBody(body, scope) {
  for (const literal of body ?? []) preWalkLiteral(literal, scope);
}

function preWalkRule(rule, args = rule.args) {
  const scope = new Scope();
  for (const arg of args ?? []) {
    if (arg.kind === 'Var' && !isWildcard(arg.name)) scope.decls.set(arg.name, arg.name);
    else walkTerm(arg, scope, 'pre', preWalkBody);
  }
  preWalkBody(rule.body, scope);
  for (const segment of rule.ref?.path ?? []) walkTerm(segment, scope, 'pre', preWalkBody);
  walkTerm(rule.key, scope, 'pre', preWalkBody);
  walkTerm(rule.value, scope, 'pre', preWalkBody);
  if (rule.else) preWalkRule(rule.else, args);
}

/** prePassProgram(program): the beforeModules hook's rename pass over the parsed program. */
export function prePassProgram(program) {
  resetFreshCount();
  for (const module of program.modules) {
    for (const rule of module.rules) preWalkRule(rule);
  }
  preWalkBody(program.query, new Scope());
  return program;
}
