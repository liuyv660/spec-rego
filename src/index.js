// The public API (leaf L001-api, DESIGN.md "The public API"). rego({modules, data, input, query, strict}) answers
// what `opa eval --format json` answers for OPA v1.23.0: the result set as its canonical JSON text, or a thrown
// RegoError with OPA's code and message. The query's capture (DESIGN.md "Where OPA v1.23.0 decides"): a term, or a
// call given no output, shows its value, false included, when it is the query's one expression and nothing iterates;
// with more expressions, or a variable in a ref, a captured false fails its row. So a single expression that is not
// an = or := call and holds no variable in a ref is evaluated directly (false included); anything else goes through
// evalBody, and each literal's term is re-evaluated under the final env for its expression value (true for a call
// with an output argument and for = and :=, the return value for a call without one, the term's value otherwise).
// Bindings are the query-named variables bound in the env, wildcards (_$<n>) and data and input left out. Strict
// mode throws the first builtin error set aside, whatever else happened after it.

import './modules.js';

import { InternalError, regoError } from './core/errors.js';
import { compileProgram } from './core/compile.js';
import { Context, Env } from './core/env.js';
import { evalBody, evaluate, first } from './core/eval.js';
import { parseJSON } from './core/json.js';
import { isObject } from './core/value.js';
import { parseModule, parseQuery } from './parser/parser.js';
import { childrenOf } from './parser/terms.js';
import { resultSet } from './result.js';

export { RegoError } from './core/errors.js';

/** Whether `term` holds a variable other than data or input, anywhere in it. A call's fn is a static name, not
 * a variable, so only its args are walked. */
function hasVar(term) {
  if (term === null || term === undefined) return false;
  if (Array.isArray(term)) return term.some(hasVar);
  if (term.kind === 'Var') return term.name !== 'data' && term.name !== 'input';
  if (term.kind === 'Call') return term.args.some(hasVar);
  return childrenOf(term).some(hasVar);
}

/** Whether `term` holds a ref whose head or path holds a variable: the term iterates. */
function hasIteratingRef(term) {
  if (term === null || term === undefined) return false;
  if (Array.isArray(term)) return term.some(hasIteratingRef);
  if (term.kind === 'Ref') return hasVar(term.head) || term.path.some(hasVar) || term.path.some(hasIteratingRef);
  if (term.kind === 'Call') return term.args.some(hasIteratingRef);
  return childrenOf(term).some(hasIteratingRef);
}

/** Whether `term` is the Call of eq or assign (an = or :=). */
function isEqAssign(term) {
  if (term.kind !== 'Call' || term.fn.kind !== 'Ref') return false;
  const fn = term.fn;
  return fn.head.kind === 'Var' && fn.path.length === 0 && (fn.head.name === 'eq' || fn.head.name === 'assign');
}

/** The query's bindings under `env`: every bound name but wildcards, data and input. */
function bindingsOf(env) {
  const bindings = {};
  for (const name of env.names()) {
    if (name === 'data' || name === 'input' || /^_\$\d+$/.test(name)) continue;
    bindings[name] = env.lookup(name);
  }
  return bindings;
}

/** The value `literal` shows under the final env `env`: its term's first value there. */
function expressionValue(literal, env) {
  if (literal.kind !== 'Expr') return true;
  const pair = first(literal.term, env);
  if (pair === undefined) throw new InternalError(`no value for ${literal.text}`);
  return pair[0];
}

function evaluateQuery(body, ctx) {
  const env = Env.of(ctx);
  if (body.length === 1 && body[0].kind === 'Expr' && !isEqAssign(body[0].term) && !hasIteratingRef(body[0].term)) {
    const literal = body[0];
    const rows = [];
    for (const [value, e] of evaluate(literal.term, env)) {
      rows.push({ bindings: bindingsOf(e), expressions: [{ text: literal.text, value }] });
    }
    return rows;
  }
  const rows = [];
  for (const e of evalBody(body, env)) {
    const expressions = body.map((literal) => ({ text: literal.text, value: expressionValue(literal, e) }));
    rows.push({ bindings: bindingsOf(e), expressions });
  }
  return rows;
}

// rego({modules, data, input, query, strict}): the canonical JSON text of the result set of `query`.
export function rego({ modules = [], data = '{}', input = undefined, query, strict = false } = {}) {
  const parsed = (modules ?? []).map((text, index) => parseModule(text, index));
  const body = parseQuery(query);
  const program = compileProgram(parsed, body);
  const base = parseJSON(data ?? '{}');
  if (!isObject(base)) throw new InternalError('data must be an object');
  const inputValue = input === undefined ? undefined : parseJSON(input);
  const ctx = new Context({ program, data: base, input: inputValue, strict });
  const rows = evaluateQuery(program.query, ctx);
  if (strict && ctx.builtinErrors.length > 0) {
    const err = ctx.builtinErrors[0];
    throw regoError(err.code, err.message);
  }
  return resultSet(rows);
}
