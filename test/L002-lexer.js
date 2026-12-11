// L002-lexer: tokenize(text) -> {tokens, comments}.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize } from '../src/lexer/lexer.js';

const types = (text) => tokenize(text).tokens.map((t) => t.type);
const values = (text) => tokenize(text).tokens.map((t) => t.value);

test('punctuation, keywords, idents, and the eof token', () => {
  const { tokens } = tokenize('package test\n\np := 1');
  assert.deepEqual(tokens.map((t) => t.type), ['keyword', 'ident', 'ident', 'punct', 'number', 'eof']);
  assert.deepEqual(tokens.map((t) => t.text), ['package', 'test', 'p', ':=', '1', '']);
  assert.equal(tokens[4].value.text, '1');
  assert.equal(tokens.at(-1).text, '');
});

test('numbers keep their exact text and are RegoNumbers', () => {
  const { tokens } = tokenize('1 1.0 1e3 0.5e-2');
  assert.deepEqual(tokens.slice(0, 4).map((t) => t.text), ['1', '1.0', '1e3', '0.5e-2']);
  assert.ok(tokens.every((t) => t.type === 'number' || t.type === 'eof'));
});

test('a leading zero is not a number', () => {
  assert.throws(() => tokenize('01'), (e) => e.code === 'rego_parse_error');
  assert.throws(() => tokenize('1e'), (e) => e.code === 'rego_parse_error');
  assert.throws(() => tokenize('1a'), (e) => e.code === 'rego_parse_error');
});

test('strings: escapes, surrogate pairs, lone surrogate becomes U+FFFD', () => {
  const { tokens } = tokenize('"a\\n\\u0041" "\\ud83d\\ude00" "\\ud83d"');
  assert.deepEqual(tokens.slice(0, 3).map((t) => t.value), ['a\nA', '😀', '�']);
  assert.throws(() => tokenize('"a\nb"'), (e) => e.code === 'rego_parse_error');
  assert.throws(() => tokenize('"abc'), (e) => e.code === 'rego_parse_error');
});

test('raw strings keep newlines; comments are kept with line and col', () => {
  const { tokens, comments } = tokenize('`a\nb` # hi\n1');
  assert.equal(tokens[0].type, 'string');
  assert.equal(tokens[0].value, 'a\nb');
  assert.equal(comments.length, 1);
  assert.equal(comments[0].text, '# hi');
  assert.equal(comments[0].line, 2);
});

test('only a newline in the gap sets nl, and line/col are 1-based code points', () => {
  const { tokens } = tokenize('a\nb c');
  assert.equal(tokens[1].nl, true);
  assert.equal(tokens[2].nl, false);
  assert.equal(tokens[1].line, 2);
  assert.equal(tokens[1].col, 1);
  assert.equal(tokens[2].line, 2);
  assert.equal(tokens[2].col, 3);
});

test('longest punctuation wins; and/or are idents', () => {
  assert.deepEqual(values('a := b == c'), ['a', ':=', 'b', '==', 'c', null]);
  assert.deepEqual(types('and or'), ['ident', 'ident', 'eof']);
});

test('an unknown character is a parse error', () => {
  assert.throws(() => tokenize('$'), (e) => e.code === 'rego_parse_error');
  assert.throws(() => tokenize('@'), (e) => e.code === 'rego_parse_error');
});
