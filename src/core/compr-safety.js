// Comprehension scope analysis for L026/L027/L028: which variables a comprehension captures from around it,
// which it binds itself, and OPA's unsafe/declaration errors scoped to its body. Each term and literal
// reports the variables it needs already bound (`need`) and the ones it binds (`binds`).

import { catalogueEntry } from './catalogue.js';
import { CODES, regoError } from './errors.js';
import { isNumber, keyOf } from './value.js';

const ROOTS = new Set(['data', 'input']);
const named = (v) => !ROOTS.has(v) && !v.startsWith('$') && v !== '_';

const empty = () => ({ need: [], binds: new Set() });
const merge = (a, b) => ({ need: [...a.need, ...b.need], binds: new Set([...a.binds, ...b.binds]) });

/** The variables a pattern term binds: variables in value positions of arrays, sets and objects. */
function patternBinds(term, out = new Set()) {
  if (!term || typeof term !== 'object') return out;
  if (term.kind === 'Var') out.add(term.name);
  else if (term.kind === 'Ref' && term.head.kind === 'Var' && term.path.length === 0) out.add(term.head.name);
  else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') term.items.forEach((t) => patternBinds(t, out));
  else if (term.kind === 'ObjectTerm') term.entries.forEach(([, v]) => patternBinds(v, out));
  return out;
}

function arityOf(term, tree) {
  const entry = term.target?.kind === 'builtin' ? catalogueEntry(term.target.name) : undefined;
  if (entry) return entry.arity;
  if (term.target?.kind !== 'function' || !tree) return undefined;
  let node = tree;
  for (const seg of term.target.path) node = node?.children.get(isNumber(seg) ? `n:${seg.text}` : keyOf(seg));
  const rs = node?.rules;
  return rs?.rules[0]?.args?.length ?? rs?.default?.args?.length;
}

// A ref segment under a safe head binds the variables its composite parts name (iteration matches them).
function segmentBinds(seg, bound, tree) {
  if (!seg || typeof seg !== 'object') return empty();
  if (seg.kind === 'Var') return { need: [], binds: new Set([seg.name]) };
  if (seg.kind === 'ArrayTerm' || seg.kind === 'SetTerm') {
    return seg.items.map((t) => segmentBinds(t, bound, tree)).reduce(merge, empty());
  }
  if (seg.kind === 'ObjectTerm') {
    return seg.entries.flatMap(([k, v]) => [segmentBinds(k, bound, tree), segmentBinds(v, bound, tree)]).reduce(merge, empty());
  }
  return termNeeds(seg, bound, tree);
}

function refNeeds(term, bound, tree) {
  const head = term.head;
  let acc;
  let safe;
  if (head.kind === 'Var') {
    safe = ROOTS.has(head.name) || bound.has(head.name);
    acc = safe ? empty() : { need: named(head.name) ? [head.name] : [], binds: new Set() };
  } else {
    acc = termNeeds(head, bound, tree);
    safe = true;
  }
  for (const seg of term.path) acc = merge(acc, safe ? segmentBinds(seg, bound, tree) : termNeeds(seg, bound, tree));
  return acc;
}

function eqNeeds(term, bound, tree) {
  const [a, b] = term.args;
  const ra = termNeeds(a, bound, tree);
  const rb = termNeeds(b, bound, tree);
  const binds = new Set([...bound, ...ra.binds, ...rb.binds]);
  const pa = patternBinds(a);
  const pb = patternBinds(b);
  const groundable = (need, pat) => need.every((v) => binds.has(v) || pat.has(v));
  if (groundable(rb.need, pa)) pa.forEach((v) => binds.add(v));
  if (groundable(ra.need, pb)) pb.forEach((v) => binds.add(v));
  return { need: [...ra.need, ...rb.need], binds };
}

function callNeeds(term, bound, tree) {
  const name = term.target?.kind === 'builtin' ? term.target.name : null;
  if (name === 'assign') {
    const rhs = termNeeds(term.args[1], bound, tree);
    return { need: rhs.need, binds: new Set([...rhs.binds, ...patternBinds(term.args[0])]) };
  }
  if (name === 'eq') return eqNeeds(term, bound, tree);
  let acc = term.args.map((a) => termNeeds(a, bound, tree)).reduce(merge, empty());
  const arity = arityOf(term, tree);
  if (arity !== undefined && term.args.length === arity + 1) {
    acc = merge(acc, { need: [], binds: patternBinds(term.args[arity]) });
  }
  return acc;
}

function termNeeds(term, bound, tree) {
  if (!term || typeof term !== 'object') return empty();
  switch (term.kind) {
    case 'Var':
      return { need: named(term.name) ? [term.name] : [], binds: new Set() };
    case 'Ref':
      return refNeeds(term, bound, tree);
    case 'Call':
      return callNeeds(term, bound, tree);
    case 'ArrayTerm':
    case 'SetTerm':
      return term.items.map((t) => termNeeds(t, bound, tree)).reduce(merge, empty());
    case 'ObjectTerm':
      return term.entries.flatMap(([k, v]) => [termNeeds(k, bound, tree), termNeeds(v, bound, tree)]).reduce(merge, empty());
    case 'ArrayCompr':
    case 'SetCompr':
    case 'ObjectCompr': {
      const inner = analyze(term, new Set(), tree);
      return { need: inner.captured, binds: new Set() };
    }
    case 'Template':
      return term.parts.filter((p) => typeof p !== 'string').map((p) => termNeeds(p, bound, tree)).reduce(merge, empty());
    default:
      return empty();
  }
}

function literalNeeds(lit, bound, tree) {
  let acc = (lit.with ?? []).map((m) => termNeeds(m.value, bound, tree)).reduce(merge, empty());
  if (lit.negated) {
    if (lit.kind !== 'Expr') return acc;
    const inner = termNeeds(lit.term, bound, tree);
    const leaked = [...inner.binds].filter((v) => !bound.has(v));
    return { need: [...acc.need, ...inner.need, ...leaked], binds: acc.binds };
  }
  switch (lit.kind) {
    case 'Expr':
      return merge(acc, termNeeds(lit.term, bound, tree));
    case 'SomeIn': {
      const dom = termNeeds(lit.domain, bound, tree);
      const binds = new Set([...dom.binds, ...patternBinds(lit.value)]);
      if (lit.key) patternBinds(lit.key).forEach((v) => binds.add(v));
      return { need: [...acc.need, ...dom.need], binds };
    }
    case 'Every': {
      const dom = termNeeds(lit.domain, bound, tree);
      const innerBound = new Set([...bound, ...dom.binds, ...patternBinds(lit.value)]);
      if (lit.key) patternBinds(lit.key).forEach((v) => innerBound.add(v));
      const inner = bodyNeeds(lit.body, innerBound, tree);
      const need = inner.need.filter((v) => !innerBound.has(v));
      return { need: [...acc.need, ...dom.need, ...need], binds: acc.binds };
    }
    case 'And':
    case 'Or': {
      const left = bodyNeeds(lit.left, bound, tree);
      const right = bodyNeeds(lit.right, bound, tree);
      const binds = new Set([...acc.binds, ...left.binds, ...right.binds]);
      return { need: [...acc.need, ...left.need, ...right.need], binds };
    }
    default:
      return acc;
  }
}

function bodyNeeds(body, bound, tree) {
  const produced = new Set(bound);
  const need = [];
  for (const lit of body) {
    const r = literalNeeds(lit, produced, tree);
    need.push(...r.need);
    r.binds.forEach((v) => produced.add(v));
  }
  return { need, binds: produced };
}

function declaredIn(body) {
  const out = new Set();
  for (const lit of body) {
    if (lit.kind === 'Some') lit.vars.forEach((v) => out.add(v.name));
    else if (lit.kind === 'SomeIn') {
      patternBinds(lit.value).forEach((v) => out.add(v));
      if (lit.key) patternBinds(lit.key).forEach((v) => out.add(v));
    } else if (lit.kind === 'Expr' && lit.term.kind === 'Call' && lit.term.target?.name === 'assign') {
      patternBinds(lit.term.args[0]).forEach((v) => out.add(v));
    }
  }
  return out;
}

/** {captured, unsafe, declared}: what the comprehension needs from around it, the first variable it can
 * never bind (OPA's unsafe error), and the variables declared inside it. */
export function analyze(node, outerBound, tree) {
  const declared = declaredIn(node.body);
  const bound = new Set([...outerBound].filter((v) => !declared.has(v)));
  const body = bodyNeeds(node.body, bound, tree);
  const produced = new Set([...bound, ...body.binds]);
  const termNeed = (node.kind === 'ObjectCompr' ? [node.key, node.value] : [node.term])
    .map((t) => termNeeds(t, produced, tree)).reduce(merge, empty());
  const need = [...body.need, ...termNeed.need];
  const unsafe = need.find((v) => named(v) && !produced.has(v));
  const captured = need.filter((v) => named(v) && !produced.has(v) && !declared.has(v));
  return { captured, unsafe, declared };
}

// Declaration checks (OPA's checkDeclarations, scoped to the comprehension).

function refsOf(term, tree, out = []) {
  if (!term || typeof term !== 'object') return out;
  switch (term.kind) {
    case 'Var':
      if (named(term.name)) out.push(term.name);
      break;
    case 'Ref':
      refsOf(term.head, tree, out);
      term.path.forEach((seg) => refsOf(seg, tree, out));
      break;
    case 'Call':
      term.args.forEach((a) => refsOf(a, tree, out));
      break;
    case 'ArrayTerm':
    case 'SetTerm':
      term.items.forEach((t) => refsOf(t, tree, out));
      break;
    case 'ObjectTerm':
      term.entries.forEach(([k, v]) => { refsOf(k, tree, out); refsOf(v, tree, out); });
      break;
    case 'ArrayCompr':
    case 'SetCompr':
    case 'ObjectCompr':
      out.push(...analyze(term, new Set(), tree).captured);
      break;
    case 'Template':
      term.parts.filter((p) => typeof p !== 'string').forEach((p) => refsOf(p, tree, out));
      break;
    default:
      break;
  }
  return out;
}

function literalRefs(lit, tree) {
  const out = (lit.with ?? []).flatMap((m) => refsOf(m.value, tree));
  if (lit.kind === 'Expr') {
    const isAssign = lit.term.kind === 'Call' && lit.term.target?.name === 'assign';
    out.push(...refsOf(isAssign ? lit.term.args[1] : lit.term, tree));
  } else if (lit.kind === 'SomeIn' || lit.kind === 'Every') {
    out.push(...refsOf(lit.domain, tree));
  }
  return out;
}

const compileFail = (message) => { throw regoError(CODES.compile, message); };

function checkSome(lit, st, outer) {
  for (const v of lit.vars) {
    if (st.assigned.has(v.name)) compileFail(`var ${v.name} assigned above`);
    if (st.declared.has(v.name) || outer.has(v.name)) compileFail(`var ${v.name} declared above`);
    st.declared.add(v.name);
    st.someVars.push(v.name);
  }
}

function checkSomeIn(lit, st) {
  const vars = patternBinds(lit.value);
  if (lit.key) patternBinds(lit.key).forEach((v) => vars.add(v));
  for (const name of vars) {
    if (st.assigned.has(name)) compileFail(`var ${name} assigned above`);
    if (st.declared.has(name)) compileFail(`var ${name} declared above`);
    st.declared.add(name);
  }
}

function checkAssign(lit, st, tree) {
  const vars = patternBinds(lit.term.args[0]);
  const rhs = refsOf(lit.term.args[1], tree);
  for (const name of vars) {
    if (st.referenced.has(name) || rhs.includes(name)) compileFail(`var ${name} referenced above`);
    if (st.declared.has(name)) compileFail(`var ${name} declared above`);
    if (st.assigned.has(name)) compileFail(`var ${name} assigned above`);
  }
  vars.forEach((v) => st.assigned.add(v));
}

function checkBodyDecls(body, st, outer, tree) {
  for (const lit of body) {
    if (lit.kind === 'Some') checkSome(lit, st, outer);
    else if (lit.kind === 'SomeIn') checkSomeIn(lit, st);
    else if (lit.kind === 'Expr' && lit.term.kind === 'Call' && lit.term.target?.name === 'assign') checkAssign(lit, st, tree);
    else if (lit.kind === 'Every') checkBodyDecls(lit.body, st, new Set([...outer, ...st.assigned, ...st.declared]), tree);
    else if (lit.kind === 'And' || lit.kind === 'Or') {
      checkBodyDecls(lit.left, st, outer, tree);
      checkBodyDecls(lit.right, st, outer, tree);
    }
    literalRefs(lit, tree).forEach((v) => st.referenced.add(v));
  }
}

/** OPA's declaration errors for a comprehension body, in body order; throws the first. */
export function checkDeclarations(node, outerBound, tree) {
  const st = { assigned: new Set(), declared: new Set(), referenced: new Set(), someVars: [] };
  checkBodyDecls(node.body, st, outerBound, tree);
  if (st.someVars.length === 0) return;
  const used = new Set(st.referenced);
  (node.kind === 'ObjectCompr' ? [node.key, node.value] : [node.term])
    .flatMap((t) => refsOf(t, tree)).forEach((v) => used.add(v));
  for (const name of st.someVars) {
    if (!used.has(name)) compileFail(`declared var ${name} unused`);
  }
}
