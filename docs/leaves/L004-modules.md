# L004-modules — the modules stage

`src/compiler/modules.js`: the compile stage `modules`, the rule-tree helpers `treeNodeAt`, `childKey`,
`newNode`, `childOf`, and the name/call resolution.

## The tree

`compileProgram(modules, query)` builds `{modules, query, tree}`; the tree's root is `data` (key `null`,
path `[]`), children keyed "as written" (numbers by text, in a `Map` in file-name order, so
`module-10.rego` comes before `module-2.rego`). A package with no rules is still a node (`data.test`
over `package test` alone is `{}`). Rule sets group by path, kind from the first rule (`complete`/
`set`/`object`/`ref`/`function`); `default` rules sit in the rule set's `default` field.

## Resolution (two passes)

Names first, then call targets against the complete tree; the query is resolved with `targets: true`
and no package names. Same-package rule names in bodies become refs to `data.<package>.<name>`; a name
a body assigns (`:=` targets and `some` vars, collected first) is never resolved to a rule. Call
targets resolve builtin-by-catalogue first, else a function in the tree, else `null` (a function may
be named like a builtin; the builtin wins on call resolution).

## Errors

Compile errors are raised only where OPA's exact message is known — a wrong invented message risks
false positives on near-twin programs that must compile. Known: shadowed `data`/`input` rule heads
raise `rego_compile_error` "rules must not shadow data/input (use a different rule name)", collected
for all offending rules in file-name order and thrown as one `RegoError` via `compileErrors`.

## Deferred questions

- A rule at the same path as base data (`p := 6` over `{"test":{"p":5}}`, `p := {"b": 2}` over
  `{"test":{"p":{"a":1,"b":9}}}`, `p := [3]` over `{"test":{"p":[1,2]}}`) is a `rego_compile_error`
  "conflicting rule for data path test/p found" in OPA. The check needs the base data, so it cannot
  live in this compile-time stage; its ownership (L004 vs L034 vs L020) is open. It is unreachable in
  G01 (rule-free modules).
