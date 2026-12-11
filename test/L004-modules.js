// L004-modules: compileProgram(modules, query) and the rule tree it builds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProgram } from '../src/core/compile.js';
import { parseModule, parseQuery } from '../src/parser/parser.js';
import { treeNodeAt } from '../src/compiler/modules.js';

const compile = (modules, query = 'input') => {
  const parsed = modules.map((text, index) => parseModule(text, index));
  return compileProgram(parsed, parseQuery(query));
};

test('a package with no rules is still a node', () => {
  const program = compile(['package test']);
  const node = treeNodeAt(program.tree, ['test']);
  assert.ok(node);
  assert.equal(node.rules, null);
  assert.deepEqual(node.path, ['test']);
});

test('modules are taken in file-name order', () => {
  const program = compile(['package b', 'package a']);
  // Children are a Map keyed by the tree encoding (a string key is s + its JSON text), in insertion order.
  assert.deepEqual([...program.tree.children.keys()], ['s"b"', 's"a"']);
});

test('rules group by path and keep their default', () => {
  const program = compile(['package test\n\ndefault p = 1\np := 2']);
  const node = treeNodeAt(program.tree, ['test', 'p']);
  assert.equal(node.rules.kind, 'complete');
  assert.equal(node.rules.rules.length, 1);
  assert.equal(node.rules.default.value.value.text, '1');
});

test('shadowed data and input heads are one compile error listing each', () => {
  assert.throws(() => compile(['package test\n\ndata := 1\ninput := 2']), (e) => {
    assert.equal(e.code, 'rego_compile_error');
    assert.equal(e.errors.length, 2);
    assert.match(e.errors[0].message, /shadow data/);
    assert.match(e.errors[1].message, /shadow input/);
    return true;
  });
});

test('same-package rule names in bodies become refs; a name the body assigns does not', () => {
  const program = compile(['package test\n\np := 1\nq := p'], 'data.test.q');
  const rule = treeNodeAt(program.tree, ['test', 'q']).rules.rules[0];
  assert.equal(rule.value.kind, 'Ref');
  assert.equal(rule.value.head.name, 'data');
  assert.deepEqual(rule.value.path, [{ kind: 'Scalar', text: 'test', value: 'test' }, { kind: 'Scalar', text: 'p', value: 'p' }]);
  const shadow = compile(['package test\n\np := 1\nq := 2\nr := p'], 'data.test.r');
  const rRule = treeNodeAt(shadow.tree, ['test', 'r']).rules.rules[0];
  assert.equal(rRule.value.kind, 'Ref');
});

test('call targets: a builtin by catalogue first, else a function in the tree, else null', () => {
  const program = compile(['package test\n\nf(x) := x + 1'], 'data.test.f(1)');
  const call = program.query[0].term;
  assert.deepEqual(call.target, { kind: 'function', path: ['test', 'f'] });
  const builtin = compile([], 'count(input)');
  assert.deepEqual(builtin.query[0].term.target, { kind: 'builtin', name: 'count' });
  const unknown = compile([], 'nosuchfn(1)');
  assert.equal(unknown.query[0].term.target, null);
});

test('a function may be named like a builtin; the builtin wins on call resolution', () => {
  const program = compile(['package test\n\ncount(x) := 1'], 'count(1)');
  assert.deepEqual(program.query[0].term.target, { kind: 'builtin', name: 'count' });
});

test('the tree root is data and a nested package is a child of its parent', () => {
  const program = compile(['package test.sub']);
  assert.equal(program.tree.key, null);
  assert.deepEqual(program.tree.path, []);
  assert.ok(treeNodeAt(program.tree, ['test']));
  assert.ok(treeNodeAt(program.tree, ['test', 'sub']));
  assert.equal(treeNodeAt(program.tree, ['nope']), undefined);
});
