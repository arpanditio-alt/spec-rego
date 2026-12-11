// L026-array-compr: Array comprehensions `[t | body]`. The parser hands over the first element with `|` read;
// the body is parsed to `]`, and the node evaluates in core/compr.js.

import { assertComprTerm, comprBody, evalArrayCompr } from '../core/compr.js';
import { defineNode, defineSyntax } from '../core/registry.js';
import { parseBodyImpl } from '../parser/body.js';

function parseArrayCompr(p, first, tok) {
  assertComprTerm(p, tok, first);
  const body = comprBody(p, ']', parseBodyImpl);
  return { kind: 'ArrayCompr', text: p.text(tok), term: first, body };
}

defineSyntax('comprehension', 'array', parseArrayCompr);
defineNode('ArrayCompr', evalArrayCompr);
