// L004-modules: Modules into a program: packages, the rule tree, rule names resolved to their refs, calls resolved to
// builtins and functions, the module-level compile errors. DESIGN.md "The rule tree" and "Compile stages". The stage
// runs before locals, so a name a body assigns with := is never resolved to a rule: declaredNames collects a body's
// own := targets and some vars first, and resolveTerm leaves those names alone. A stage rewrites the program in place
// and throws one RegoError holding every error it found, in OPA's order.

import { CODES, compileErrors } from '../core/errors.js';
import { catalogueEntry } from '../core/catalogue.js';
import { defineStage } from '../core/registry.js';
import { compareStrings, isNumber, keyOf } from '../core/value.js';

function childKey(value) {
  return isNumber(value) ? value.text : keyOf(value);
}

function newNode(key, path) {
  return { key, path, children: new Map(), rules: null };
}

function childOf(node, keyValue) {
  const key = childKey(keyValue);
  let child = node.children.get(key);
  if (child === undefined) {
    child = newNode(keyValue, [...node.path, keyValue]);
    node.children.set(key, child);
  }
  return child;
}

// treeNodeAt(tree, path): the rule tree node at `path` (an array of key values), or undefined.
export function treeNodeAt(tree, path) {
  let node = tree;
  for (const segment of path) {
    node = node.children.get(childKey(segment));
    if (node === undefined) return undefined;
  }
  return node;
}

function groundPrefix(ref) {
  const prefix = [{ kind: 'Scalar', text: ref.head.text, value: ref.head.name }];
  for (const segment of ref.path) {
    if (segment.kind !== 'Scalar') break;
    prefix.push(segment);
  }
  return prefix.map((s) => s.value);
}

function addRule(tree, rule, packagePath) {
  const place = [...packagePath, ...groundPrefix(rule.ref)];
  let node = tree;
  for (const segment of place) node = childOf(node, segment);
  if (node.rules === null) node.rules = { path: place, kind: rule.kind, rules: [], default: null };
  if (rule.default) {
    if (node.rules.default === null) node.rules.default = rule;
  } else {
    node.rules.rules.push(rule);
  }
}

function packageKey(path) {
  return path.map((s) => String(s)).join('.');
}

function ruleNames(modules) {
  const names = new Map();
  for (const module of modules) {
    const path = module.package.path.map((s) => s.value);
    const key = packageKey(path);
    if (!names.has(key)) names.set(key, new Set());
    for (const rule of module.rules) names.get(key).add(rule.ref.head.name);
  }
  return names;
}

function pkgScalar(name) {
  return { kind: 'Scalar', text: name, value: name };
}

function refToRule(term, scope) {
  const path = [...scope.pkg.map(pkgScalar), pkgScalar(term.name)];
  return { kind: 'Ref', text: term.text, head: { kind: 'Var', text: 'data', name: 'data' }, path };
}

function refName(ref) {
  if (ref.head.kind !== 'Var') return null;
  const parts = [ref.head.name];
  for (const segment of ref.path) {
    if (segment.kind !== 'Scalar' || typeof segment.value !== 'string') return null;
    parts.push(segment.value);
  }
  return parts.join('.');
}

function callTarget(fn, scope) {
  if (fn.kind !== 'Ref') return null;
  const name = refName(fn);
  if (name !== null && catalogueEntry(name) !== undefined) return { kind: 'builtin', name };
  if (fn.head.kind !== 'Var' || fn.head.name !== 'data') return null;
  const path = fn.path.map((s) => (s.kind === 'Scalar' ? s.value : null));
  if (path.includes(null)) return null;
  const node = treeNodeAt(scope.tree, path);
  if (node !== undefined && node.rules !== null && node.rules.kind === 'function') return { kind: 'function', path };
  return null;
}

function collectVars(term, into) {
  if (term.kind === 'Var') {
    into.add(term.name);
    return;
  }
  if (term.kind === 'Ref') {
    if (term.head.kind === 'Var' && (term.head.name === 'data' || term.head.name === 'input')) {
      term.path.forEach((s) => collectVars(s, into));
    } else {
      collectVars(term.head, into);
      term.path.forEach((s) => collectVars(s, into));
    }
    return;
  }
  if (term.kind === 'Call') {
    term.args.forEach((a) => collectVars(a, into));
    return;
  }
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
    term.items.forEach((i) => collectVars(i, into));
    return;
  }
  if (term.kind === 'ObjectTerm') {
    term.entries.forEach(([k, v]) => {
      collectVars(k, into);
      collectVars(v, into);
    });
  }
}

function declaredNames(body) {
  const declared = new Set();
  for (const literal of body) {
    if (literal.kind === 'Some') {
      for (const v of literal.vars) declared.add(v.name);
    } else if (literal.kind === 'SomeIn') {
      if (literal.key !== null) collectVars(literal.key, declared);
      collectVars(literal.value, declared);
    } else if (literal.kind === 'Expr' && literal.term.kind === 'Call' && literal.term.infix === ':=') {
      collectVars(literal.term.args[0], declared);
    }
  }
  return declared;
}

function resolveVar(term, scope, inPath) {
  if (inPath || scope.declared.has(term.name)) return term;
  if (scope.names !== null && scope.names.has(term.name)) return refToRule(term, scope);
  return term;
}

// Whether the Var `head` is a same-package rule name (not a declared name, not data or input).
function isRuleName(head, scope) {
  return head.kind === 'Var' && head.name !== 'data' && head.name !== 'input'
    && !scope.declared.has(head.name) && scope.names !== null && scope.names.has(head.name);
}

function resolveRef(term, scope) {
  let head = term.head;
  let path = term.path;
  if (isRuleName(head, scope)) {
    path = [...scope.pkg.map(pkgScalar), pkgScalar(head.name), ...term.path];
    head = { kind: 'Var', text: 'data', name: 'data' };
  } else if (head.kind !== 'Var') {
    head = resolveTerm(head, scope, false);
  }
  const resolved = path.map((s) => resolveTerm(s, scope, true));
  if (head === term.head && resolved.every((s, i) => s === term.path[i])) return term;
  return { ...term, head, path: resolved };
}

function resolveCall(term, scope) {
  const args = term.args.map((a) => resolveTerm(a, scope, false));
  const fn = resolveTerm(term.fn, scope, false);
  const target = fn.kind === 'Ref' && scope.targets ? callTarget(fn, scope) : term.target;
  return { ...term, fn, args, target };
}

// The structural kinds: resolve each child term, rebuilding only the term itself.
function resolveKids(term, scope) {
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
    return { ...term, items: term.items.map((i) => resolveTerm(i, scope, false)) };
  }
  if (term.kind === 'ObjectTerm') {
    return { ...term, entries: term.entries.map(([k, v]) => [resolveTerm(k, scope, false), resolveTerm(v, scope, false)]) };
  }
  if (term.kind === 'ArrayCompr' || term.kind === 'SetCompr') {
    return { ...term, term: resolveTerm(term.term, scope, false), body: resolveBody(term.body, scope) };
  }
  if (term.kind === 'ObjectCompr') {
    return {
      ...term,
      key: resolveTerm(term.key, scope, false),
      value: resolveTerm(term.value, scope, false),
      body: resolveBody(term.body, scope),
    };
  }
  if (term.kind === 'Template') {
    return { ...term, parts: term.parts.map((part) => (typeof part === 'string' ? part : resolveTerm(part, scope, false))) };
  }
  return term;
}

function resolveTerm(term, scope, inPath) {
  if (term.kind === 'Var') return resolveVar(term, scope, inPath);
  if (term.kind === 'Ref') return resolveRef(term, scope);
  if (term.kind === 'Call') return resolveCall(term, scope);
  return resolveKids(term, scope);
}

function resolveKeyValueDomain(literal, scope) {
  return {
    key: literal.key === null ? null : resolveTerm(literal.key, scope, false),
    value: resolveTerm(literal.value, scope, false),
    domain: resolveTerm(literal.domain, scope, false),
  };
}

function resolveLiteral(literal, scope) {
  if (literal.kind === 'Expr') {
    const term = resolveTerm(literal.term, scope, false);
    const withMods = literal.with.map((mod) => ({
      target: resolveTerm(mod.target, scope, false),
      value: resolveTerm(mod.value, scope, false),
    }));
    if (term === literal.term && withMods.every((m, i) => m.target === literal.with[i].target && m.value === literal.with[i].value)) {
      return literal;
    }
    return { ...literal, term, with: withMods };
  }
  if (literal.kind === 'Some') return literal;
  if (literal.kind === 'SomeIn') {
    return { ...literal, ...resolveKeyValueDomain(literal, scope) };
  }
  if (literal.kind === 'Every') {
    return { ...literal, ...resolveKeyValueDomain(literal, scope), body: resolveBody(literal.body, scope) };
  }
  if (literal.kind === 'And' || literal.kind === 'Or') {
    return { ...literal, left: resolveBody(literal.left, scope), right: resolveBody(literal.right, scope) };
  }
  return literal;
}

function resolveBody(body, scope) {
  const declared = new Set([...scope.declared, ...declaredNames(body)]);
  const inner = { ...scope, declared };
  return body.map((literal) => resolveLiteral(literal, inner));
}

function resolveRule(rule, scope) {
  if (rule.value !== null) rule.value = resolveTerm(rule.value, scope, false);
  if (rule.key !== null && rule.kind !== 'object') rule.key = resolveTerm(rule.key, scope, false);
  rule.body = resolveBody(rule.body, scope);
  if (rule.else !== null) resolveRule(rule.else, scope);
  return rule;
}

function modulesStage(program) {
  const modules = program.modules;
  const order = modules.map((m, i) => i).sort((a, b) => compareStrings(`module-${a}.rego`, `module-${b}.rego`));
  const tree = newNode(null, []);
  const names = ruleNames(modules);
  const errors = [];
  for (const i of order) {
    const module = modules[i];
    const packagePath = module.package.path.map((s) => s.value);
    // A package with no rules is still a node: data.test over package test alone is {}.
    let packageNode = tree;
    for (const segment of packagePath) packageNode = childOf(packageNode, segment);
    const scope = { pkg: packagePath, names: names.get(packageKey(packagePath)) ?? new Set(), declared: new Set(), tree, targets: false };
    for (const rule of module.rules) {
      if (rule.ref.head.name === 'data' || rule.ref.head.name === 'input') {
        errors.push({ code: CODES.compile, message: `rules must not shadow ${rule.ref.head.name} (use a different rule name)` });
      }
      resolveRule(rule, scope);
      addRule(tree, rule, packagePath);
    }
  }
  if (errors.length > 0) throw compileErrors(errors);
  // A call's target needs the whole tree, so resolve targets in a second pass, after every module's rules are placed.
  for (const module of modules) {
    const packagePath = module.package.path.map((s) => s.value);
    const scope = { pkg: packagePath, names: names.get(packageKey(packagePath)) ?? new Set(), declared: new Set(), tree, targets: true };
    for (const rule of module.rules) resolveRule(rule, scope);
  }
  program.query = resolveBody(program.query, { pkg: null, names: null, declared: new Set(), tree, targets: true });
  program.tree = tree;
}

defineStage('modules', modulesStage);
