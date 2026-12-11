# L009-partial-set

Multi-value rules: `p contains x if …`.

- `src/lang/partial-set.js` registers the `set` rule entry. The value of a set rule set is the
  set of every value its rules' key terms take over every env their bodies yield, across all of
  the set's rules in tree order; equal values are one element (first spelling kept). A set rule
  set with no element is the empty set, as in OPA: a partial set is always defined.
- `src/core/ruleref.js` answers `data` refs whose ground prefix reaches a set rule set (or a
  package extent holding one) through that entry, because the evaluation core's rule dispatch
  computes a set rule set narrowly (first rule only). The walk into the set's value follows the
  program-value step rules (a set answers the key it was asked by; a variable segment iterates
  the elements; a variable segment over a scalar binds the scalar), and a ref that stops at a
  package node yields the extent with set rule sets included and the base document merged under
  it. Set values are cached per context with a recursion guard that reports OPA's recursion
  error wording. Refs whose first non-ground segment is an unbound variable over the rule tree
  stay with the ordinary Ref evaluator (virtual documents, L019).
- `src/core/eval.js` consults `ruleRefPairs` for Ref terms before the registered Ref evaluator.
  Set terms keep composite elements, and calls the core answers itself (the comparison builtins
  by OPA's total order, user functions across all definitions with their conflict error and
  default, `walk`, `object.subset`) live in `src/core/fncall.js`; complete and object rule-set
  values the dispatch reads narrowly (ground multi-segment heads, `=` composite values, object
  pairs beside ground-key children) are computed in `src/core/rulevalue.js`.
- `src/core/prepare.js` runs before the compile stages: two-sided composite unifications are
  decomposed elementwise, body literals are stably reordered so inputs are bound before use
  (`src/core/reorder.js`), a ground non-string segment of a `data` ref into a rule node is
  rewritten as a computed segment, a set pattern in an `eq` is evaluated as a value first (it
  binds nothing, as in OPA), and head forms OPA refuses (a function head with a key; rules
  beneath a set, complete or function rule) are reported with OPA's errors.
