// L002-lexer: The lexer: every token of Rego v1, strings and raw strings with their escapes, numbers, comments
// kept aside, the newline flag. DESIGN.md "Tokens". A token is {type, value, text, start, end, line, col, nl},
// with nl true when a newline comes between it and the token before it. A text OPA cannot scan is a
// rego_parse_error (only its code is compared, so messages are free). Characters no rule takes are looked up in
// the registry's lexeme table; the scanner object a lexeme function receives is this file's Scanner, whose public
// members are peek(), next(), atEnd(), fail(message) and token(type, value, start).

import { CODES, regoError } from '../core/errors.js';
import { RegoNumber } from '../core/number.js';
import { lexemeOf } from '../core/registry.js';
import { KEYWORDS, PUNCTUATION } from '../core/syntax.js';

const TWO_CHAR = PUNCTUATION.filter((p) => p.length === 2);
const ONE_CHAR = new Set(PUNCTUATION.filter((p) => p.length === 1));
const DIGITS = /[0-9]/;
const NAME_START = /[A-Za-z_]/;
const NAME_PART = /[A-Za-z0-9_]/;
const HEX4 = /^[0-9a-fA-F]{4}/;
const SHORT_ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

class Scanner {
  constructor(text) {
    this.text = text;
    this.i = 0;
    this.line = 1;
    this.col = 1;
    this.gapNewline = false;
  }

  atEnd() {
    return this.i >= this.text.length;
  }

  /** The next code point, or '' at the end. */
  peek() {
    if (this.atEnd()) return '';
    return String.fromCodePoint(this.text.codePointAt(this.i));
  }

  /** The code point `n` ahead, or '' past the end. */
  peekAt(n) {
    let j = this.i;
    let c = '';
    for (let k = 0; k <= n; k++) {
      if (j >= this.text.length) return '';
      c = String.fromCodePoint(this.text.codePointAt(j));
      j += c.length;
    }
    return c;
  }

  /** Consumes and returns the next code point. */
  next() {
    const c = this.peek();
    if (c === '') return '';
    this.i += c.length;
    if (c === '\n') {
      this.line += 1;
      this.col = 1;
    } else {
      this.col += 1;
    }
    return c;
  }

  fail(message) {
    throw regoError(CODES.parse, `${message} at line ${this.line}, column ${this.col}`);
  }

  /** A token of `type` and `value` starting at `start` ({i, line, col, nl}), ending here. */
  token(type, value, start) {
    return {
      type,
      value,
      text: this.text.slice(start.i, this.i),
      start: start.i,
      end: this.i,
      line: start.line,
      col: start.col,
      nl: start.nl,
    };
  }

  mark() {
    return { i: this.i, line: this.line, col: this.col, nl: this.gapNewline };
  }

  skipGap(comments) {
    for (;;) {
      const c = this.peek();
      if (c === ' ' || c === '\t' || c === '\r') {
        this.next();
      } else if (c === '\n') {
        this.gapNewline = true;
        this.next();
      } else if (c === '#') {
        const start = this.mark();
        while (!this.atEnd() && this.peek() !== '\n') this.next();
        comments.push({ text: this.text.slice(start.i, this.i), line: start.line, col: start.col });
      } else {
        return;
      }
    }
  }

  readName() {
    let out = '';
    while (NAME_PART.test(this.peek())) out += this.next();
    return out;
  }

  readNumber() {
    const start = this.i;
    if (this.peek() === '0') {
      this.next();
    } else {
      while (DIGITS.test(this.peek())) this.next();
    }
    if (this.peek() === '.' && DIGITS.test(this.peekAt(1))) {
      this.next();
      while (DIGITS.test(this.peek())) this.next();
    }
    if (this.peek() === 'e' || this.peek() === 'E') {
      const save = { i: this.i, line: this.line, col: this.col };
      this.next();
      if (this.peek() === '+' || this.peek() === '-') this.next();
      if (!DIGITS.test(this.peek())) {
        this.i = save.i;
        this.line = save.line;
        this.col = save.col;
      } else {
        while (DIGITS.test(this.peek())) this.next();
      }
    }
    const text = this.text.slice(start, this.i);
    const after = this.peek();
    if (after !== '' && (NAME_PART.test(after) || (after === '.' && DIGITS.test(this.peekAt(1))))) {
      this.fail(`invalid number ${text}`);
    }
    return new RegoNumber(text);
  }

  readHex4() {
    const digits = this.text.slice(this.i, this.i + 4);
    if (!HEX4.test(digits)) this.fail('invalid \\u escape');
    this.i += 4;
    this.col += 4;
    return parseInt(digits, 16);
  }

  readEscape() {
    const c = this.next();
    if (SHORT_ESCAPES[c] !== undefined) return SHORT_ESCAPES[c];
    if (c === 'u') {
      const first = this.readHex4();
      if (first >= 0xd800 && first <= 0xdbff && this.peek() === '\\' && this.text[this.i + 1] === 'u') {
        const save = { i: this.i, line: this.line, col: this.col };
        this.next();
        this.next();
        const second = this.readHex4();
        if (second >= 0xdc00 && second <= 0xdfff) {
          return String.fromCodePoint(0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00));
        }
        this.i = save.i;
        this.line = save.line;
        this.col = save.col;
      }
      if (first >= 0xd800 && first <= 0xdfff) return '�';
      return String.fromCodePoint(first);
    }
    this.fail(`invalid escape \\${c}`);
    return '';
  }

  readString() {
    this.next();
    let out = '';
    for (;;) {
      if (this.atEnd()) this.fail('unterminated string');
      const c = this.peek();
      if (c === '"') {
        this.next();
        return out;
      }
      if (c === '\n' || c < ' ') this.fail('control character in string');
      if (c === '\\') {
        this.next();
        out += this.readEscape();
      } else {
        out += this.next();
      }
    }
  }

  readRawString() {
    this.next();
    let out = '';
    for (;;) {
      if (this.atEnd()) this.fail('unterminated raw string');
      const c = this.next();
      if (c === '`') return out;
      out += c;
    }
  }

  readPunct() {
    const two = this.text.slice(this.i, this.i + 2);
    if (TWO_CHAR.includes(two)) {
      this.next();
      this.next();
      return two;
    }
    const c = this.peek();
    if (ONE_CHAR.has(c)) {
      this.next();
      return c;
    }
    return null;
  }
}

// tokenize(text): the tokens of `text`, ending with one `eof` token, and its comments: {tokens, comments}; a text OPA
// cannot scan is a rego_parse_error.
export function tokenize(text) {
  const scanner = new Scanner(text);
  const tokens = [];
  const comments = [];
  for (;;) {
    scanner.skipGap(comments);
    const start = scanner.mark();
    scanner.gapNewline = false;
    if (scanner.atEnd()) {
      tokens.push(scanner.token('eof', null, start));
      return { tokens, comments };
    }
    const c = scanner.peek();
    let token;
    if (c === '"') {
      token = scanner.token('string', scanner.readString(), start);
    } else if (c === '`') {
      token = scanner.token('string', scanner.readRawString(), start);
    } else if (DIGITS.test(c)) {
      token = scanner.token('number', scanner.readNumber(), start);
    } else if (NAME_START.test(c)) {
      const name = scanner.readName();
      token = scanner.token(KEYWORDS.includes(name) ? 'keyword' : 'ident', name, start);
    } else {
      const punct = scanner.readPunct();
      if (punct !== null) {
        token = scanner.token('punct', punct, start);
      } else {
        const lex = lexemeOf(c);
        if (lex === undefined) scanner.fail(`unexpected character ${c}`);
        token = lex(scanner);
      }
    }
    tokens.push(token);
  }
}
