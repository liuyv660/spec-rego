# L003-parser — the parser

`src/parser/parser.js` (the `Parser` class, `parseModule`, `parseQuery`), `src/parser/terms.js`
(precedence climbing, operands, refs and calls, `childrenOf`), `src/parser/rules.js` (rules and else
chains).

## Shape

A module is `package <ref>`, imports, rules. A rule is `[default] <ref>[(<args>)] [contains <term> |
:= <term> | = <term>] [if] [{ <body> } | <literal>] [else ...]...`. Body literals are separated by `;`
or a newline (`nl` flag); query literals need no separator, but a query may not end in `;`. `=`/`:=`
after a term build the `Call` of `eq`/`assign`. `with` modifiers follow a literal. `and`/`or` only in a
module that enables them (`import rego.v2`, `import future.keywords.and`/`.or`). Keywords after `.` are
field names. Each `_` is renamed to its own `_$<n>` (counting from 1).

Terms are read by precedence climbing over `INFIX` (loosest first: `in` 10, relations 20, `|` 30, `&`
40, `+ -` 50, `* / %` 60; `TERM_POWER` 70), all left-associative. `-` before a number belongs to the
number; `-` before a name is `minus(0, <ref>)`. `(term)` holds a term only. An infix `-` continues on
the next line, while `[` and `(` there start a new literal (ref suffixes never cross a newline). `k, v
in xs`: where a comma may follow a term not inside a list, the core hands the term and comma to the
infix `in` entry, which reads `v in xs` or resets to its mark and answers null. `set()` is spotted as
three tokens; its term entry is L014's, so `set()` is a parse error until then, as are `[`/`{` terms.

## Else (probed against OPA v1.23.0)

An `else` may only follow a rule, or an else, that has an `if` (a body): `p := 1 else := 2`,
`p := 1 else = 2`, `p = 1 else := 2`, `p contains 1 else := 2`, and `p := 1 if { true } else := 2
else := 3` are all parse errors, while `p := 1 if { true } else := 2` and
`p := 1 if { true } else := 2 if { false } else := 3` parse. An else's `if` comes after its value, so
`else if { ... } := 2` is a parse error ("unexpected assign token" in OPA). `default ... contains ...`
is a parse error ("illegal default rule (must have a value)").

## Known gaps

- `[`, `{`, template, and `set()` terms are parse errors until their leaves land (L014, L025).
- `not`/`some`/`every` literals fail when unregistered (L021-not, L022-some, L025-every);
  `with` is parsed but its node is L029-with-docs's.
