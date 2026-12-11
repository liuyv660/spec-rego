// The parser core's rule reader (leaf L003-parser): one Rule node, with its else chain.
// DESIGN.md "The parser" and "The AST". A rule is [default] <ref>[(<args>)] [contains <term> | := <term> |
// = <term>] [if] [{ <body> } | <literal>] [else ...].... An else may only follow a rule, or an else, that has
// an if (a body): p := 1 else := 2 is a parse error, and so is a second else after an else with only a value.
// An else's own if comes after its value: else := 2 if { ... }.

import { parseArgList } from './terms.js';

function isGround(term) {
  return term.kind === 'Scalar';
}

function ruleKind(head, args, hasContains) {
  if (args !== null) return 'function';
  const path = head.path;
  for (let i = 0; i < path.length - 1; i++) {
    if (!isGround(path[i])) return 'ref';
  }
  if (hasContains) return 'set';
  if (path.length > 0 && !isGround(path[path.length - 1])) return 'object';
  return 'complete';
}

// parseElse(p, kind, ref, args, key, index): the else rule at the parser's position (the `else` was not yet
// consumed), with whether it has an if (a body) — only an else with an if may be followed by another else.
function parseElse(p, kind, ref, args, key, index) {
  const elseStart = p.mark();
  p.next();
  let elseValue = null;
  let elseAssign = false;
  if (p.accept('=')) {
    elseValue = p.parseTerm(0, false);
  } else if (p.accept(':=')) {
    elseAssign = true;
    elseValue = p.parseTerm(0, false);
  }
  let elseBody = [];
  let elseHasBody = false;
  if (p.accept('if')) {
    elseHasBody = true;
    elseBody = p.parseRuleBody();
  } else if (elseValue === null) {
    p.fail('else needs a value or a body');
  }
  const elseRule = {
    kind,
    text: '',
    default: false,
    ref,
    args,
    key,
    value: elseValue,
    assign: elseAssign,
    body: elseBody,
    else: null,
    module: index,
  };
  elseRule.text = p.text(elseStart);
  return { rule: elseRule, hasBody: elseHasBody };
}

// parseRule(p, index): the Rule node at the parser's position, the module at `index` of `modules` (its rules carry
// it as `module`, and a located message names it module-<index>.rego).
export function parseRule(p, index) {
  const start = p.mark();
  const isDefault = p.accept('default') !== null;
  const first = p.peek();
  if (first.type !== 'ident') p.fail('expected a rule name');
  p.next();
  const head = { kind: 'Var', text: first.text, name: first.value };
  const ref = p.parseHeadRef(head, start);
  let args = null;
  if (p.at('(') && !p.peek().nl) {
    p.next();
    args = parseArgList(p);
  }
  let key = null;
  let value = null;
  let assign = false;
  let hasContains = false;
  if (p.accept('contains')) {
    hasContains = true;
    key = p.parseTerm(0, false);
  } else if (p.accept(':=')) {
    assign = true;
    value = p.parseTerm(0, false);
  } else if (p.accept('=')) {
    value = p.parseTerm(0, false);
  }
  if (isDefault && hasContains) p.fail('illegal default rule (must have a value)');
  const kind = ruleKind(ref, args, hasContains);
  if (kind === 'object') key = ref.path[ref.path.length - 1];
  let body = [];
  let hasBody = false;
  if (p.accept('if')) {
    hasBody = true;
    body = p.parseRuleBody();
  } else if (p.at('{')) {
    p.fail('a rule with a body needs if');
  }
  const rule = {
    kind,
    text: '',
    default: isDefault,
    ref,
    args,
    key,
    value,
    assign,
    body,
    else: null,
    module: index,
  };
  let tail = rule;
  let tailHasBody = hasBody;
  while (p.at('else')) {
    if (!tailHasBody) p.fail('unexpected else keyword');
    const { rule: elseRule, hasBody: elseHasBody } = parseElse(p, kind, ref, args, key, index);
    tail.else = elseRule;
    tail = elseRule;
    tailHasBody = elseHasBody;
  }
  rule.text = p.text(start);
  return rule;
}
