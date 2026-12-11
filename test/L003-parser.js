// L003-parser: parseModule(text, index) and parseQuery(text).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseModule, parseQuery } from '../src/parser/parser.js';

test('a module: package ref, no imports, one complete rule', () => {
  const m = parseModule('package test\n\np := 1', 0);
  assert.equal(m.package.kind, 'Ref');
  assert.equal(m.package.head.name, 'data');
  assert.deepEqual(m.package.path, [{ kind: 'Scalar', text: 'test', value: 'test' }]);
  assert.equal(m.rules.length, 1);
  assert.equal(m.rules[0].kind, 'complete');
  assert.equal(m.rules[0].value.value.text, '1');
  assert.equal(m.rules[0].assign, true);
  assert.equal(m.rules[0].module, 0);
});

test('imports: rego.v2 enables and/or, future.keywords enables one each', () => {
  const v2 = parseModule('package test\n\nimport rego.v2\n\np := 1', 0);
  assert.deepEqual(v2.logic, ['and', 'or']);
  const f = parseModule('package test\n\nimport future.keywords.and\n\np := 1', 0);
  assert.deepEqual(f.logic, ['and']);
});

test('each _ is its own variable', () => {
  const [eq] = parseQuery('_ = _');
  assert.equal(eq.term.args[0].name, '_$1');
  assert.equal(eq.term.args[1].name, '_$2');
  assert.notEqual(eq.term.args[0].name, eq.term.args[1].name);
});

test('unary minus: before a number it belongs to the number, before a name it is minus(0, name)', () => {
  const [num] = parseQuery('-1');
  assert.equal(num.term.kind, 'Scalar');
  assert.equal(num.term.value.text, '-1');
  const [ref] = parseQuery('-x');
  assert.equal(ref.term.kind, 'Call');
  assert.equal(ref.term.fn.kind, 'Ref');
  assert.equal(ref.term.fn.head.name, 'minus');
  assert.equal(ref.term.args[0].value.text, '0');
});

test('an infix minus continues on the next line; ( there starts a new literal', () => {
  const [expr] = parseQuery('input.a\n- 1');
  assert.equal(expr.term.kind, 'Call');
  assert.equal(expr.term.fn.head.name, 'minus');
  const [first, second] = parseQuery('input.a\n(input.b)');
  assert.equal(first.term.kind, 'Ref');
  assert.equal(second.term.kind, 'Ref');
});

test('an else may only follow a rule with an if', () => {
  assert.doesNotThrow(() => parseModule('package test\n\np := 1 if { true } else := 2', 0));
  assert.throws(() => parseModule('package test\n\np := 1 else := 2', 0), (e) => e.code === 'rego_parse_error');
  assert.throws(() => parseModule('package test\n\np := 1 if { true } else := 2 else := 3', 0), (e) => e.code === 'rego_parse_error');
  assert.doesNotThrow(() => parseModule('package test\n\np := 1 if { true } else := 2 if { false } else := 3', 0));
});

test('a default set rule is a parse error; a default value rule parses', () => {
  assert.throws(() => parseModule('package test\n\ndefault p contains 1', 0), (e) => e.code === 'rego_parse_error');
  const m = parseModule('package test\n\ndefault p = 1', 0);
  assert.equal(m.rules[0].default, true);
});

test('a rule body needs a separator; a query needs none but may not end in ;', () => {
  assert.throws(() => parseModule('package test\n\np if { input.x input.y }', 0), (e) => e.code === 'rego_parse_error');
  assert.doesNotThrow(() => parseModule('package test\n\np if { input.x\ninput.y }', 0));
  assert.equal(parseQuery('input.x; input.y').length, 2);
  assert.throws(() => parseQuery('input;'), (e) => e.code === 'rego_parse_error');
});

test('a ; between rules is a parse error; parens hold a term only', () => {
  assert.throws(() => parseModule('package test\n\np := 1; q := 2', 0), (e) => e.code === 'rego_parse_error');
  assert.throws(() => parseQuery('(x = 1)'), (e) => e.code === 'rego_parse_error');
});

test('set() is not available in G01 (its term entry is L014); = and := build eq and assign calls', () => {
  assert.throws(() => parseQuery('set()'), (e) => e.code === 'rego_parse_error');
  const [eq] = parseQuery('x = 1');
  assert.equal(eq.term.fn.head.name, 'eq');
  const [assign] = parseQuery('x := 1');
  assert.equal(assign.term.fn.head.name, 'assign');
});
