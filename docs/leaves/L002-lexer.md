# L002-lexer — the tokenizer

`src/lexer/lexer.js`: `tokenize(text)` returns `{tokens, comments}`.

A token is `{type, value, text, start, end, line, col, nl}`. Types are `punct`, `keyword`, `ident`,
`number`, `string`, `template`, `eof`. Keywords are `as contains default else every false if import in
not null package some true with` (`and`/`or` are idents). Punctuation is longest-first
(`:= == != <= >= = < > + - * / % & | {} [] ().,;:`). Numbers are `RegoNumber`s with their exact text
(`01` is no number, `1e` and `1a` fail). Strings `"..."` take the escapes `\" \\ \/ \b \f \n \r \t
\uXXXX`, combine surrogate pairs, and turn a lone surrogate into U+FFFD; a control character or an
unterminated string fails. Raw strings `` `...` `` allow newlines. Comments `#` to end of line are kept
as `{text, line, col}`. Whitespace is space, tab, CR, LF. Only a `\n` in the gap sets the `nl` flag.
Line and column are 1-based, in code points.

Unknown characters go to the registry `lexeme` table (`$` is L036's) and otherwise are `rego_parse_error`.
The `Scanner` class is exposed to future lexeme functions with `peek()`, `next()`, `atEnd()`,
`fail(message)`, `token(type, value, start)`, `mark()`, plus `peekAt(n)`, `skipGap`, and the `read*`
readers.
