// L005-eval: The evaluation core: scalars, variables, refs into input, base data and rules, calls with their output
// argument, builtin errors strict and not, plain expressions. DESIGN.md "Evaluation" and "Builtins". evaluate(term,
// env) yields lazy [value, env] pairs; match(term, value, env) yields the envs under which term equals value. A
// call: a special gets the call itself and yields envs; a builtin is called once per tuple of argument values, and
// with one argument more than the catalogue's arity the last is an output, matched against the result (the call's
// value is then true); a function goes to the function rule entry, its output argument matched alike. A builtin's
// error (eval_type_error or eval_builtin_error) makes the call undefined and is set aside in ctx.builtinErrors,
// strict or not; any other RegoError propagates. A call with no static target is an undefined function (L035 owns
// the compile-time case) or, when its fn ref is not static, a dynamic call (L019).

import { CODES, InternalError, NOT_IMPLEMENTED, RegoError, regoError } from '../core/errors.js';
import { evaluate, first, match } from '../core/eval.js';
import { catalogueEntry } from '../core/catalogue.js';
import { builtinOf, defineMatch, defineNode, ruleOf, specialOf } from '../core/registry.js';
import { treeNodeAt } from '../compiler/modules.js';
import { equal, holds } from '../core/value.js';
import { walkRef } from './eval/ref.js';

function* evalScalar(term, env) {
  yield [term.value, env];
}

function* evalVar(term, env) {
  if (env.isBound(term.name)) {
    yield [env.lookup(term.name), env];
    return;
  }
  if (term.name === 'data') {
    yield [env.ctx.data, env];
    return;
  }
  if (term.name === 'input' && env.ctx.input !== undefined) {
    yield [env.ctx.input, env];
  }
}

function* evalRef(term, env) {
  yield* walkRef(term, env);
}

function* matchVar(term, value, env) {
  if (term.name === 'data' || term.name === 'input') {
    for (const [v, e] of evaluate(term, env)) if (equal(v, value)) yield e;
    return;
  }
  const bound = env.lookup(term.name);
  if (bound !== undefined) {
    if (equal(bound, value)) yield env;
    return;
  }
  yield env.bind(term.name, value);
}

function* evalExpr(literal, env) {
  for (const [value, e] of evaluate(literal.term, env)) {
    if (holds(value)) yield e;
  }
}

/** Every [values, env] of the argument terms, left to right. */
export function* evalArgs(terms, env) {
  if (terms.length === 0) {
    yield [[], env];
    return;
  }
  for (const [v, e] of evaluate(terms[0], env)) {
    for (const [vs, e2] of evalArgs(terms.slice(1), e)) {
      yield [[v, ...vs], e2];
    }
  }
}

function refName(ref) {
  if (ref.kind !== 'Ref' || ref.head.kind !== 'Var') return null;
  const parts = [ref.head.name];
  for (const segment of ref.path) {
    if (segment.kind !== 'Scalar' || typeof segment.value !== 'string') return null;
    parts.push(segment.value);
  }
  return parts.join('.');
}

function* matchOutput(output, result, env) {
  for (const e of match(output, result, env)) yield [true, e];
}

function* builtinCall(ctx, iterable) {
  try {
    yield* iterable;
  } catch (err) {
    if (err instanceof RegoError && (err.code === CODES.evalType || err.code === CODES.evalBuiltin)) {
      ctx.builtinErrors.push(...err.errors);
      return;
    }
    throw err;
  }
}

// A special gets the call itself and yields envs; the call's value is true wherever it holds.
function* specialPairs(special, call, env) {
  for (const e of special(call, env)) yield [true, e];
}

function* callBuiltin(call, name, env) {
  const special = specialOf(name);
  if (special !== undefined) {
    yield* builtinCall(env.ctx, specialPairs(special, call, env));
    return;
  }
  const impl = builtinOf(name);
  if (impl === undefined) throw new InternalError(`no builtin ${name}`);
  const arity = catalogueEntry(name).arity;
  const args = call.args;
  if (args.length !== arity && args.length !== arity + 1) {
    throw regoError(CODES.type, `${name}: arity mismatch`);
  }
  const output = args.length === arity + 1 ? args[args.length - 1] : null;
  for (const [values, e] of evalArgs(output === null ? args : args.slice(0, arity), env)) {
    yield* builtinCall(e.ctx, callImpl(impl, values, e, name, output));
  }
}

function* callImpl(impl, values, env, name, output) {
  const bctx = { name, ctx: env.ctx };
  if (impl.fn !== undefined) {
    const result = impl.fn(values, bctx);
    if (result === undefined) return;
    if (output !== null) {
      yield* matchOutput(output, result, env);
    } else {
      yield [result, env];
    }
    return;
  }
  for (const result of impl.relation(values, bctx)) {
    if (output !== null) {
      yield* matchOutput(output, result, env);
    } else {
      yield [result, env];
    }
  }
}

// A function rule set's call: the rule's value, or the body's bindings; an output argument takes the value.
function* functionPairs(callFn, ruleSet, values, env, output) {
  for (const result of callFn(ruleSet, values, env)) {
    if (output !== null) {
      yield* matchOutput(output, result, env);
    } else {
      yield [result, env];
    }
  }
}

function* callFunction(call, target, env) {
  const node = treeNodeAt(env.ctx.program.tree, target.path);
  if (node === undefined || node.rules === null || node.rules.kind !== 'function') {
    throw new InternalError(`no function at ${target.path.join('.')}`);
  }
  const ruleSet = node.rules;
  const entry = ruleOf('function');
  const callFn = entry?.call ?? entry;
  if (typeof callFn !== 'function') throw new InternalError('no function evaluator');
  const firstRule = ruleSet.rules[0] ?? ruleSet.default;
  const arity = firstRule !== null && firstRule.args !== null ? firstRule.args.length : 0;
  const args = call.args;
  if (args.length !== arity && args.length !== arity + 1) {
    throw regoError(CODES.type, `${['data', ...target.path].join('.')}: arity mismatch`);
  }
  const output = args.length === arity + 1 ? args[args.length - 1] : null;
  for (const [values, e] of evalArgs(output === null ? args : args.slice(0, arity), env)) {
    yield* builtinCall(e.ctx, functionPairs(callFn, ruleSet, values, e, output));
  }
}

function* evalCall(call, env) {
  const target = call.target;
  if (target === null) {
    const name = refName(call.fn);
    if (name !== null) throw regoError(CODES.type, `undefined function ${name}`);
    throw regoError(CODES.notImplemented, `${NOT_IMPLEMENTED}L019-virtual-docs`);
  }
  if (target.kind === 'builtin') {
    yield* callBuiltin(call, target.name, env);
    return;
  }
  yield* callFunction(call, target, env);
}

function scalarText(key) {
  if (key === null) return 'null';
  if (typeof key === 'boolean') return String(key);
  if (typeof key === 'string') return JSON.stringify(key);
  if (typeof key === 'object' && key !== null && typeof key.text === 'string') return key.text;
  return '';
}

// dataAt(path, env): the value at the ground `data` path `path` (keys), rules evaluated, or undefined.
export function dataAt(path, env) {
  const ref = {
    kind: 'Ref',
    text: 'data',
    head: { kind: 'Var', text: 'data', name: 'data' },
    path: path.map((key) => ({ kind: 'Scalar', text: scalarText(key), value: key })),
  };
  const pair = first(ref, env);
  return pair === undefined ? undefined : pair[0];
}

defineNode('Scalar', evalScalar);
defineNode('Var', evalVar);
defineNode('Ref', evalRef);
defineNode('Call', evalCall);
defineNode('Expr', evalExpr);
defineMatch('Var', matchVar);
