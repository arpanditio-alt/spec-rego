// The scope chain of L012-assign's locals stage: each scope records the locals it declares
// (source name to internal name), the variables it generates, and its checked `some`/`every`
// declarations with OPA's declared-above and declared-var-unused errors.

import { CODES, compileErrors } from '../../core/errors.js';

let freshCount = 0;
let declaredAboveErrors = [];
let unusedErrors = [];

export function resetFreshCount() {
  freshCount = 0;
}

/** A fresh internal name for a declaration of `name`. */
export function freshName(name) {
  return `${name}$${(freshCount += 1)}`;
}

export class Scope {
  constructor(parent = null) {
    this.parent = parent;
    this.decls = new Map();
    this.gens = new Set();
    this.checked = [];
  }

  child() {
    return new Scope(this);
  }

  /** The internal name `name` resolves to in this scope chain, or undefined when not visible. */
  visible(name) {
    for (let s = this; s !== null; s = s.parent) {
      if (s.decls.has(name)) return s.decls.get(name);
      if (s.gens.has(name)) return name;
    }
    return undefined;
  }

  /** Marks the checked declaration `internal` resolves to, when it is one, as used. */
  markUsed(internal) {
    for (let s = this; s !== null; s = s.parent) {
      const entry = s.checked.find((c) => c.internal === internal);
      if (entry !== undefined) {
        entry.used = true;
        return;
      }
    }
  }

  /** Declares `name` in this scope and returns its internal name. */
  declare(name) {
    const internal = this.visible(name) === undefined ? name : freshName(name);
    this.decls.set(name, internal);
    return internal;
  }

  /** Declares a `some`/`every` variable: redeclaring one in the same scope is OPA's declared-above error. */
  declareChecked(name) {
    if (this.checked.some((c) => c.source === name)) {
      declaredAboveErrors.push({ code: CODES.compile, message: `var ${name} declared above` });
    }
    const internal = this.declare(name);
    this.checked.push({ source: name, internal, used: false });
    return internal;
  }

  /** Errors when an assign declares `name` over a `some`/`every` declaration of this same scope. */
  checkAssign(name) {
    if (this.checked.some((c) => c.source === name)) {
      declaredAboveErrors.push({ code: CODES.compile, message: `var ${name} declared above` });
    }
  }

  /** Records this scope's unused `some`/`every` declarations as OPA's declared-var-unused errors. */
  close() {
    for (const entry of this.checked) {
      if (!entry.used) {
        unusedErrors.push({ code: CODES.compile, message: `declared var ${entry.source} unused` });
      }
    }
  }

  /** Declares a `some ... in` variable: it binds by matching in this scope, shadowing any
   * enclosing declaration of the same name (same-scope redeclaration is the prechecks' refusal). */
  declareGenerated(name) {
    const internal = this.visible(name) === undefined ? name : freshName(name);
    this.decls.set(name, internal);
    return internal;
  }

  /** Resolves a reference to `name`, generating it in this scope when it is new. */
  reference(name, markUsed) {
    const internal = this.visible(name);
    if (internal !== undefined) {
      if (markUsed) this.markUsed(internal);
      return internal;
    }
    this.gens.add(name);
    return name;
  }
}

export function throwIfErrors() {
  if (declaredAboveErrors.length > 0) throw compileErrors(declaredAboveErrors);
  if (unusedErrors.length > 0) throw compileErrors(unusedErrors);
}

export function resetErrors() {
  declaredAboveErrors = [];
  unusedErrors = [];
}
