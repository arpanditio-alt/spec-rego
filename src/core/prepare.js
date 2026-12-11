// Program preparation, run before the compile stages the way OPA's own compiler prepares a
// program: two-sided composite unifications are decomposed elementwise (OPA's safety analysis
// binds `[1, x, 3] = [y, 2, 3]`; a one-pass produced/required check cannot), body literals are
// stably reordered (core/reorder.js), and a ground non-string segment of a `data` ref into a rule
// node (`data.test.p[0]`) is rewritten as `[0][0]` so the ref check reads it as the computed
// segment it is rather than a package key.

import { CODES, regoError } from './errors.js';
import { num } from './number.js';
import { checkConflicts, checkDeclarationOrder, checkRecursion, checkSafetyLike, checkShadow } from './prechecks.js';
import { defineSyntax } from './registry.js';
import { isEqCall, reorderBody } from './reorder.js';
import { refPathText } from './text.js';
import { checkTypes } from './typecheck.js';
import { ruleNodePath, segKeyOf } from './walk.js';

// OPA parses `contains` in term position as a variable (the keyword is contextual: a rule head's
// `contains` and the `contains(` builtin call are the parser core's own cases, tried first).
defineSyntax('term', 'contains', (p, tok) => ({ kind: 'Var', name: 'contains', text: tok.text }));

function builtinRef(name) {
  return { kind: 'Ref', text: name, head: { kind: 'Var', name, text: name }, path: [] };
}

function eqLiteral(a, b, like) {
  return {
    kind: 'Expr',
    text: like?.text ?? '',
    term: { kind: 'Call', text: '', fn: builtinRef('eq'), args: [a, b], target: null, infix: '=' },
    negated: false,
    with: [],
  };
}

/** The eq literals `a = b` decomposes into: arrays elementwise, ground-keyed objects by key. */
function decomposeEq(a, b, like) {
  if (a.kind === 'ArrayTerm' && b.kind === 'ArrayTerm' && a.items.length === b.items.length) {
    return a.items.flatMap((item, i) => decomposeEq(item, b.items[i], like));
  }
  if (a.kind === 'ObjectTerm' && b.kind === 'ObjectTerm') {
    const ground = (t) => t.entries.every(([k]) => k.kind === 'Scalar');
    if (ground(a) && ground(b) && a.entries.length === b.entries.length) {
      const bByKey = new Map(b.entries.map(([k, v]) => [segKeyOf(k.value), v]));
      if (a.entries.every(([k]) => bByKey.has(segKeyOf(k.value)))) {
        return a.entries.flatMap(([k, v]) => decomposeEq(v, bByKey.get(segKeyOf(k.value)), like));
      }
    }
  }
  return [eqLiteral(a, b, like)];
}

/** OPA's head-form refusals the parser lets through: a function head carrying a key is a parse
 * error, and a set, complete or function rule with rules beneath its path is a type error. */
function checkRuleHeads(program) {
  const entries = [];
  for (const mod of program.modules) {
    const pkg = mod.package.path.map((s) => s.value);
    for (const rule of mod.rules) {
      for (let r = rule; r; r = r.else) {
        if ((r.args?.length ?? 0) > 0 && r.key) {
          throw regoError(CODES.parse, 'unexpected contains keyword: a function rule cannot have a key');
        }
      }
      entries.push({ rule, path: ruleNodePath(pkg, rule) });
    }
  }
  const extendsPath = (path, prefix) => path.length > prefix.length
    && prefix.every((seg, i) => segKeyOf(seg) === segKeyOf(path[i]));
  for (const { rule, path } of entries) {
    if (rule.kind !== 'set' && rule.kind !== 'complete' && rule.kind !== 'function') continue;
    const below = entries.filter((e) => extendsPath(e.path, path));
    if (below.length === 0) continue;
    const lines = below.map((e) => `  rule ${refPathText(e.path)} at module-${e.rule.module}.rego:${e.rule.line}`);
    throw regoError(CODES.type, `rule ${refPathText(path)} conflicts with:\n${lines.join('\n')}`);
  }
}

/** Whether `term` holds a set pattern binding variables (a set term with variables in it). */
function hasSetPatternVars(term) {
  if (!term || typeof term !== 'object') return false;
  switch (term.kind) {
    case 'SetTerm': {
      const vars = new Set();
      const collect = (t) => {
        if (!t || typeof t !== 'object') return;
        if (t.kind === 'Var') vars.add(t.name);
        else if (t.kind === 'ArrayTerm' || t.kind === 'SetTerm') t.items.forEach(collect);
        else if (t.kind === 'ObjectTerm') t.entries.forEach(([k, v]) => { collect(k); collect(v); });
        else if (t.kind === 'Ref') t.path.forEach(collect);
        else if (t.kind === 'Call') t.args.forEach(collect);
      };
      term.items.forEach(collect);
      return vars.size > 0;
    }
    case 'ArrayTerm':
      return term.items.some(hasSetPatternVars);
    case 'ObjectTerm':
      return term.entries.some(([k, v]) => hasSetPatternVars(k) || hasSetPatternVars(v));
    case 'Ref':
      return term.path.some(hasSetPatternVars);
    case 'Call':
      return term.args.some(hasSetPatternVars);
    default:
      return false;
  }
}

function assignLiteral(name, term, like) {
  return {
    kind: 'Expr',
    text: like?.text ?? '',
    term: {
      kind: 'Call',
      text: '',
      fn: builtinRef('assign'),
      args: [{ kind: 'Var', name, text: name }, term],
      target: null,
      infix: ':=',
    },
    negated: false,
    with: [],
  };
}

/** `program` with every module and the query prepared in place. */
export function prepareProgram(program) {
  checkRuleHeads(program);
  checkShadow(program);
  checkConflicts(program);
  checkSafetyLike(program);
  checkDeclarationOrder(program);
  checkRecursion(program);
  checkTypes(program);
  // Rule-tree paths, for the ref-segment rewrite: every node path and every rule path.
  const nodePaths = new Set();
  const rulePaths = new Set();
  const pathId = (keys) => keys.join('/');
  for (const mod of program.modules) {
    const pkg = mod.package.path.map((s) => segKeyOf(s.value));
    for (const rule of mod.rules) {
      const keys = [...pkg, segKeyOf(rule.ref.head.name)];
      for (const seg of rule.ref.path) {
        if (seg.kind !== 'Scalar') break;
        keys.push(segKeyOf(seg.value));
      }
      for (let i = 1; i <= keys.length; i++) nodePaths.add(pathId(keys.slice(0, i)));
      rulePaths.add(pathId(keys));
    }
  }

  const rewriteRefSegs = (term) => {
    if (term.head.kind !== 'Var' || term.head.name !== 'data') return term;
    let parent = [];
    const path = term.path.map((seg) => {
      if (seg.kind === 'Scalar' && parent !== null) {
        const child = [...parent, segKeyOf(seg.value)];
        // A ground non-string segment into a rule node (`data.test.p[0]`) is read as a
        // computed segment (`[0][0]`), as OPA's type checker reads it; a package key it
        // is not, so the modules ref check must not refuse it as one.
        const rewrite = typeof seg.value !== 'string'
          && (nodePaths.has(pathId(child)) || rulePaths.has(pathId(parent)));
        parent = child;
        if (rewrite) {
          return {
            kind: 'Ref',
            text: seg.text,
            head: { kind: 'ArrayTerm', text: '', items: [seg] },
            path: [{ kind: 'Scalar', value: num('0'), text: '0' }],
          };
        }
        return seg;
      }
      if (seg.kind !== 'Scalar') parent = null;
      return transformTerm(seg);
    });
    return { ...term, path };
  };

  function transformTerm(term) {
    if (!term || typeof term !== 'object') return term;
    switch (term.kind) {
      case 'Ref':
        return rewriteRefSegs({ ...term, head: transformTerm(term.head) });
      case 'Call':
        return { ...term, fn: transformTerm(term.fn), args: term.args.map((a) => transformTerm(a)) };
      case 'ArrayTerm':
      case 'SetTerm':
        return { ...term, items: term.items.map((i) => transformTerm(i)) };
      case 'ObjectTerm':
        return { ...term, entries: term.entries.map(([k, v]) => [transformTerm(k), transformTerm(v)]) };
      case 'ArrayCompr':
      case 'SetCompr':
        return { ...term, term: transformTerm(term.term), body: transformBody(term.body) };
      case 'ObjectCompr':
        return { ...term, key: transformTerm(term.key), value: transformTerm(term.value), body: transformBody(term.body) };
      case 'Template':
        return { ...term, parts: term.parts.map((p) => (typeof p === 'string' ? p : transformTerm(p))) };
      default:
        return term;
    }
  }

  function transformLiteral(lit) {
    const withMods = (lit.with ?? []).map((m) => ({ ...m, value: transformTerm(m.value) }));
    if (lit.kind === 'Expr') return { ...lit, term: transformTerm(lit.term), with: withMods };
    if (lit.kind === 'SomeIn') {
      return {
        ...lit,
        key: lit.key ? transformTerm(lit.key) : lit.key,
        value: transformTerm(lit.value),
        domain: transformTerm(lit.domain),
        with: withMods,
      };
    }
    if (lit.kind === 'Every') {
      return {
        ...lit,
        key: lit.key ? transformTerm(lit.key) : lit.key,
        value: transformTerm(lit.value),
        domain: transformTerm(lit.domain),
        body: transformBody(lit.body),
        with: withMods,
      };
    }
    if (lit.kind === 'And' || lit.kind === 'Or') {
      return { ...lit, left: transformBody(lit.left), right: transformBody(lit.right), with: withMods };
    }
    return lit;
  }

  let prepCounter = 0;
  const freshName = () => `_$prep${prepCounter++}__`;

  function expandLiteral(lit) {
    if (lit.kind === 'Expr' && !lit.negated && (lit.with ?? []).length === 0 && isEqCall(lit.term)) {
      const [a, b] = lit.term.args;
      // A set pattern binds nothing in OPA's safety analysis: evaluate both sides as values
      // first, so a variable only the pattern would bind is reported unsafe, as OPA reports it.
      if (hasSetPatternVars(a) || hasSetPatternVars(b)) {
        const nameA = freshName();
        const nameB = freshName();
        const varOf = (name) => ({ kind: 'Var', name, text: name });
        return [
          assignLiteral(nameA, a, lit),
          assignLiteral(nameB, b, lit),
          eqLiteral(varOf(nameA), varOf(nameB), lit),
        ];
      }
      const parts = decomposeEq(a, b, lit);
      if (parts.length <= 1) return parts;
      // One written expression stays one expression: the decomposed element eqs ride inside
      // a single conjunction carrying the original text, so a query result lists the
      // expression once, as OPA does.
      return [{ kind: 'And', text: lit.text, left: parts, right: [], negated: false, with: [] }];
    }
    return [lit];
  }

  function transformBody(body) {
    return reorderBody(body.flatMap(expandLiteral).map(transformLiteral));
  }

  function transformRule(rule) {
    return {
      ...rule,
      key: rule.key ? transformTerm(rule.key) : rule.key,
      value: rule.value ? transformTerm(rule.value) : rule.value,
      ref: { ...rule.ref, path: rule.ref.path.map((s) => transformTerm(s)) },
      args: rule.args ? rule.args.map((a) => transformTerm(a)) : rule.args,
      body: transformBody(rule.body),
      else: rule.else ? transformRule(rule.else) : rule.else,
    };
  }

  for (const mod of program.modules) mod.rules = mod.rules.map(transformRule);
  program.query = transformBody(program.query);
}
