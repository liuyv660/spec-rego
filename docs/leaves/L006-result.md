# L006-result — the canonical result

`src/result.js`: `jsonOf(value)` and `resultSet(rows)`.

`jsonOf` is the canonical JSON text: object keys in code point order (`compareStrings`), numbers as
their exact text, sets as arrays in `compare()` order, non-string object keys written as the JSON text
of the key (`{"1":"x","true":"y"}`). `resultSet` sorts rows by canonical text and omits `bindings`
when empty. A non-Rego value (a plain JS number, `undefined`) is an `InternalError`, never silent
garbage.

Rows are `{"bindings": {...}, "expressions": [{"text":..., "value":...}]}`; locations are stripped
(OPA's `--format=json` carries them, this program's text does not).
