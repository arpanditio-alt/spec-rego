# L014-collections

Array, object and set terms: `[…]`, `{k: v}`, `{a, b}`, `set()`, any value as a key, their
elements evaluated.

- `src/lang/collections.js` registers the three term syntaxes the way the parser core does
  (a `|` is handed to the comprehension syntax of L026–L028 when registered) and registers
  `evalCollection` as the terms' node evaluator.
- Evaluation (`src/core/collections-eval.js`) threads envs through the elements left to
  right; an element with no value makes the whole term undefined. Set elements of any kind
  are kept, deduplicated by value. An object term folds its ground-key entries first (a
  later ground entry wins a repeated key), then inserts computed-key entries in order,
  overwriting any ground entry with the same key, as OPA builds the object.
- Matching destructures array patterns elementwise and object patterns by key, with the
  same key set on both sides (OPA object unification is exact, not a subset); a variable
  key iterates the object's keys, each key used once. A set pattern binds nothing: it is
  evaluated as a value and compared, as in OPA. Duplicate ground keys in a pattern fold
  (the later entry wins) before matching.
- Refs index into collections and rule values with composite segments (`data.s[[1, 2]]`,
  `x[i][j]`), and partial sets of composite elements answer lookup and iteration. A ref
  that statically cannot resolve into a ground collection or a rule value of known type
  (an out-of-bounds or float array index, a missing object key, a set segment whose type
  cannot be an element) is `undefined ref: <ref>` as `rego_type_error`, and `=`/`==`
  between known disjoint composite kinds is `match error`.
- Pattern safety (`src/core/pattern-safety.js`): a composite pattern binds its variables
  only when the other side decomposes against it (arrays of equal length, objects with
  identical ground key sets, recursively), or when the other side is a ref or call whose
  value the pattern matches, or a variable already produced by another literal. Object
  key variables and set element variables are never bound by a pattern. A variable no
  literal produces is `var X is unsafe`.
- Comparison literals (`<`, `<=`, `>`, `>=`, `==`, `!=`) answer through the total order
  over composite operands; with an output argument the call holds whenever the output
  matched, even when the boolean is false. A builtin error inside an element (such as
  `1 / 0` in `[1 / 0]`) makes the term undefined when not strict.
