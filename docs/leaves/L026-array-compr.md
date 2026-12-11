# L026-array-compr

Array comprehensions `[t | body]`: the term `t` collected once per binding of `body`, in the
order the body enumerates them.

- `src/lang/array-compr.js` registers the `array` comprehension syntax (the body is parsed to
  `]`) and the `ArrayCompr` node; evaluation lives in `src/core/compr.js`, shared with the set
  and object comprehension leaves.
- A comprehension's variables are local to it: variables declared inside (`some`, `:=`,
  `some … in`) shadow outer bindings, and variables bound around the comprehension are
  captured by value, so a body unification against a captured variable filters bindings
  rather than rebinding. Nothing the body binds leaks out.
- The term is evaluated per body binding; a term undefined for a binding contributes no
  element. The comprehension itself is always defined (an empty array when the body has no
  binding).
- Safety and declaration checks are scoped to the comprehension, in OPA's order: a variable
  the body never produces (and no outer binding captures) is `rego_unsafe_var_error`; a
  variable assigned or declared twice, referenced before its `:=`, or a `some` variable
  already bound around the comprehension is `rego_compile_error`, as is a `some` variable
  never used. A variable inside a composite ref segment (`r[[1, x]]`) is produced by the
  ref's iteration when the ref head is safe.
- The comprehension term is a term: an unparenthesised infix expression (`[a + b | …]`) and
  an empty body are parse errors. `|` is the comprehension separator; set union (L049-sets)
  re-adds it as an infix operator when it lands.
