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
