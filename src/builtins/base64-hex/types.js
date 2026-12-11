// L070-base64-hex: the `types` compile stage for this leaf's eight builtins (see base64-hex.js).

import { catalogueEntry } from '../../core/catalogue.js';
import { CODES, compileErrors } from '../../core/errors.js';
import { defineStage } from '../../core/registry.js';
import { isNumber, keyOf, typeName } from '../../core/value.js';

//
// OPA's type checker refuses a call whose argument's type is known on its face to miss the
// declaration: a composite literal, a comprehension, a variable an earlier literal bound to a
// known kind, a data ref of a complete rule of known kind, and an output argument whose known
// kind is not the result kind. The modules stage already refuses scalar evidence for every
// builtin; this stage adds the rest for the eight builtins above only, so the general type
// checker (L035) remains its own leaf. Evidence is a single kind (string, number, boolean,
// null, array, object, set) or none; a call with no evidence on an argument is left to run.

const L070_BUILTINS = new Set([
  'base64.encode', 'base64.decode', 'base64.is_valid',
  'base64url.encode', 'base64url.encode_no_pad', 'base64url.decode',
  'hex.encode', 'hex.decode',
]);

/** The kind set of a catalogue type, or null when it is not a closed set of kinds. */
function kindSetOf(t) {
  const out = new Set();
  const stack = [t];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === null || cur === undefined) return null;
    if (cur.kind === 'any') {
      if (!cur.of || cur.of.length === 0) return null;
      stack.push(...cur.of);
    } else {
      out.add(cur.kind);
    }
  }
  return out;
}

/** The single result kind of the builtin `name`, or null. */
function resultKindOf(name) {
  const ks = kindSetOf(catalogueEntry(name)?.decl.result);
  return ks !== null && ks.size === 1 ? [...ks][0] : null;
}

const segKey = (v) => (isNumber(v) ? `n:${v.text}` : keyOf(v));

const nodeAt = (tree, path) => path.reduce((node, seg) => node?.children.get(segKey(seg)), tree);

/** The evidence kind of a rule value term on its face (no variable evidence), or null. */
function faceKind(term) {
  if (!term || typeof term !== 'object') return null;
  switch (term.kind) {
    case 'Scalar': return typeName(term.value);
    case 'ArrayTerm':
    case 'ArrayCompr': return 'array';
    case 'ObjectTerm':
    case 'ObjectCompr': return 'object';
    case 'SetTerm':
    case 'SetCompr': return 'set';
    case 'Template': return 'string';
    case 'Call': return term.target?.kind === 'builtin' ? resultKindOf(term.target.name) : null;
    default: return null;
  }
}

/** The evidence kind of the rule set at `path`: every rule's value kind, when they agree. */
function ruleSetKind(tree, path) {
  const rs = nodeAt(tree, path)?.rules;
  if (rs === undefined || rs === null) return null;
  let kind = null;
  const rules = rs.default ? [...rs.rules, rs.default] : rs.rules;
  for (const rule of rules) {
    const k = rule.value === null ? 'boolean' : faceKind(rule.value);
    if (k === null) return null;
    if (kind === null) kind = k;
    else if (kind !== k) return null;
  }
  return kind;
}

/** The evidence kind of `term` under the variable kinds `env` holds, or null. */
function evidenceKind(term, env, tree) {
  if (!term || typeof term !== 'object') return null;
  if (term.kind === 'Var') return env.get(term.name) ?? null;
  if (term.kind === 'Call' && term.target?.kind === 'function') return ruleSetKind(tree, term.target.path);
  if (term.kind === 'Ref' && term.head.kind === 'Var' && term.head.name === 'data'
    && term.path.every((s) => s.kind === 'Scalar')) {
    return ruleSetKind(tree, term.path.map((s) => s.value));
  }
  return faceKind(term);
}

/** Binds the variables of `pattern` to the kinds `term` shows, element by element where it can. */
function bindPattern(pattern, term, env, tree) {
  if (!pattern || !term || typeof pattern !== 'object' || typeof term !== 'object') return;
  if (pattern.kind === 'Var') {
    const k = evidenceKind(term, env, tree);
    if (k !== null) env.set(pattern.name, k);
    return;
  }
  if (pattern.kind === 'ArrayTerm' && term.kind === 'ArrayTerm' && pattern.items.length === term.items.length) {
    pattern.items.forEach((p, i) => bindPattern(p, term.items[i], env, tree));
  } else if (pattern.kind === 'ObjectTerm' && term.kind === 'ObjectTerm') {
    for (const [pk, pv] of pattern.entries) {
      const hit = term.entries.find(([k]) => k.kind === 'Scalar' && pk.kind === 'Scalar' && keyOf(k.value) === keyOf(pk.value));
      if (hit) bindPattern(pv, hit[1], env, tree);
    }
  }
}

/** The one kind every term of `terms` shows, or null. */
function uniformKind(terms, env, tree) {
  let kind = null;
  for (const t of terms) {
    const k = evidenceKind(t, env, tree);
    if (k === null) return null;
    if (kind === null) kind = k;
    else if (kind !== k) return null;
  }
  return kind;
}

/** The key and value kinds a `some x in domain` / `every` over `domain` binds, where known. */
function elementKinds(domain, env, tree) {
  if (!domain || typeof domain !== 'object') return { key: null, value: null };
  if (domain.kind === 'ArrayTerm') return { key: 'number', value: uniformKind(domain.items, env, tree) };
  if (domain.kind === 'SetTerm') {
    const k = uniformKind(domain.items, env, tree);
    return { key: k, value: k };
  }
  if (domain.kind === 'ObjectTerm') {
    return {
      key: uniformKind(domain.entries.map((e) => e[0]), env, tree),
      value: uniformKind(domain.entries.map((e) => e[1]), env, tree),
    };
  }
  if (domain.kind === 'Scalar' && typeof domain.value === 'string') return { key: 'number', value: 'string' };
  return { key: null, value: null };
}

function bindIterationVars(lit, env, tree) {
  const { key, value } = elementKinds(lit.domain, env, tree);
  if (lit.key?.kind === 'Var' && key !== null) env.set(lit.key.name, key);
  if (lit.value?.kind === 'Var' && value !== null) env.set(lit.value.name, value);
}

/** The type error of one call of this leaf's builtins, on the evidence `env` holds, or none. */
function checkL070Call(node, env, tree, errors) {
  const { name } = node.target;
  const entry = catalogueEntry(name);
  if (entry === undefined) return;
  const want = kindSetOf(entry.decl.args[0]);
  const ev = node.args.length > 0 ? evidenceKind(node.args[0], env, tree) : null;
  if (want !== null && ev !== null && !want.has(ev)) {
    errors.push({ code: CODES.type, message: `${name}: invalid argument(s)` });
    return;
  }
  if (node.args.length === entry.arity + 1) {
    const outEv = evidenceKind(node.args[entry.arity], env, tree);
    const result = resultKindOf(name);
    if (outEv !== null && result !== null && outEv !== result) {
      errors.push({ code: CODES.type, message: `${name}: invalid argument(s)` });
    }
  }
}

function checkTermTypes(term, env, tree, errors) {
  if (!term || typeof term !== 'object') return;
  switch (term.kind) {
    case 'Call': {
      for (const a of term.args) checkTermTypes(a, env, tree, errors);
      checkTermTypes(term.fn, env, tree, errors);
      if (term.target?.kind === 'builtin' && L070_BUILTINS.has(term.target.name)) {
        checkL070Call(term, env, tree, errors);
      }
      break;
    }
    case 'Ref': {
      checkTermTypes(term.head, env, tree, errors);
      for (const s of term.path) checkTermTypes(s, env, tree, errors);
      break;
    }
    case 'ArrayTerm':
    case 'SetTerm': {
      for (const item of term.items) checkTermTypes(item, env, tree, errors);
      break;
    }
    case 'ObjectTerm': {
      for (const [k, v] of term.entries) {
        checkTermTypes(k, env, tree, errors);
        checkTermTypes(v, env, tree, errors);
      }
      break;
    }
    case 'ArrayCompr':
    case 'SetCompr':
    case 'ObjectCompr':
    case 'Template':
      checkNestedTypes(term, env, tree, errors);
      break;
    default:
      break;
  }
}

/** The checks inside a comprehension (its body under a copied env) or a template's parts. */
function checkNestedTypes(term, env, tree, errors) {
  if (term.kind === 'Template') {
    for (const part of term.parts) if (typeof part !== 'string') checkTermTypes(part, env, tree, errors);
    return;
  }
  const inner = new Map(env);
  checkBodyTypes(term.body, inner, tree, errors);
  if (term.kind === 'ObjectCompr') {
    checkTermTypes(term.key, inner, tree, errors);
    checkTermTypes(term.value, inner, tree, errors);
  } else {
    checkTermTypes(term.term, inner, tree, errors);
  }
}

/** The variable kinds `lit` binds for the literals after it, added to `env`. */
function bindLiteral(lit, env, tree) {
  if (lit.kind === 'Expr' && lit.term.kind === 'Call' && lit.term.target?.kind === 'builtin') {
    const { name } = lit.term.target;
    const args = lit.term.args;
    if (name === 'assign' && args.length === 2) {
      bindPattern(args[0], args[1], env, tree);
      return;
    }
    if (name === 'eq' && args.length === 2) {
      bindPattern(args[0], args[1], env, tree);
      bindPattern(args[1], args[0], env, tree);
      return;
    }
    const entry = catalogueEntry(name);
    if (entry !== undefined && args.length === entry.arity + 1 && args[entry.arity].kind === 'Var') {
      const k = resultKindOf(name);
      if (k !== null) env.set(args[entry.arity].name, k);
    }
    return;
  }
  if (lit.kind === 'SomeIn') bindIterationVars(lit, env, tree);
  if (lit.kind === 'Some') for (const v of lit.vars) env.delete(v.name);
}

function checkBodyTypes(body, env, tree, errors) {
  for (const lit of body) {
    switch (lit.kind) {
      case 'Expr':
        checkTermTypes(lit.term, env, tree, errors);
        break;
      case 'SomeIn':
        checkTermTypes(lit.domain, env, tree, errors);
        break;
      case 'Every': {
        checkTermTypes(lit.domain, env, tree, errors);
        const inner = new Map(env);
        bindIterationVars(lit, inner, tree);
        checkBodyTypes(lit.body, inner, tree, errors);
        break;
      }
      case 'And':
      case 'Or':
        checkBodyTypes(lit.left, env, tree, errors);
        checkBodyTypes(lit.right, env, tree, errors);
        break;
      default:
        break;
    }
    for (const m of lit.with ?? []) checkTermTypes(m.value, env, tree, errors);
    bindLiteral(lit, env, tree);
  }
}

function checkRuleTypes(rule, tree, errors) {
  const env = new Map();
  checkBodyTypes(rule.body, env, tree, errors);
  for (const s of rule.ref.path) checkTermTypes(s, env, tree, errors);
  if (rule.key) checkTermTypes(rule.key, env, tree, errors);
  if (rule.value) checkTermTypes(rule.value, env, tree, errors);
  if (rule.else) checkRuleTypes(rule.else, tree, errors);
}

defineStage('types', (program) => {
  const errors = [];
  for (const mod of program.modules) for (const rule of mod.rules) checkRuleTypes(rule, program.tree, errors);
  checkBodyTypes(program.query, new Map(), program.tree, errors);
  if (errors.length > 0) throw compileErrors(errors);
});

