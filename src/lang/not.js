// L021-not: Negation: `not expr`, undefined as true (DESIGN.md "Leaves"). The negated
// expression holds once, exactly when it has no solution under the bindings around it:
// a false or undefined expression makes it hold, a true or defined one makes it fail,
// and nothing it binds escapes. What OPA takes out of the expression is evaluated
// outside first (core/negation.js, which stands in front of the core's answer for a
// negated call); in a module importing the keyword (`future.keywords.not`, all of
// `future.keywords`, `rego.v2`) all of it is evaluated inside instead, so an undefined
// part makes the negation hold. A standalone `not { … }` / `not (…)` in such a module
// is an explicit body / group, read by the logic-ops leaf through the `logic` table's
// `not` entry; without the import the braces or parentheses keep their plain reading
// as a set, object or parenthesised term.

import '../core/negation.js';
import { evalLiteral } from '../core/eval.js';
import { defineNode, defineSyntax, syntaxOf } from '../core/registry.js';
import { ASSIGN, UNIFY } from '../core/syntax.js';
import { makeBuiltinRef, tryCommaIn } from '../parser/expr.js';

let freshCount = 0;

// Variables a literal declares: an assignment's pattern, a `some`'s names, a
// `some … in`'s key and value patterns.
function declaredVars(literal, out = []) {
  const fromPattern = (term) => {
    if (!term || typeof term !== 'object') return;
    if (term.kind === 'Var') out.push(term.name);
    else if (term.kind === 'ArrayTerm') term.items.forEach(fromPattern);
    else if (term.kind === 'ObjectTerm') term.entries.forEach(([, value]) => fromPattern(value));
  };
  if (literal.kind === 'Some') literal.vars.forEach(fromPattern);
  else if (literal.kind === 'SomeIn') { fromPattern(literal.key); fromPattern(literal.value); }
  else if (literal.kind === 'Expr' && literal.term.kind === 'Call' && literal.term.infix === ':=') {
    fromPattern(literal.term.args[0]);
  }
  return out;
}

function renameVars(node, renamed) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((item) => renameVars(item, renamed)); return; }
  if (node.kind === 'Var' && renamed.has(node.name)) node.name = renamed.get(node.name);
  for (const [field, value] of Object.entries(node)) {
    if (node.kind === 'Call' && field === 'fn') continue;
    renameVars(value, renamed);
  }
}

// A declaration inside an explicit `not { … }` body shadows the same name outside it
// (OPA's rewrite of locals); rename it and its uses in the body so the declarations
// stage, which runs before the logic-ops rename, does not refuse it as referenced above.
function shadowExplicitBody(node) {
  if (node?.kind !== 'And' || node.negated !== true || node.explicitBody !== true) return node;
  const renamed = new Map();
  for (const literal of node.left) {
    for (const name of declaredVars(literal)) {
      if (!name.startsWith('_') && !renamed.has(name)) renamed.set(name, `__l021_${freshCount++}__`);
    }
  }
  if (renamed.size > 0) renameVars(node.left, renamed);
  return node;
}

// The literal at the `not` token the parser core already consumed.
function parseNot(p, token) {
  if (p.at('{') || p.at('(')) {
    const logicNot = syntaxOf('logic', 'not');
    if (logicNot !== undefined) return shadowExplicitBody(logicNot(p, null, token));
  }
  let term = tryCommaIn(p, p.parseTerm(0));
  if (p.at('=') || p.at(':=')) {
    const op = p.next();
    term = {
      kind: 'Call',
      text: p.text(token),
      fn: makeBuiltinRef(op.value === ':=' ? ASSIGN : UNIFY),
      args: [term, p.parseTerm(0)],
      target: null,
      infix: op.value,
    };
  }
  return { kind: 'Expr', text: p.text(token), term, negated: true, with: [] };
}

defineSyntax('literal', 'not', parseNot);

// The envs under which a negated literal holds, for the node table; evaluation goes
// through evalLiteral, where core/negation.js intercepts the `Not` kind.
function* evalNot(literal, env) {
  const inner = { ...literal, negated: false };
  const solutions = evalLiteral(inner, env)[Symbol.iterator]();
  const found = !solutions.next().done;
  solutions.return?.();
  if (!found) yield env;
}

defineNode('Not', evalNot);
