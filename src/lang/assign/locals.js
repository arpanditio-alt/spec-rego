// The `locals` compile stage of L012-assign (DESIGN.md "Compile stages"): each local declared
// by `:=` or `some` that would shadow a name already visible in an enclosing scope is renamed
// apart, so the evaluator's name-keyed env binds the inner declaration instead of
// equal-checking it against the outer binding. A first declaration keeps its source name, so
// query bindings keep the names OPA prints. The stage also carries OPA's scope checks for
// `some`/`every` declarations: redeclaring one in the same scope is `var X declared above`,
// and one never referenced in its scope is `declared var X unused`.

import { Scope, resetErrors, throwIfErrors } from './scope.js';

export { Scope, freshName, resetFreshCount } from './scope.js';

export const isRootDocument = (name) => name === 'data' || name === 'input';
export const isWildcard = (name) => name === '_' || name.includes('$');

/** The source name of a variable the beforeModules pass already renamed apart, or null. */
export function preRenamedSource(name) {
  if (!name.includes('$') || name.startsWith('_$')) return null;
  return name.slice(0, name.lastIndexOf('$'));
}

export function isAssignCall(term) {
  return term.kind === 'Call' && (term.infix === ':=' || term.target?.name === 'assign');
}

function walkVar(term, scope, mode) {
  if (isWildcard(term.name) || isRootDocument(term.name)) return;
  term.name = scope.reference(term.name, mode === 'full');
}

function walkRef(term, scope, mode, bodyWalker) {
  if (term.head.kind === 'Var') {
    if (!isWildcard(term.head.name) && !isRootDocument(term.head.name)) {
      term.head.name = scope.reference(term.head.name, mode === 'full');
    }
  } else {
    walkTerm(term.head, scope, mode, bodyWalker);
  }
  for (const segment of term.path) walkTerm(segment, scope, mode, bodyWalker);
}

function walkCompr(term, scope, mode, bodyWalker) {
  const inner = scope.child();
  bodyWalker(term.body, inner, mode);
  walkTerm(term.term, inner, mode, bodyWalker);
  walkTerm(term.key, inner, mode, bodyWalker);
  walkTerm(term.value, inner, mode, bodyWalker);
  if (mode === 'full') inner.close();
}

export function walkTerm(term, scope, mode, bodyWalker) {
  if (term === null || term === undefined) return;
  switch (term.kind) {
    case 'Var':
      walkVar(term, scope, mode);
      return;
    case 'Ref':
      walkRef(term, scope, mode, bodyWalker);
      return;
    case 'Call':
      for (const arg of term.args) walkTerm(arg, scope, mode, bodyWalker);
      return;
    case 'ArrayTerm':
    case 'SetTerm':
      for (const item of term.items) walkTerm(item, scope, mode, bodyWalker);
      return;
    case 'ObjectTerm':
      for (const [k, v] of term.entries) {
        walkTerm(k, scope, mode, bodyWalker);
        walkTerm(v, scope, mode, bodyWalker);
      }
      return;
    case 'ArrayCompr':
    case 'SetCompr':
    case 'ObjectCompr':
      walkCompr(term, scope, mode, bodyWalker);
      return;
    default:
      return;
  }
}

/** Declares the variables of an assign pattern, renaming each apart when it shadows. */
function declarePattern(pattern, scope, memo, checked) {
  if (pattern === null || pattern === undefined) return;
  switch (pattern.kind) {
    case 'Var': {
      const source = preRenamedSource(pattern.name);
      if (source !== null) {
        scope.decls.set(source, pattern.name);
        if (checked) scope.checked.push({ source, internal: pattern.name, used: false });
        memo.set(pattern.name, pattern.name);
        return;
      }
      if (isWildcard(pattern.name) || isRootDocument(pattern.name)) return;
      if (!memo.has(pattern.name)) {
        if (checked) memo.set(pattern.name, scope.declareChecked(pattern.name));
        else {
          scope.checkAssign(pattern.name);
          memo.set(pattern.name, scope.declare(pattern.name));
        }
      }
      pattern.name = memo.get(pattern.name);
      return;
    }
    case 'ArrayTerm':
      for (const item of pattern.items) declarePattern(item, scope, memo, checked);
      return;
    case 'ObjectTerm':
      for (const [k, v] of pattern.entries) {
        declarePattern(k, scope, memo, checked);
        declarePattern(v, scope, memo, checked);
      }
      return;
    case 'SetTerm':
      for (const item of pattern.items) walkTerm(item, scope, 'full', walkBody);
      return;
    default:
      walkTerm(pattern, scope, 'full', walkBody);
  }
}

/** Declares a pattern's variables in `scope` (some-in binds by matching, shadowing outer names). */
function generatePattern(pattern, scope) {
  if (pattern === null || pattern === undefined) return;
  switch (pattern.kind) {
    case 'Var': {
      const source = preRenamedSource(pattern.name);
      if (source !== null) {
        scope.decls.set(source, pattern.name);
        return;
      }
      if (!isWildcard(pattern.name) && !isRootDocument(pattern.name)) {
        pattern.name = scope.declareGenerated(pattern.name);
      }
      return;
    }
    case 'ArrayTerm':
    case 'SetTerm':
      for (const item of pattern.items) generatePattern(item, scope);
      return;
    case 'ObjectTerm':
      for (const [k, v] of pattern.entries) {
        generatePattern(k, scope);
        generatePattern(v, scope);
      }
      return;
    default:
      walkTerm(pattern, scope, 'full', walkBody);
  }
}

function walkAssign(term, scope) {
  walkTerm(term.args[1], scope, 'full', walkBody);
  declarePattern(term.args[0], scope, new Map(), false);
}

function walkSome(literal, scope) {
  for (const v of literal.vars) {
    const source = preRenamedSource(v.name);
    if (source !== null) {
      scope.decls.set(source, v.name);
      scope.checked.push({ source, internal: v.name, used: false });
    } else if (!isWildcard(v.name) && !isRootDocument(v.name)) {
      v.name = scope.declareChecked(v.name);
    }
  }
}

function walkEvery(literal, scope) {
  walkTerm(literal.domain, scope, 'full', walkBody);
  const body = scope.child();
  if (literal.key) declarePattern(literal.key, body, new Map(), true);
  declarePattern(literal.value, body, new Map(), true);
  walkBody(literal.body, body);
  body.close();
}

function walkLiteral(literal, scope) {
  for (const mod of literal.with ?? []) walkTerm(mod.value, scope, 'full', walkBody);
  const inner = literal.negated ? scope.child() : scope;
  switch (literal.kind) {
    case 'Expr':
      if (isAssignCall(literal.term)) walkAssign(literal.term, inner);
      else walkTerm(literal.term, inner, 'full', walkBody);
      return;
    case 'Some':
      walkSome(literal, inner);
      return;
    case 'SomeIn':
      walkTerm(literal.domain, inner, 'full', walkBody);
      if (literal.key) generatePattern(literal.key, inner);
      generatePattern(literal.value, inner);
      return;
    case 'Every':
      walkEvery(literal, inner);
      return;
    case 'And':
      walkBody(literal.left, inner);
      walkBody(literal.right, inner);
      return;
    case 'Or':
      walkBody(literal.left, inner.child());
      walkBody(literal.right, inner.child());
      return;
    default:
      if (literal.term) walkTerm(literal.term, inner, 'full', walkBody);
  }
}

export function walkBody(body, scope) {
  for (const literal of body ?? []) walkLiteral(literal, scope);
}

function walkRule(rule, args = rule.args) {
  const scope = new Scope();
  for (const arg of args ?? []) {
    if (arg.kind === 'Var' && !isWildcard(arg.name)) scope.decls.set(arg.name, arg.name);
    else walkTerm(arg, scope, 'full', walkBody);
  }
  walkBody(rule.body, scope);
  for (const segment of rule.ref?.path ?? []) walkTerm(segment, scope, 'full', walkBody);
  walkTerm(rule.key, scope, 'full', walkBody);
  walkTerm(rule.value, scope, 'full', walkBody);
  scope.close();
  if (rule.else) walkRule(rule.else, args);
}

/** rewriteLocals(program): the `locals` stage: each declared local renamed apart, source names kept for messages. */
export function rewriteLocals(program) {
  resetErrors();
  for (const module of program.modules) {
    for (const rule of module.rules) walkRule(rule);
  }
  const queryScope = new Scope();
  walkBody(program.query, queryScope);
  queryScope.close();
  throwIfErrors();
  return program;
}
