// L005-eval: the node evaluators, ref walking, capture, and builtin-error handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rego } from '../src/index.js';
import { compileProgram } from '../src/core/compile.js';
import { Context } from '../src/core/env.js';
import { parseJSON } from '../src/core/json.js';
import { parseModule, parseQuery } from '../src/parser/parser.js';
import { dataAt } from '../src/eval/eval.js';
import { Env } from '../src/core/env.js';

const ctxFor = (modules, data = '{}', input) => {
  const parsed = modules.map((text, index) => parseModule(text, index));
  const program = compileProgram(parsed, parseQuery('input'));
  return new Context({ program, data: parseJSON(data), input: input === undefined ? undefined : parseJSON(input) });
};

test('input and data refs, nested and indexed', () => {
  assert.equal(rego({ query: 'input.a.b', input: '{"a": {"b": 3}}' }), '[{"expressions":[{"text":"input.a.b","value":3}]}]');
  assert.equal(rego({ query: 'data.a[1]', data: '{"a": [10, 20]}' }), '[{"expressions":[{"text":"data.a[1]","value":20}]}]');
  assert.equal(rego({ query: 'data.a["1"]', data: '{"a": [10, 20]}' }), '[{"expressions":[{"text":"data.a[\\"1\\"]","value":20}]}]');
});

test('a variable segment iterates an object, one row per key', () => {
  assert.equal(
    rego({ query: 'data.a[x]', data: '{"a": {"b": 1, "c": 2}}' }),
    '[{"bindings":{"x":"b"},"expressions":[{"text":"data.a[x]","value":1}]},{"bindings":{"x":"c"},"expressions":[{"text":"data.a[x]","value":2}]}]',
  );
});

test('base-array string indices: number text with integer value, no exponent', () => {
  const data = '{"a": [10, 20, 30]}';
  for (const [index, value] of [['"1"', 20], ['"01"', 20], ['"+1"', 20], ['"1.00"', 20], ['"2.0"', 30]]) {
    const expected = JSON.stringify([{ expressions: [{ text: `data.a[${index}]`, value }] }]);
    assert.equal(rego({ query: `data.a[${index}]`, data }), expected);
  }
  for (const index of ['"1.5"', '"1e0"', '" 1"', '"-1"']) {
    assert.equal(rego({ query: `data.a[${index}]`, data }), '[]');
  }
});

test('base-object number keys: 1 finds "1", 1.0 does not; boolean and null keys find nothing', () => {
  const data = '{"a": {"1": "x"}}';
  assert.equal(rego({ query: 'data.a[1]', data }), '[{"expressions":[{"text":"data.a[1]","value":"x"}]}]');
  assert.equal(rego({ query: 'data.a[1.0]', data }), '[]');
  assert.equal(rego({ query: 'data.a[true]', data }), '[]');
  assert.equal(rego({ query: 'data.a[null]', data }), '[]');
});

test('input uses Value Get, not the store rules', () => {
  assert.equal(rego({ query: 'input.a[1]', input: '{"a": {"1": "x"}}' }), '[]');
  assert.equal(rego({ query: 'input.a["1"]', input: '{"a": {"1": "x"}}' }), '[{"expressions":[{"text":"input.a[\\"1\\"]","value":"x"}]}]');
  assert.equal(rego({ query: 'input.a["1"]', input: '{"a": [10, 20]}' }), '[]');
  assert.equal(rego({ query: 'input.a[1.0]', input: '{"a": [10, 20]}' }), '[{"expressions":[{"text":"input.a[1.0]","value":20}]}]');
});

test('a rule-free subtree extent is the base document merged with its children', () => {
  assert.equal(
    rego({ modules: ['package test', 'package test.sub'], data: '{"test": {"a": 1}}', query: 'data.test' }),
    '[{"expressions":[{"text":"data.test","value":{"a":1,"sub":{}}}]}]',
  );
  assert.equal(
    rego({ modules: ['package test'], data: '{"test": 5}', query: 'data.test' }),
    '[{"expressions":[{"text":"data.test","value":5}]}]',
  );
});

test('a ground segment under a bound variable takes the base path', () => {
  assert.equal(
    rego({ modules: ['package test'], data: '{"test": {"1": "x"}}', query: 'data.test[y]; data.test[y]' }),
    '[{"bindings":{"y":"1"},"expressions":[{"text":"data.test[y]","value":"x"},{"text":"data.test[y]","value":"x"}]}]',
  );
});

test('a call with no static target is an undefined-function type error', () => {
  assert.throws(() => rego({ query: 'nosuchfn(1)' }), (e) => {
    assert.equal(e.code, 'rego_type_error');
    assert.equal(e.message, 'undefined function nosuchfn');
    return true;
  });
  assert.throws(() => rego({ query: 'data.lib.nosuch(1)' }), (e) => e.code === 'rego_type_error');
  assert.throws(() => rego({ query: 'input(1)' }), (e) => e.code === 'rego_type_error');
});

test('arity: a builtin with too many or too few arguments is a type error', () => {
  assert.throws(() => rego({ query: 'count(1, 2, 3)' }), (e) => {
    assert.equal(e.code, 'rego_type_error');
    assert.equal(e.message, 'count: arity mismatch');
    return true;
  });
  assert.throws(() => rego({ query: 'count()' }), (e) => e.code === 'rego_type_error');
});

test('a not-yet-implemented builtin throws its leaf’s not-implemented error', () => {
  assert.throws(() => rego({ query: 'count(1)' }), (e) => {
    assert.equal(e.code, 'spec_rego_not_implemented');
    assert.equal(e.message, 'spec-rego: not implemented: L043-count');
    return true;
  });
});

test('dataAt walks a ground data path', () => {
  const env = Env.of(ctxFor(['package test'], '{"test": {"a": 1}}'));
  assert.equal(dataAt(['test', 'a'], env).text, '1');
  assert.equal(dataAt(['test', 'missing'], env), undefined);
  assert.equal(dataAt(['test'], env).get('a').text, '1');
});
