// Comprehension evaluation shared by L026/L027/L028 (registered from their lang leaves): the body runs under
// an env holding only the captured outer bindings, and the term is collected once per body binding. Scope
// analysis (captured variables, unsafe and declaration errors) lives in compr-safety.js.

import { analyze, checkDeclarations } from './compr-safety.js';
import { Env } from './env.js';
import { CODES, regoError } from './errors.js';
import { evalBody, evaluate } from './eval.js';
import { arrayOf, equal, keyOf, objectOf, setOf } from './value.js';

/** The comprehension body to `close`: OPA's grammar holds at least one expression. */
export function comprBody(p, close, parseBodyImpl) {
  if (p.at(close)) p.fail(`unexpected ${JSON.stringify(close)} token`);
  return parseBodyImpl(p, close);
}

function tokenAfter(p, tok) {
  const idx = p.tokens.indexOf(tok);
  return idx >= 0 ? p.tokens[idx + 1] : undefined;
}

/** The start token of an object comprehension's value term (the token after its `:`). */
export function comprValueStart(p, openTok) {
  const start = p.tokens.indexOf(openTok);
  let depth = 0;
  for (let i = start + 1; i < p.tokens.length; i++) {
    const v = p.tokens[i].value;
    if (v === '[' || v === '{' || v === '(') depth++;
    else if (v === ']' || v === '}' || v === ')') depth--;
    else if (v === ':' && depth === 0) return p.tokens[i + 1];
  }
  return undefined;
}

/** A comprehension's term is a term: an unparenthesised infix expression is OPA's parse error. */
export function assertComprTerm(p, openTok, term, startTok) {
  if (term.kind === 'Call' && term.infix != null) {
    const first = startTok ?? tokenAfter(p, openTok);
    if (first?.value !== '(') p.fail('unexpected infix expression in comprehension term');
  }
}

function envKeeping(env, keep) {
  const kept = [];
  const seen = new Set();
  for (let f = env.frame; f !== null; f = f.next) {
    if (keep.has(f.name) && !seen.has(f.name)) {
      seen.add(f.name);
      kept.push(f);
    }
  }
  let frame = null;
  for (let i = kept.length - 1; i >= 0; i--) frame = { name: kept[i].name, value: kept[i].value, next: frame };
  return new Env(env.ctx, frame);
}

function comprEnv(node, env) {
  const outer = new Set(env.names());
  const tree = env.ctx.program?.tree;
  checkDeclarations(node, outer, tree);
  const { unsafe, declared } = analyze(node, outer, tree);
  if (unsafe !== undefined) throw regoError(CODES.unsafeVar, `var ${unsafe} is unsafe`);
  return envKeeping(env, new Set([...outer].filter((v) => !declared.has(v))));
}

function* comprValues(node, env) {
  const inner = comprEnv(node, env);
  for (const e of evalBody(node.body, inner)) {
    if (node.kind === 'ObjectCompr') {
      for (const [k, e1] of evaluate(node.key, e)) {
        for (const [v] of evaluate(node.value, e1)) yield [k, v];
      }
    } else {
      for (const [v] of evaluate(node.term, e)) yield v;
    }
  }
}

/** The `[value, env]` pairs of an array comprehension: one array, the body's bindings in order. */
export function* evalArrayCompr(node, env) {
  yield [arrayOf([...comprValues(node, env)]), env];
}

/** The `[value, env]` pairs of a set comprehension: one set of the body's values. */
export function* evalSetCompr(node, env) {
  yield [setOf([...comprValues(node, env)]), env];
}

/** The `[value, env]` pairs of an object comprehension; a key bound to two values is OPA's conflict error. */
export function* evalObjectCompr(node, env) {
  const pairs = [];
  const seen = new Map();
  for (const [k, v] of comprValues(node, env)) {
    const id = keyOf(k);
    if (seen.has(id) && !equal(seen.get(id), v)) {
      throw regoError(CODES.evalConflict, 'object keys must be unique');
    }
    seen.set(id, v);
    pairs.push([k, v]);
  }
  yield [objectOf(pairs), env];
}
