// L006-result: The result set: rows of expressions and bindings, values as JSON, the canonical text, rows sorted.
// DESIGN.md "The public API" and "What a case compares": resultSet(rows) is the canonical JSON text of the
// result set, jsonOf(value) the canonical JSON text of one Rego value. Object keys are in code point order,
// numbers keep their exact text, sets are arrays in compare() order, rows are sorted by their canonical texts.

import { InternalError } from './core/errors.js';
import { RegoNumber } from './core/number.js';
import { RegoObject, RegoSet, compareStrings } from './core/value.js';

function stringOf(s) {
  return JSON.stringify(s);
}

function objectText(obj) {
  const parts = obj.entries().map(([k, v]) => {
    const keyText = typeof k === 'string' ? k : jsonOf(k);
    return [keyText, `${stringOf(keyText)}:${jsonOf(v)}`];
  });
  parts.sort((a, b) => compareStrings(a[0], b[0]));
  return `{${parts.map((p) => p[1]).join(',')}}`;
}

// jsonOf(value): the canonical JSON text of the Rego value `value`.
export function jsonOf(value) {
  if (value === null) return 'null';
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (typeof value === 'string') return stringOf(value);
  if (value instanceof RegoNumber) return value.text;
  if (Array.isArray(value)) return `[${value.map(jsonOf).join(',')}]`;
  if (value instanceof RegoObject) return objectText(value);
  if (value instanceof RegoSet) return `[${value.values().map(jsonOf).join(',')}]`;
  throw new InternalError(`not a Rego value: ${String(value)}`);
}

function bindingsText(bindings) {
  const names = Object.keys(bindings).sort(compareStrings);
  const parts = names.map((n) => `${stringOf(n)}:${jsonOf(bindings[n])}`);
  return `{${parts.join(',')}}`;
}

function rowText(row) {
  const expressions = row.expressions
    .map((e) => `{"text":${stringOf(e.text)},"value":${jsonOf(e.value)}}`)
    .join(',');
  const hasBindings = row.bindings !== undefined && Object.keys(row.bindings).length > 0;
  const bindings = hasBindings ? `"bindings":${bindingsText(row.bindings)},` : '';
  return `{${bindings}"expressions":[${expressions}]}`;
}

// resultSet(rows): the canonical JSON text of the result set of `rows`, each {expressions: [{text, value}],
// bindings}.
export function resultSet(rows) {
  const texts = rows.map(rowText);
  texts.sort(compareStrings);
  return `[${texts.join(',')}]`;
}
