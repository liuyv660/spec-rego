// L006-result: jsonOf(value) and resultSet(rows).
import test from 'node:test';
import assert from 'node:assert/strict';
import { jsonOf, resultSet } from '../src/result.js';
import { RegoNumber } from '../src/core/number.js';
import { objectOf, setOf } from '../src/core/value.js';

test('objects sort keys by code point, numbers keep exact text', () => {
  assert.equal(jsonOf(objectOf([['b', new RegoNumber('1.00')], ['a', new RegoNumber('1e3')]])), '{"a":1e3,"b":1.00}');
  assert.equal(
    jsonOf(objectOf([['Z', new RegoNumber('1')], ['a', new RegoNumber('2')], ['A', new RegoNumber('3')]])),
    '{"A":3,"Z":1,"a":2}',
  );
});

test('sets are arrays in compare() order', () => {
  assert.equal(jsonOf(setOf([new RegoNumber('2'), new RegoNumber('1'), 'a', null])), '[null,1,2,"a"]');
});

test('non-string object keys are written as the JSON text of the key', () => {
  assert.equal(jsonOf(objectOf([[new RegoNumber('1'), 'x'], [true, 'y']])), '{"1":"x","true":"y"}');
  assert.equal(jsonOf(objectOf([[null, 'n']])), '{"null":"n"}');
});

test('scalars and nesting', () => {
  assert.equal(jsonOf(null), 'null');
  assert.equal(jsonOf(true), 'true');
  assert.equal(jsonOf('a"b'), '"a\\"b"');
  assert.equal(jsonOf([new RegoNumber('0.5'), [new RegoNumber('1'), new RegoNumber('2')]]), '[0.5,[1,2]]');
  assert.equal(jsonOf(objectOf()), '{}');
  assert.equal(jsonOf(setOf()), '[]');
});

test('resultSet sorts rows by canonical text and omits empty bindings', () => {
  const rows = [
    { bindings: { x: new RegoNumber('2') }, expressions: [{ text: 'x', value: new RegoNumber('2') }] },
    { bindings: {}, expressions: [{ text: 'true', value: true }] },
  ];
  assert.equal(
    resultSet(rows),
    '[{"bindings":{"x":2},"expressions":[{"text":"x","value":2}]},{"expressions":[{"text":"true","value":true}]}]',
  );
});

test('a non-Rego value is an InternalError, not silent garbage', () => {
  assert.throws(() => jsonOf(1.5), (e) => e.name === 'InternalError');
  assert.throws(() => jsonOf(undefined), (e) => e.name === 'InternalError');
});
