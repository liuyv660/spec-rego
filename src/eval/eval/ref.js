// L005-eval (the ref walk): a ref into data, input, a local or any other term, walked segment by segment. DESIGN.md
// "Rules and documents" and "Where OPA v1.23.0 decides". Two lookups: a value is read as OPA's ast.Value Get (an
// array index is a number of integer value written with no exponent, never a string; a set's member is the key asked
// by), the base document as OPA's store reads a path (an array index may be "1" or "01", a number finds the object
// key of its text, a boolean or null key finds nothing). A segment is ground under an env when it holds no unbound
// variable (data and input are roots, not variables): a ground segment looks up the tree child or the base document,
// any other takes the node's extent and walks on in it. The extent and merge hooks are L019/L020's: while they are
// stubs, a rule-free subtree's extent is the base document at its path merged with its children's extents (a
// non-object base wins), and a rule set's value is merged with the base document at its path by mergeValues; a node
// holding rules goes through the hooks, so those cases still fail until their leaves land.

import { CODES, InternalError, regoError } from '../../core/errors.js';
import { evaluate } from '../../core/eval.js';
import { isInteger, num, toBigInt } from '../../core/number.js';
import { hookOf, ruleOf } from '../../core/registry.js';
import { equal, isArray, isNumber, isObject, isSet, isString, keyOf, objectOf } from '../../core/value.js';
import { childrenOf } from '../../parser/terms.js';

/** The tree children's Map key of `value`: a number by its text, any other key by keyOf. */
function treeKey(value) {
  return isNumber(value) ? value.text : keyOf(value);
}

/** Whether `term` holds no variable unbound in `env` (data and input are roots, not variables). A call's fn is
 * a static name, so only its args are walked. */
function isGroundUnder(term, env) {
  if (term === null || term === undefined) return true;
  if (Array.isArray(term)) return term.every((t) => isGroundUnder(t, env));
  if (term.kind === 'Var') return term.name === 'data' || term.name === 'input' || env.isBound(term.name);
  if (term.kind === 'Call') return term.args.every((a) => isGroundUnder(a, env));
  return childrenOf(term).every((t) => isGroundUnder(t, env));
}

function hasRules(node) {
  if (node.rules !== null) return true;
  for (const child of node.children.values()) if (hasRules(child)) return true;
  return false;
}

/** The [key, child] pairs of `value`, in compare() order: an array by index, an object by key, a set by member. */
function valueKeys(value) {
  if (isArray(value)) return value.map((v, i) => [num(i), v]);
  if (isObject(value)) return value.entries();
  if (isSet(value)) return value.values().map((v) => [v, v]);
  return [];
}

/** OPA's ast.Value Get of `key` in `value`, or undefined. */
function valueGet(value, key) {
  if (isArray(value)) {
    if (!isNumber(key) || !isInteger(key) || /[eE]/.test(key.text)) return undefined;
    const index = toBigInt(key);
    if (index === null || index < 0n || index >= BigInt(value.length)) return undefined;
    return value[Number(index)];
  }
  if (isObject(value)) return value.get(key);
  if (isSet(value)) return value.values().find((v) => equal(v, key));
  return undefined;
}

/** The index a string names in a base array: a number text with no exponent and integer value ("1", "01", "+1",
 * "1.00", "2.0"), as a bigint, or null. */
function stringIndex(s) {
  const m = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/.exec(s);
  if (m === null) return null;
  if (m[3] !== undefined && !/^0+$/.test(m[3])) return null;
  return BigInt(m[2]) * (m[1] === '-' ? -1n : 1n);
}

/** OPA's store read of `key` in the base document `value`, or undefined. */
function storeGet(value, key) {
  if (isArray(value)) {
    if (isNumber(key)) return valueGet(value, key);
    if (isString(key)) {
      const index = stringIndex(key);
      if (index === null || index < 0n || index >= BigInt(value.length)) return undefined;
      return value[Number(index)];
    }
    return undefined;
  }
  if (isObject(value)) {
    if (isString(key)) return value.get(key);
    if (isNumber(key)) return value.get(key.text);
    return undefined;
  }
  return valueGet(value, key);
}

/** The base document at the ground path `path` (keys), or undefined. */
function storeAt(data, path) {
  let value = data;
  for (const key of path) {
    value = storeGet(value, key);
    if (value === undefined) return undefined;
  }
  return value;
}

/** `value` merged over `base`: objects merge recursively, anything else the rule's value wins. */
function mergeValues(base, value) {
  if (!isObject(base) || !isObject(value)) return value;
  const merged = new Map();
  for (const [k, v] of base.entries()) merged.set(keyOf(k), [k, v]);
  for (const [k, v] of value.entries()) {
    const old = merged.get(keyOf(k));
    merged.set(keyOf(k), old !== undefined && isObject(old[1]) && isObject(v) ? [k, mergeValues(old[1], v)] : [k, v]);
  }
  return objectOf([...merged.values()]);
}

/** The extent of a rule-free node: the base document at its path, merged with its children's extents. */
function extentFallback(node, ctx) {
  const base = storeAt(ctx.data, node.path);
  if (base !== undefined && !isObject(base)) return base;
  const pairs = [];
  for (const child of node.children.values()) {
    pairs.push([child.key, child.rules !== null ? ruleValueOf(child.rules, ctx) : extentFallback(child, ctx)]);
  }
  return mergeValues(base, objectOf(pairs));
}

/** The extent of `node`: the hook's while its subtree holds rules, the fallback while it is rule-free. */
function extentOf(node, ctx) {
  if (hasRules(node)) {
    const extent = hookOf('extent');
    if (extent !== undefined) return extent(node, ctx);
  }
  return extentFallback(node, ctx);
}

function entryMethod(entry, method) {
  if (entry === undefined) throw new InternalError('no rule evaluator');
  const fn = entry[method] ?? entry;
  if (typeof fn !== 'function') throw new InternalError(`no ${method} evaluator`);
  return fn;
}

/** The rule set's whole value, or undefined. */
function ruleValueOf(ruleSet, ctx) {
  return entryMethod(ruleOf(ruleSet.kind), 'value')(ruleSet, ctx);
}

/** The value of an object rule set at one ground key, or undefined. */
function lookupRule(ruleSet, key, ctx) {
  return entryMethod(ruleOf(ruleSet.kind), 'lookup')(ruleSet, key, ctx);
}

/** The [value, env] pairs of `value` walked by `segments` with the Get `get`. */
function* walkInto(value, segments, env, get) {
  if (segments.length === 0) {
    yield [value, env];
    return;
  }
  const seg = segments[0];
  const rest = segments.slice(1);
  if (seg.kind === 'Var' && !env.isBound(seg.name) && seg.name !== 'data' && seg.name !== 'input') {
    for (const [key, child] of valueKeys(value)) {
      yield* walkInto(child, rest, env.bind(seg.name, key), get);
    }
    return;
  }
  for (const [segValue, e] of evaluate(seg, env)) {
    const child = get(value, segValue);
    if (child === undefined) continue;
    yield* walkInto(child, rest, e, get);
  }
}

function* walkRuleNode(node, segments, env) {
  const ctx = env.ctx;
  const ruleSet = node.rules;
  if (ruleSet.kind === 'function') {
    throw regoError(CODES.type, `function data.${node.path.join('.')} used as reference, not called`);
  }
  if (ruleSet.kind === 'object' && segments.length > 0 && isGroundUnder(segments[0], env)) {
    const seg = segments[0];
    const rest = segments.slice(1);
    for (const [segValue, e] of evaluate(seg, env)) {
      const value = lookupRule(ruleSet, segValue, ctx);
      if (value !== undefined) {
        const base = storeAt(ctx.data, [...node.path, segValue]);
        yield* walkInto(base !== undefined ? mergeValues(base, value) : value, rest, e, valueGet);
      } else {
        const child = node.children.get(treeKey(segValue));
        if (child !== undefined) {
          yield* walkTree(child, rest, e);
        } else {
          const base = storeAt(ctx.data, [...node.path, segValue]);
          if (base === undefined) continue;
          yield* walkInto(base, rest, e, storeGet);
        }
      }
    }
    return;
  }
  const base = storeAt(ctx.data, node.path);
  if (base !== undefined) {
    const merge = hookOf('merge');
    const value = merge !== undefined ? merge(base, node, ctx) : mergeValues(base, ruleValueOf(ruleSet, ctx));
    if (value === undefined) return;
    yield* walkInto(value, segments, env, valueGet);
    return;
  }
  const value = ruleValueOf(ruleSet, ctx);
  if (value === undefined) return;
  yield* walkInto(value, segments, env, valueGet);
}

/** The [value, env] pairs of the rule tree walked by `segments` from `node`. */
function* walkTree(node, segments, env) {
  const ctx = env.ctx;
  if (node.rules !== null) {
    yield* walkRuleNode(node, segments, env);
    return;
  }
  if (segments.length === 0) {
    yield [extentOf(node, ctx), env];
    return;
  }
  const seg = segments[0];
  const rest = segments.slice(1);
  if (isGroundUnder(seg, env)) {
    for (const [segValue, e] of evaluate(seg, env)) {
      const child = node.children.get(treeKey(segValue));
      if (child !== undefined) {
        yield* walkTree(child, rest, e);
      } else {
        const base = storeAt(ctx.data, [...node.path, segValue]);
        if (base === undefined) continue;
        yield* walkInto(base, rest, e, storeGet);
      }
    }
    return;
  }
  yield* walkInto(extentOf(node, ctx), segments, env, valueGet);
}

/** The [value, env] pairs of the ref `ref` under `env`. */
export function* walkRef(ref, env) {
  const head = ref.head;
  if (head.kind === 'Var' && head.name === 'data') {
    yield* walkTree(env.ctx.program.tree, ref.path, env);
    return;
  }
  if (head.kind === 'Var' && head.name === 'input') {
    if (env.ctx.input === undefined) return;
    yield* walkInto(env.ctx.input, ref.path, env, valueGet);
    return;
  }
  for (const [headValue, e] of evaluate(head, env)) {
    yield* walkInto(headValue, ref.path, e, valueGet);
  }
}

export { isGroundUnder, storeAt, valueGet };
