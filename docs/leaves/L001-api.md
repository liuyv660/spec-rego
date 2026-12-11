# L001-api — the public API

`src/index.js` (and `src/modules.js`, which already imports every leaf module and needs no change).

`rego({modules, data, input, query, strict})` answers what `opa eval --format json` answers for OPA
v1.23.0: the result set as its canonical JSON text, or a thrown `RegoError` with OPA's code and message.
`data`/`input` are JSON texts so numbers keep their exact text; an undefined query is `[]`. `RegoError`
is re-exported.

## Capture (DESIGN.md "Where OPA v1.23.0 decides")

A term, or a call given no output, shows its value, `false` included, when it is the query's one
expression and nothing iterates. With more expressions, or a variable in a ref, a captured `false` fails
its row. So a single expression that is not an `=` or `:=` call and holds no variable in a ref is
evaluated directly (`evaluate`, `false` included); anything else goes through `evalBody`, and each
literal's term is re-evaluated under the final env for its expression value (`true` for a call with an
output argument and for `=`/`:=`, the return value for a call without one, the term's value otherwise).
Bindings are the query-named variables bound in the env, wildcards (`_$<n>`) and `data`/`input` left out.

The "holds a variable in a ref" check is `hasVar`/`hasIteratingRef`, walked over `childrenOf` (see
`src/parser/terms.js`): a ref iterates when its head or any path segment holds a variable, or any path
segment itself holds an iterating ref.

## Strict mode

After evaluation, if `ctx.builtinErrors` is non-empty, the first one is thrown: the whole query's answer
is the first error set aside. Non-strict mode leaves a builtin error's call undefined instead.

## Known gaps

- A call to a not-yet-implemented builtin throws `spec_rego_not_implemented`, not a builtin error, so
  the strict/non-strict set-aside path has no live builtin to exercise yet. It is exercised the moment
  a builtin leaf lands.
- OPA's empty-query error carries no code, so it cannot be compared as a `{code, message}` pair; this
  program throws `rego_parse_error` for an empty query.
- Non-object `data` is an OPA error with the filename in the message and no code; this program throws a
  defensive `InternalError`.
