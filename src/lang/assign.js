// L012-assign: `:=` in bodies and queries: local declaration, shadowing in nested bodies
// (a composite left side is L013-unify's). The `assign` special matches the right side's
// values against the left side; the `locals` stage (assign/locals.js) renames shadowed
// declarations apart before evaluation, and its beforeModules hook (assign/prepass.js)
// renames the self-referencing shadowing assigns the modules stage would otherwise misread.

import { defineSpecial, defineStage } from '../core/registry.js';
import { rewriteLocals } from './assign/locals.js';
import { prePassProgram } from './assign/prepass.js';

/**
 * evalAssign(ctx, args, env): the right side's values matched against the left side, each
 * match continuing the body with the left side's variables bound. A left side that is a
 * plain variable always matches.
 */
function evalAssign(ctx, args, env) {
  const values = ctx.evalTerm(args[1], env);
  const out = [];
  for (const value of values) {
    for (const next of ctx.matchVar(args[0], value, env)) {
      out.push(...ctx.continueBody(next));
    }
  }
  return out;
}

defineSpecial('assign', evalAssign);

rewriteLocals.beforeModules = prePassProgram;
defineStage('locals', rewriteLocals);
