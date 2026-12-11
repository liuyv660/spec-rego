// L001-api: rego({modules, data, input, query, strict}) and its capture, error, and strict rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rego, RegoError } from '../src/index.js';

test('undefined query is the empty result set', () => {
  assert.equal(rego({ query: 'input.x; input.y', input: '{"x": 1}' }), '[]');
});

test('a term query captures its value, false included', () => {
  assert.equal(rego({ query: 'false' }), '[{"expressions":[{"text":"false","value":false}]}]');
  assert.equal(rego({ query: 'input' , input: 'false' }), '[{"expressions":[{"text":"input","value":false}]}]');
});

test('a query with a variable in a ref does not capture a false', () => {
  assert.equal(rego({ query: 'data.a[i]', data: '{"a":[false]}' }), '[]');
  assert.equal(rego({ query: 'data.a[0]', data: '{"a":[false]}' }), '[{"expressions":[{"text":"data.a[0]","value":false}]}]');
});

test('data and input are JSON texts, numbers keep exact text', () => {
  assert.equal(rego({ query: 'input', input: '{"n": 1.00}' }), '[{"expressions":[{"text":"input","value":{"n":1.00}}]}]');
  assert.equal(rego({ query: 'data', data: '{"n": 1e3}' }), '[{"expressions":[{"text":"data","value":{"n":1e3}}]}]');
});

test('an undefined query literal fails its row', () => {
  assert.equal(rego({ query: 'input.missing' }), '[]');
});

test('a parse error throws a RegoError with OPA code and no location', () => {
  assert.throws(() => rego({ query: 'input;' }), (e) => {
    assert.ok(e instanceof RegoError);
    assert.equal(e.code, 'rego_parse_error');
    assert.equal(typeof e.message, 'string');
    assert.ok(e.message.length > 0);
    return true;
  });
});

test('an empty query is a parse error', () => {
  assert.throws(() => rego({ query: '' }), (e) => e instanceof RegoError && e.code === 'rego_parse_error');
});

test('a shadowed rule head is a compile error', () => {
  assert.throws(() => rego({ modules: ['package test\n\ndata := 1'], query: 'input' }), (e) => {
    assert.ok(e instanceof RegoError);
    assert.equal(e.code, 'rego_compile_error');
    assert.equal(e.message, 'rules must not shadow data (use a different rule name)');
    return true;
  });
});

test('non-object data is rejected', () => {
  assert.throws(() => rego({ data: '[1, 2]', query: 'input' }), (e) => e.name === 'InternalError');
});

test('strict mode changes nothing when no builtin error was set aside', () => {
  const args = { query: 'input.x', input: '{"x": 2}' };
  assert.equal(rego(args), rego({ ...args, strict: true }));
});

test('an empty package is an object', () => {
  assert.equal(rego({ modules: ['package b', 'package a'], query: 'data.b' }), '[{"expressions":[{"text":"data.b","value":{}}]}]');
});
