# L012-assign

`:=` in bodies and queries: local declaration, shadowing in nested bodies (a composite left
side is L013-unify's).

- `src/lang/assign.js` registers the `assign` special (the right side's values matched
  against the left side) and the `locals` compile stage. The stage renames each local
  declared by `:=` or `some` apart when it would shadow a name already visible in an
  enclosing scope, so the evaluator's name-keyed env binds the inner declaration instead of
  equal-checking it against the outer binding. A first declaration keeps its source name,
  so query bindings print the names OPA prints. Rule arguments are visible in the rule's
  scope; head key/value terms and ref path segments resolve against the body's final
  mapping; `every` key/value variables are declared in the every body's scope; variables
  generated inside a negated literal stay in that literal's scope.
- A `beforeModules` hook (called from `src/core/compile.js` before the stages) renames
  just the shadowing assigns whose right side mentions the assigned name (`x := x + 1` in
  a nested body, the right side's `x` the outer declaration), which the modules stage's
  declaration check would otherwise misread as a reference above the assign. The locals
  stage proper then respects those renames.
- The stage also carries OPA's scope checks for `some`/`every` declarations: redeclaring
  one in the same scope (by `some`, by `:=`, or by an `every` variable) is
  `var X declared above`, and one never referenced in its scope is
  `declared var X unused`; shadowing in a nested scope is legal, and a shadowed outer
  declaration that no reference reaches is unused. Declaration errors the modules stage
  already raises (assigned above, referenced above) keep their precedence.
- `src/core/compile.js` runs the hook above before `core/prepare.js` (L014-collections'
  preparation, carried here so the pipeline is identical whether or not L014 has landed),
  and the preparation's declaration-order and pattern-safety checks are scope-aware in the
  same way: an `every` body's declarations shadow outer uses legally, a local used as a
  ref head counts as used, and an assign's pattern variables are binders, not uses.
