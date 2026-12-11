// The parser core's term readers (leaf L003-parser): precedence climbing over INFIX, operands, refs and calls.
// DESIGN.md "The parser" and "The AST". A term is read by precedence climbing, loosest first; an operand is a
// scalar, a variable or a ref, a call, a parenthesised term, or a construct the registry's `term` table reads.
// `=` and `:=` are not infix operators: the literal reader builds their Call. An infix operator continues across
// a newline; a ref suffix (`.`, `[`, `(`) never does. childrenOf(term) is the term's child terms, used by the
// API's capture check and the evaluator's groundness check.

import { RegoNumber } from '../core/number.js';
import { syntaxOf } from '../core/registry.js';
import { INFIX, tokenKey } from '../core/syntax.js';

function makeCall(p, name, args, infix, start) {
  const fn = { kind: 'Ref', text: name, head: { kind: 'Var', text: name, name }, path: [] };
  return { kind: 'Call', text: p.text(start), fn, args, target: null, infix };
}

// childrenOf(term): the child terms of `term` (a body is a list of literals, a `with` is target and value, a
// template keeps only its non-string parts, a SomeIn/Every keeps its key only when it has one).
const TERM_CHILDREN = {
  Ref: (t) => [t.head, ...t.path],
  Call: (t) => [t.fn, ...t.args],
  ArrayTerm: (t) => t.items,
  SetTerm: (t) => t.items,
  ObjectTerm: (t) => t.entries.flatMap(([k, v]) => [k, v]),
  ArrayCompr: (t) => [t.term, t.body],
  SetCompr: (t) => [t.term, t.body],
  ObjectCompr: (t) => [t.key, t.value, t.body],
  Template: (t) => t.parts.filter((part) => typeof part !== 'string'),
  Expr: (t) => [t.term, ...t.with.flatMap((m) => [m.target, m.value])],
  SomeIn: (t) => [t.key, t.value, t.domain],
  Every: (t) => [t.key, t.value, t.domain, t.body],
  And: (t) => [t.left, t.right],
  Or: (t) => [t.left, t.right],
};

export function childrenOf(term) {
  if (term === null || term === undefined) return [];
  if (Array.isArray(term)) return term;
  const f = TERM_CHILDREN[term.kind];
  if (f === undefined) return [];
  return f(term).filter((c) => c !== null && c !== undefined);
}

function scalarOperand(p, tok, start) {
  p.next();
  return { kind: 'Scalar', text: p.text(start), value: tok.value };
}

function keywordOperand(p, tok, start) {
  if (tok.value === 'true' || tok.value === 'false') {
    p.next();
    return { kind: 'Scalar', text: p.text(start), value: tok.value === 'true' };
  }
  if (tok.value === 'null') {
    p.next();
    return { kind: 'Scalar', text: p.text(start), value: null };
  }
  return p.fail(`unexpected keyword ${tok.value}`);
}

function identOperand(p, tok, start) {
  if (tok.value === 'set' && p.peek(1).type === 'punct' && p.peek(1).value === '('
    && !p.peek(1).nl && p.peek(2).type === 'punct' && p.peek(2).value === ')') {
    const entry = syntaxOf('term', 'set()');
    if (entry === undefined) return p.fail('set() is not available');
    return entry(p, tok);
  }
  p.next();
  let name = tok.value;
  if (name === '_') name = p.wildcard();
  const head = { kind: 'Var', text: tok.text, name };
  if (name === 'data' || name === 'input') {
    return parseRef(p, { kind: 'Ref', text: tok.text, head, path: [] }, start);
  }
  return parseRef(p, head, start);
}

function minusOperand(p, tok, start) {
  p.next();
  const after = p.peek();
  if (after.type === 'number') {
    p.next();
    const text = after.value.text.startsWith('-') ? after.value.text.slice(1) : `-${after.value.text}`;
    return { kind: 'Scalar', text: p.text(start), value: new RegoNumber(text) };
  }
  const operand = parseOperand(p);
  return makeCall(p, 'minus', [{ kind: 'Scalar', text: '0', value: new RegoNumber('0') }, operand], null, start);
}

function parenOperand(p, tok, start) {
  p.next();
  const inner = parseTerm(p, 0, true);
  p.expect(')');
  const term = inner;
  term.text = p.text(start);
  return parseRef(p, term, start);
}

function bracketOperand(p, tok, _start) {
  const entry = syntaxOf('term', tok.value);
  if (entry === undefined) return p.fail(`a ${tok.value} term is not available`);
  return entry(p, tok);
}

function templateOperand(p, tok, _start) {
  const entry = syntaxOf('term', 'template');
  if (entry === undefined) return p.fail('a template term is not available');
  return entry(p, tok);
}

function punctOperand(p, tok, start) {
  if (tok.value === '-') return minusOperand(p, tok, start);
  if (tok.value === '(') return parenOperand(p, tok, start);
  if (tok.value === '[' || tok.value === '{') return bracketOperand(p, tok, start);
  return p.fail(`unexpected punct ${tok.value}`);
}

const OPERAND = {
  number: scalarOperand,
  string: scalarOperand,
  keyword: keywordOperand,
  ident: identOperand,
  punct: punctOperand,
  template: templateOperand,
};

function parseOperand(p) {
  const start = p.mark();
  const tok = p.peek();
  const handler = OPERAND[tok.type];
  if (handler !== undefined) return handler(p, tok, start);
  return p.fail(`unexpected ${tok.type} ${tok.value === null ? '' : tok.value}`);
}

function asRef(node, head) {
  if (node.kind === 'Ref') return node;
  return { kind: 'Ref', text: '', head, path: [] };
}

// parseArgList(p): the terms between ( and ), after the ( was consumed.
export function parseArgList(p) {
  const args = [];
  if (!p.at(')')) {
    for (;;) {
      args.push(p.parseTerm(0, false));
      if (p.accept(',')) continue;
      break;
    }
  }
  p.expect(')');
  return args;
}

// parseRef(p, head, start): the ref suffixes and calls after the term `head`: `.name`, `[term]`, `(args)`. A suffix
// never crosses a newline. A Var head with no suffix stays a Var; `data` and `input` arrive as Refs.
export function parseRef(p, head, start) {
  let node = head;
  let isRef = head.kind === 'Ref';
  for (;;) {
    const tok = p.peek();
    if (tok.type === 'punct' && tok.value === '.' && tok.nl === false) {
      p.next();
      const seg = p.peek();
      if (seg.type !== 'ident' && seg.type !== 'keyword') return p.fail('expected a field name after .');
      p.next();
      node = asRef(node, head);
      isRef = true;
      node.path.push({ kind: 'Scalar', text: seg.text, value: seg.value });
    } else if (tok.type === 'punct' && tok.value === '[' && tok.nl === false) {
      p.next();
      const seg = parseTerm(p, 0, false);
      p.expect(']');
      node = asRef(node, head);
      isRef = true;
      node.path.push(seg);
    } else if (tok.type === 'punct' && tok.value === '(' && tok.nl === false) {
      if (!isRef && head.kind !== 'Var') return p.fail('only a name can be called');
      node = asRef(node, head);
      p.next();
      const args = parseArgList(p);
      const fn = node;
      node = { kind: 'Call', text: '', fn, args, target: null, infix: null };
      head = node;
      isRef = false;
    } else {
      break;
    }
  }
  if (node.kind === 'Ref' || node.kind === 'Call') node.text = p.text(start);
  return node;
}

// parseTerm(p, minPower, allowCommaIn): a term whose operators bind tighter than `minPower`. When allowCommaIn is
// true (a literal's first term, a parenthesised term) a comma hands over to the infix `in` entry for `k, v in xs`.
export function parseTerm(p, minPower = 0, allowCommaIn = false) {
  const start = p.mark();
  let left = parseOperand(p);
  for (;;) {
    const tok = p.peek();
    const key = tokenKey(tok);
    const infix = INFIX[key];
    if (infix === undefined || infix.power <= minPower) break;
    const entry = syntaxOf('infix', key);
    if (entry !== undefined) {
      const node = entry(p, left, tok);
      if (node === null) break;
      left = node;
      continue;
    }
    p.next();
    const right = parseTerm(p, infix.power, false);
    left = makeCall(p, infix.builtin, [left, right], key, start);
  }
  if (allowCommaIn && p.at(',')) {
    const entry = syntaxOf('infix', 'in');
    if (entry !== undefined) {
      const node = entry(p, left, p.peek());
      if (node !== null) left = node;
    }
  }
  return left;
}
