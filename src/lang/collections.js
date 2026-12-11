// L014-collections: Array, object and set terms: `[…]`, `{k: v}`, `{a, b}`, `set()`, any value
// as a key, their elements evaluated (DESIGN.md "Leaves").
//
// The syntax handlers parse the three term forms the way the parser core does, handing a `|`
// to the comprehension syntax of L026–L028 when one is registered. Evaluation lives in
// core/collections-eval.js (`evalCollection`), as the values collections build are core
// values; this leaf registers it as the terms' node evaluator: elements evaluate left to
// right with envs threading through, an undefined element makes the whole term undefined,
// set elements of any kind are kept (deduplicated by value), and an object term's later
// entry wins a repeated key, as in OPA.

import { evalCollection } from '../core/collections-eval.js';
import { evaluate } from '../core/eval.js';
import { defineNode, defineSyntax, syntaxOf } from '../core/registry.js';

/** The comprehension term of `kind` (`array`/`object`/`set`) for `first`, or a parse failure
 * when no comprehension leaf is registered, as the parser core refuses it. */
function comprehension(p, kind, first, tok) {
  const fn = syntaxOf('comprehension', kind);
  if (fn === undefined) p.fail('comprehensions are not supported here');
  return fn(p, first, tok);
}

/** An array term `[…]` (or an array comprehension), `tok` the consumed `[`. */
function parseArrayTerm(p, tok) {
  if (p.accept(']')) return { kind: 'ArrayTerm', text: p.text(tok), items: [] };
  const first = p.parseTerm(0);
  if (p.accept('|')) return comprehension(p, 'array', first, tok);
  const items = [first];
  while (p.accept(',')) {
    if (p.accept(']')) return { kind: 'ArrayTerm', text: p.text(tok), items };
    items.push(p.parseTerm(0));
  }
  p.expect(']');
  return { kind: 'ArrayTerm', text: p.text(tok), items };
}

/** An object term `{k: v, …}`, a set term `{a, b, …}` (or their comprehensions), `tok` the
 * consumed `{`. A first term followed by `:` opens an object; otherwise the terms are a set's
 * elements. */
function parseBraceTerm(p, tok) {
  if (p.accept('}')) return { kind: 'ObjectTerm', text: p.text(tok), entries: [] };
  const first = p.parseTerm(0);
  if (p.accept(':')) {
    const firstValue = p.parseTerm(0);
    if (p.accept('|')) return comprehension(p, 'object', [first, firstValue], tok);
    const entries = [[first, firstValue]];
    while (p.accept(',')) {
      if (p.accept('}')) return { kind: 'ObjectTerm', text: p.text(tok), entries };
      const k = p.parseTerm(0);
      p.expect(':');
      entries.push([k, p.parseTerm(0)]);
    }
    p.expect('}');
    return { kind: 'ObjectTerm', text: p.text(tok), entries };
  }
  if (p.accept('|')) return comprehension(p, 'set', first, tok);
  const items = [first];
  while (p.accept(',')) {
    if (p.accept('}')) return { kind: 'SetTerm', text: p.text(tok), items };
    items.push(p.parseTerm(0));
  }
  p.expect('}');
  return { kind: 'SetTerm', text: p.text(tok), items };
}

/** The empty set term `set()`, `tok` the consumed `set` identifier. */
function parseEmptySet(p, tok) {
  p.expect('(');
  p.expect(')');
  return { kind: 'SetTerm', text: p.text(tok), items: [] };
}

const evalTerm = (term, env) => evalCollection(term, env, evaluate);

defineSyntax('term', '[', parseArrayTerm);
defineSyntax('term', '{', parseBraceTerm);
defineSyntax('term', 'set()', parseEmptySet);
defineNode('ArrayTerm', evalTerm);
defineNode('ObjectTerm', evalTerm);
defineNode('SetTerm', evalTerm);
