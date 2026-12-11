# L005-eval — the evaluator

`src/eval/eval.js` (node evaluators, calls, `dataAt`) and `src/eval/eval/ref.js` (ref walking, the
store/value Get rules, extents and merges).

## Nodes

`Scalar`/`Var`/`Ref`/`Call`/`Expr` are registered as `node` entries; `matchVar` as the `Var` match.
A special gets the call itself and yields envs (the call's value is `true` wherever it holds). A
builtin `{fn}` is `fn(values, {name, ctx})`, a `{relation}` is iterated; with one argument more than
the catalogue's arity, the last is an output, matched against the result via `match()` (the call's
value is then `true`). A function goes to the `function` rule entry's `call(ruleSet, args, env)`, its
output argument matched alike. Arity mismatch throws `rego_type_error` "`<name>: arity mismatch`"
(dotted path for functions). A call with no static target and a static fn ref throws `rego_type_error`
"undefined function `<name>`" (the evaluator approximation; L035-type-check owns the compile-time case,
including when the call is never reached). A non-static fn ref throws not-implemented for
L019-virtual-docs. Rule entries are called as `entry.value ?? entry` / `entry.lookup ?? entry` /
`entry.call ?? entry`, so a stub function throws its own leaf's not-implemented message.

## Builtin errors

A builtin error (`eval_type_error`/`eval_builtin_error`) is caught in the Call evaluator: non-strict
it makes the call undefined and the error is set aside in `ctx.builtinErrors`; strict mode (L001)
throws the first one set aside. Any other `RegoError` code (e.g. `spec_rego_not_implemented`) propagates
immediately.

## Ref walking

Tree walk first, then the base document with the store rules; rule values are walked with OPA Get
rules. "Ground" means no unbound variable under the current env (`isGroundUnder`, over `childrenOf`:
`data`/`input` are roots, not variables; a bound var is ground). A ground segment looks up the tree
child or the base document; any other segment takes the node's extent and walks on in it. An object
rule set asked for one ground key answers that key alone via its `lookup` entry (a key the rule set
leaves undefined is looked for among the node's children, then base data); the looked-up value is
merged with base data at that key. A function rule set referenced as a value throws `rego_type_error`
"function data.<path> used as reference, not called".

Store rules (probed against OPA v1.23.0): an array index is a number of integer value written with no
exponent (`1.0` and `-0` index, `1e0` does not); a string indexes a base array iff it is a number text
(optional leading `+`, no exponent) with integer value, in range (`"1"`, `"01"`, `"+1"`, `"1.00"`,
`"2.0"` work; `"1e0"`, `"1.5"`, `" 1"`, `"-1"` do not); a number finds the object key of its text (`1`
finds `"1"`, `1.0` does not); boolean/null keys find nothing. Input uses Value Get, not the store
rules (`input.a[1]` over `{"a":{"1":"x"}}` is undefined; `input.a["1"]` over `{"a":[10,20]}` is
undefined).

## Extent and merge fallbacks (until L019-virtual-docs/L020-base-virtual land)

When the hooks are stubs, the extent of a rule-free subtree is the base document at its path merged
with its children's extents (a non-object base wins; an empty package is `{}`), and a rule set's value
is merged with the base document at its path by `mergeValues` (objects merge recursively, otherwise
the rule value wins). A node holding rules goes through the hooks, so those cases still fail until
their leaves land. `dataAt(path, env)` is the ground data path walk, exported for later leaves (the
rule evaluators will use it).

## Known gaps

- Rule evaluation needs L007-complete, L008-default, L009-partial-set, L010-partial-object, and
  L011-functions (rule sets throw their leaf's not-implemented); a package extent over rules needs
  L007-complete + L019-virtual-docs.
- `=`/`:=` need L013-unify/L012-assign; `in`/`some`/`not`/`with`/comprehensions need L023-in,
  L022-some, L021-not, L029-with-docs, L026-array-compr/L027-set-compr/L028-object-compr; every
  builtin needs its own leaf (arithmetic is L038-arith).
- The merge-hook behaviour for the lookup path is a deferred question for L020.
