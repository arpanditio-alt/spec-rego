# L021-not

Negation: `not expr`, undefined as true. The negated expression holds once exactly when it has no solution under the bindings around it; nothing it binds escapes. With the keyword imported (`future.keywords.not`, `future.keywords`, `rego.v2`), `not { … }` and `not (…)` are an explicit body / group and a declaration inside the body shadows the same name outside it.
