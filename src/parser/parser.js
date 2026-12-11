// L003-parser: The parser core: modules (package, imports, every rule head form, `default`, `else` chains),
// bodies and their separators, terms and the operator precedence, refs, calls, `=` and `:=`, `with`, keywords as
// ref segments, parse errors. DESIGN.md "The parser" and "The AST". The parser object `p` is this file's Parser:
// peek, next, at, accept, expect, fail, parseTerm, parseLiteral, parseBody, parseRef, text, mark, reset. The term
// and rule readers live in terms.js; every other construct's parse function comes from the registry, under the leaf
// that owns the construct; with no entry the text is a rego_parse_error (only its code is compared).

import { CODES, regoError } from '../core/errors.js';
import { tokenize } from '../lexer/lexer.js';
import { syntaxOf } from '../core/registry.js';
import { tokenKey } from '../core/syntax.js';
import { parseRef, parseTerm } from './terms.js';
import { parseRule } from './rules.js';

class Parser {
  constructor(text, tokens, isQuery) {
    this.source = text;
    this.tokens = tokens;
    this.i = 0;
    this.isQuery = isQuery;
    this.logic = [];
    this.wildcards = 0;
  }

  peek(n = 0) {
    return this.tokens[Math.min(this.i + n, this.tokens.length - 1)];
  }

  next() {
    const tok = this.tokens[this.i];
    if (this.i < this.tokens.length - 1) this.i += 1;
    return tok;
  }

  at(key) {
    return tokenKey(this.peek()) === key;
  }

  accept(key) {
    if (!this.at(key)) return null;
    return this.next();
  }

  expect(key) {
    const tok = this.accept(key);
    if (tok === null) this.fail(`expected ${key}`);
    return tok;
  }

  fail(message) {
    throw regoError(CODES.parse, message);
  }

  mark() {
    return this.i;
  }

  reset(mark) {
    this.i = mark;
  }

  /** The source text from token `from` to the last consumed token. */
  text(from) {
    const first = this.tokens[from];
    const last = this.tokens[Math.max(this.i - 1, from)];
    return this.source.slice(first.start, last.end);
  }

  wildcard() {
    this.wildcards += 1;
    return `_$${this.wildcards}`;
  }

  parseTerm(minPower = 0, allowCommaIn = false) {
    return parseTerm(this, minPower, allowCommaIn);
  }

  parseRef(head, start) {
    return parseRef(this, head, start);
  }

  parseHeadRef(head, start) {
    const path = [];
    for (;;) {
      const tok = this.peek();
      if (tok.type === 'punct' && tok.value === '.' && tok.nl === false) {
        this.next();
        const seg = this.peek();
        if (seg.type !== 'ident' && seg.type !== 'keyword') this.fail('expected a field name after .');
        this.next();
        path.push({ kind: 'Scalar', text: seg.text, value: seg.value });
      } else if (tok.type === 'punct' && tok.value === '[' && tok.nl === false) {
        this.next();
        path.push(this.parseTerm(0, false));
        this.expect(']');
      } else {
        break;
      }
    }
    return { kind: 'Ref', text: this.text(start), head, path };
  }

  parsePackage() {
    const start = this.mark();
    const first = this.peek();
    if (first.type !== 'ident') this.fail('expected a package name');
    this.next();
    const head = { kind: 'Var', text: first.text, name: first.value };
    const ref = this.parseHeadRef(head, start);
    const path = [{ kind: 'Scalar', text: first.text, value: first.value }, ...ref.path];
    return { kind: 'Ref', text: this.text(start), head: { kind: 'Var', text: 'data', name: 'data' }, path };
  }

  parseImport() {
    const start = this.mark();
    this.expect('import');
    const first = this.peek();
    if (first.type !== 'ident') this.fail('expected an import path');
    this.next();
    const head = { kind: 'Var', text: first.text, name: first.value };
    const path = this.parseHeadRef(head, start);
    let alias = null;
    if (this.accept('as')) {
      const name = this.peek();
      if (name.type !== 'ident') this.fail('expected a name after as');
      this.next();
      alias = name.value;
    }
    return { kind: 'Import', text: this.text(start), path, alias };
  }

  parseRuleBody() {
    if (this.accept('{')) return this.parseBody('}');
    return [this.parseLiteral()];
  }

  parseLiteral() {
    const start = this.mark();
    const tok = this.peek();
    if (tok.type === 'keyword') {
      const entry = syntaxOf('literal', tok.value);
      if (entry !== undefined) return entry(this, tok);
      // true, false and null are terms, not literal starts; any other keyword here is not one.
      if (tok.value !== 'true' && tok.value !== 'false' && tok.value !== 'null') {
        this.fail(`unexpected keyword ${tok.value}`);
      }
    }
    let term = this.parseTerm(0, true);
    if (this.at('=') || this.at(':=')) {
      const op = this.next();
      const second = this.parseTerm(0, false);
      const name = op.value === '=' ? 'eq' : 'assign';
      const fn = { kind: 'Ref', text: name, head: { kind: 'Var', text: name, name }, path: [] };
      term = { kind: 'Call', text: this.text(start), fn, args: [term, second], target: null, infix: op.value };
    }
    const withMods = [];
    while (this.at('with')) {
      this.next();
      const targetStart = this.mark();
      const first = this.peek();
      if (first.type !== 'ident') this.fail('expected a ref after with');
      this.next();
      const head = { kind: 'Var', text: first.text, name: first.value };
      let target = this.parseRef(head, targetStart);
      if (target.kind === 'Var') {
        target = { kind: 'Ref', text: target.text, head: target, path: [] };
      }
      if (target.kind !== 'Ref') this.fail('expected a ref after with');
      this.expect('as');
      const replacement = this.parseTerm(0, false);
      withMods.push({ target, value: replacement });
    }
    if ((this.at('and') || this.at('or')) && this.logic.includes(this.peek().value)) {
      const word = this.peek().value;
      const entry = syntaxOf('logic', word);
      if (entry === undefined) this.fail(`${word} is not available`);
      return entry(this, { kind: 'Expr', text: '', term, negated: false, with: withMods }, this.peek());
    }
    return { kind: 'Expr', text: this.text(start), term, negated: false, with: withMods };
  }

  parseBody(close) {
    const body = [];
    for (;;) {
      if (close !== null && this.at(close)) {
        this.next();
        return body;
      }
      if (this.at('eof')) {
        if (close === null) return body;
        this.fail('unterminated body');
      }
      if (this.at(';')) {
        if (this.isQuery && tokenKey(this.peek(1)) === 'eof') this.fail('a query may not end in ;');
        this.next();
        continue;
      }
      body.push(this.parseLiteral());
      if (!this.isQuery) {
        if (this.accept(';')) continue;
        if (this.peek().nl) continue;
        if (this.at(close) || this.at('eof')) continue;
        this.fail('expected ; or a newline');
      }
    }
  }
}

function logicOf(imports) {
  const words = [];
  for (const imp of imports) {
    const parts = [imp.path.head.name, ...imp.path.path.map((s) => (s.kind === 'Scalar' ? s.value : ''))];
    const joined = parts.join('.');
    if (joined === 'rego.v2' || joined === 'future.keywords') {
      if (!words.includes('and')) words.push('and');
      if (!words.includes('or')) words.push('or');
    } else if (joined === 'future.keywords.and' && !words.includes('and')) {
      words.push('and');
    } else if (joined === 'future.keywords.or' && !words.includes('or')) {
      words.push('or');
    }
  }
  return words;
}

// parseModule(text, index): the Module node of the Rego source `text`, the module at `index` of `modules` (its rules
// carry it as `module`, and a located message names it module-<index>.rego); a text OPA refuses is a rego_parse_error.
export function parseModule(text, index) {
  const { tokens, comments } = tokenize(text);
  const p = new Parser(text, tokens, false);
  const start = p.mark();
  p.expect('package');
  const pkg = p.parsePackage();
  const imports = [];
  while (p.at('import')) imports.push(p.parseImport());
  p.logic = logicOf(imports);
  const rules = [];
  while (!p.at('eof')) rules.push(parseRule(p, index));
  return { kind: 'Module', text: p.text(start), package: pkg, imports, rules, logic: p.logic, comments };
}

// parseQuery(text): the body (an array of literals) of the query `text`.
export function parseQuery(text) {
  const { tokens } = tokenize(text);
  const p = new Parser(text, tokens, true);
  const body = p.parseBody(null);
  if (body.length === 0) p.fail('cannot evaluate empty query');
  return body;
}

export { Parser, logicOf };
