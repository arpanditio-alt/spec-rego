// The compile pipeline (DESIGN.md "Compile stages"): a program, {modules, query, tree}, goes through each stage of
// STAGES in order. A stage is the registry's `stage` entry of that name; a stage no landed leaf has registered is
// skipped, so the seed compiles with the stages its landed leaves bring and no other. A stage reads the program and
// may rewrite it in place (the rule tree, resolved names, reordered bodies); a stage that finds errors throws one
// RegoError holding all it found, in OPA's order, and the stages after it never run, as OPA's compiler stops at the
// first stage that fails. Before the stages, the locals stage's `beforeModules` hook (L012-assign) renames the
// shadowing assigns the modules stage's declaration check would otherwise misread, and core/prepare.js prepares
// the program as OPA's compiler does.

import { prepareProgram } from './prepare.js';
import { STAGES, stageOf } from './registry.js';

export { STAGES };

/** The program of the parsed `modules` (Module nodes, in the order given) and `query` (a body), compiled. */
export function compileProgram(modules, query) {
  const program = { modules, query, tree: null };
  stageOf('locals')?.beforeModules?.(program);
  prepareProgram(program);
  for (const name of STAGES) {
    const stage = stageOf(name);
    if (stage !== undefined) stage(program);
  }
  return program;
}
