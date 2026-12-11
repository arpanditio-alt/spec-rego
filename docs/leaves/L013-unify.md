# L013-unify

Unification `=` and destructuring `:=`: unbound variables on either side, arrays and
objects as patterns, refs and calls on either side.

## What lands

- `src/lang/unify.js` — the `eq` special and the array/object match entries, delegating
  to the two-sided unify in `src/core/unify.js`: a variable binds, a pattern
  destructures, a ref or call on either side is evaluated and matched, composite
  patterns unify elementwise, object patterns match exact key sets with each key used
  once, and a set pattern binds nothing (evaluated as a value and compared, as OPA
  does). `:=` destructures through the same match.
- `src/core/prepare.js` — composite unifications decompose elementwise for safety, the
  decomposed parts ride in one conjunction so a query result lists the written
  expression once; bodies reorder stably so a literal runs after its producers
  (`x = y; y = 1` binds both); a ground non-string segment of a `data` ref into a rule
  node (`data.test.p[0]`, `data.test.p[true]`) is rewritten as a computed segment so
  the ref check reads it as OPA's type checker does.
- `src/core/pattern-produced.js` — object pattern entries with variable keys pair with
  the entries left over after ground keys match, so their values are produced for
  safety exactly as unification binds them.
- `src/core/ruleref.js` — a complete rule set under a ref head (`a.b.c.p := 1`) is
  answered by the core fallback, so refs into it unify against its value.
- `src/core/eval.js` — a `with` data replacement records its path, so rule-ref reads
  below it answer from the replaced document alone when unification reads them.
- `src/core/typecheck.js` — `=`/`==` between two known types that cannot hold one
  value (disjoint kinds, closed objects with different key sets, tuples of different
  length) is OPA's `match error`.

## Verified against OPA v1.23.0

- L013 public examples: 127/127 exact records.
- Unify fuzz (91 cases: two-sided patterns, refs/calls both sides, variable keys, set
  patterns, conflicts, unsafe shapes, query-side unify): 88/91; the 3 remaining
  belong to L026 comprehensions and the L044/L046 builtins.
- Public-pool Delta over the landed parents (L014+L012): Delta exactly
  `[L013-unify]`, 0 regressions over 2,172 cases; L014 stays 159/159.
- Team-model regression (59 cases): every L013-relevant case passes; failures are the
  L070 builtins and L026 comprehensions, which are not in this tree.
- Leaf tests 10/10; campaign gate (ESLint, dependency-cruiser, jscpd) clean.
