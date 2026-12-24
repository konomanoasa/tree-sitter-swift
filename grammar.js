import { identifierExtras, identifierHeads } from "./unicode/characters.js";
import { characterRanges } from "./unicode/ranges.js";

function separated(item, separator) {
  return seq(item, repeat(seq(separator ?? ",", item)));
}

function commaList(item) {
  return seq(separated(item), optional(","));
}

function joined(text) {
  return token.immediate(prec(-1, text));
}

function rename(rule, node) {
  return alias(rule.content ?? rule, node.content ? sym(node.value) : node);
}

function nominal(
  $,
  keyword,
  body,
  generics = $.generic_parameter_clause,
  inheritance = $.inheritance_clause,
) {
  return seq(
    keyword,
    field("name", $._identifier),
    optional(generics),
    optional(inheritance),
    optional($.generic_where_clause),
    field("body", body),
  );
}

function functionHead($, parameters = $.parameter_clause) {
  return seq(
    "func",
    field("name", choice($._identifier, $.operator_name)),
    optional($.generic_parameter_clause),
    field("parameters", parameters),
    declarationEffects($),
  );
}

function initializerHead($, parameters = $.parameter_clause) {
  return seq(
    optional($._member_declaration_prefix),
    "init",
    optional(choice("!", "?")),
    optional($.generic_parameter_clause),
    field("parameters", parameters),
    declarationEffects($),
    optional($.generic_where_clause),
  );
}

function block($, items, open) {
  return seq(open ?? "{", optional($._line_break), items, "}");
}

function separatedItem($, item, directive) {
  return choice(seq(item, $._separator), seq(directive, $._line_break));
}

function listItems(leading, last) {
  return choice(prec(-1, leading), seq(optional(leading), last));
}

function itemList($, item, directive) {
  return listItems(
    repeat1(separatedItem($, item, directive)),
    choice(item, directive),
  );
}

function member($, base, suffix) {
  return seq(field("base", base), alias($._member_dot, "."), suffix);
}

function namedMember($) {
  const name = choice(
    field("member", $._named_member),
    seq($.module_selector, field("member", $._member_name)),
  );
  return choice(
    member($, $._number, name),
    member($, choice($._non_numeric_postfix, $.super_expression), name),
  );
}

function memberReference($, name = (member) => member) {
  return choice(
    name(alias("self", $.identifier)),
    seq(
      choice(
        name($._named_member),
        seq($.module_selector, name($._member_name)),
      ),
      optional($.argument_names),
      optional($.generic_argument_clause),
    ),
  );
}

function tupleIndex($) {
  return alias($._tuple_index, $.integer_literal);
}

function namedCallee($) {
  return choice(
    $._reference_name,
    $._projection,
    $.self_expression,
    rename($.named_member, $.member_expression),
  );
}

function compoundName($, name) {
  return seq(field("base", name), $.argument_names);
}

function typeName($) {
  return choice(
    $._type_reference,
    rename($.qualified_type_name, $.qualified_type),
  );
}

function qualifiedName(
  $,
  base,
  { dot = $._member_dot, member = $.type_identifier } = {},
) {
  return seq(field("base", base), alias(dot, "."), field("member", member));
}

function keyPathRoot($) {
  return choice(
    $._key_path_base,
    rename($.qualified_key_path_root, $.qualified_type),
  );
}

function inlineArrayHead($) {
  return seq(
    "[",
    choice(
      seq(field("count", $._type), alias($._inline_of, "of")),
      seq(field("count", $._integer_count), alias($._integer_of, "of")),
    ),
    field("element", $._type_argument),
  );
}

function typeSuffixRules(prefix, base) {
  return {
    [`${prefix}qualified_type`]: ($) =>
      prec.left(
        4,
        qualifiedName($, $[base], {
          member: choice(
            $.type_identifier,
            rename($.self_type_identifier, $.type_identifier),
          ),
        }),
      ),
    [`${prefix}metatype_type`]: ($) =>
      prec.left(
        5,
        seq(
          field("base", $[base]),
          alias($._member_dot, "."),
          choice("Type", "Protocol"),
        ),
      ),
    [`${prefix}optional_type`]: ($) =>
      prec.left(4, seq($[base], alias($._type_question, "?"))),
  };
}

function unwrappedType($, base) {
  return prec.left(4, seq(base, alias($._type_exclamation, "!")));
}

function effects(throwing) {
  return choice(seq("async", optional(throwing)), throwing);
}

function declarationEffects($) {
  return optional(seq(optional($._before_effects), $.function_effects));
}

function optionalBody($, block = $.code_block) {
  return optional(seq(optional($._before_body), field("body", block)));
}

function upcast($) {
  return seq(field("operator", "as"), field("operand", $._type));
}

function resultBlock($) {
  return alias($.result_block, $.code_block);
}

function subscriptHead($, prefix, parameters) {
  return seq(
    optional(prefix),
    "subscript",
    optional($.generic_parameter_clause),
    field("parameters", parameters),
    field("result", $.return_clause),
    optional($.generic_where_clause),
  );
}

function subscript(
  $,
  prefix,
  body,
  parameters = alias($.subscript_parameters, $.parameter_clause),
) {
  return seq(
    subscriptHead($, prefix, parameters),
    field(
      "body",
      body ??
        choice(
          alias($.getter_block, $.code_block),
          alias($.subscript_block, $.accessor_block),
        ),
    ),
  );
}

function accessorPrefix($, ...modifiers) {
  return choice(
    $._attributes,
    seq(
      optional($._attributes),
      choice("mutating", "nonmutating", ...modifiers),
    ),
  );
}

function accessor($, kind, ...body) {
  const prefix =
    kind === "borrow"
      ? accessorPrefix($, "borrowing")
      : kind === "mutate"
        ? accessorPrefix($)
        : $._accessor_prefix;
  return seq(optional(prefix), kind, ...body);
}

function coroutineAccessor($, kind) {
  return accessor($, kind, alias($.yield_code_block, $.code_block));
}

function namedAccessor($, kind) {
  return seq(
    optional($._accessor_prefix),
    seq(kind, optional(seq("(", $._identifier, ")"))),
    $.code_block,
  );
}

function accessorOpen($) {
  return alias($._accessor_open, "{");
}

function initializedOpen($) {
  return seq($._before_initialized, "{");
}

function accessorBlocks() {
  const rules = {};
  function list(kinds) {
    const name = `_accessors_${kinds.join("_")}`;
    if (rules[name]) return name;
    const alternatives = kinds.map((kind, i) => {
      const prefix = kinds.length > 1 ? list(kinds.toSpliced(i, 1)) : null;
      return ($) => {
        const item = alias($[`${kind}_accessor`], $.accessor_declaration);
        return prefix ? seq($[prefix], item) : item;
      };
    });
    rules[name] = ($) => choice(...alternatives.map((rule) => rule($)));
    return name;
  }
  function accessorList(sets, open) {
    const names = sets.map(list);
    return ($) =>
      seq(open ? open($) : "{", choice(...names.map((name) => $[name])), "}");
  }
  const observers = [["will"], ["did"], ["will", "did"]];
  const borrowing = [["borrow"], ["borrow", "mutate"]];
  const coroutines = [["coroutine"], ["coroutine", "modify"]];
  const reads = [
    ["read"],
    ["read", "set"],
    ["read", "modify"],
    ["read", "set", "modify"],
    ["read", "address"],
  ];
  const accessors = [...reads, ...borrowing];
  const initialized = (sets) => sets.map((kinds) => [...kinds, "init"]);
  return {
    nonmember_accessors: accessorList([["effectful"], ...reads], accessorOpen),
    accessor_block: accessorList(
      [["effectful"], ...accessors, ...initialized(accessors)],
      accessorOpen,
    ),
    initialized_accessors: accessorList(
      initialized(accessors),
      initializedOpen,
    ),
    inferred_accessors: accessorList(
      initialized([...borrowing, ...coroutines]),
      initializedOpen,
    ),
    initialized_observers: accessorList(observers, initializedOpen),
    observer_block: accessorList(observers),
    subscript_block: accessorList([["effectful"], ...accessors], accessorOpen),
    ...rules,
  };
}

const ambiguousModifiers = [
  "mutating",
  "nonmutating",
  "weak",
  "prefix",
  "infix",
  "postfix",
  "isolated",
  "borrowing",
  "consuming",
  "__consuming",
];

const contextualNames = [
  ...ambiguousModifiers,
  "unowned",
  "async",
  "actor",
  "macro",
  "copy",
  "consume",
  "unsafe",
  "sending",
  "__owned",
  "__shared",
  "discard",
];

const accessModifiers = [
  "private",
  "fileprivate",
  "internal",
  "package",
  "public",
  "open",
];

function names($, word, contextual = $._contextual_name) {
  return choice(
    contextual,
    alias(word, $.identifier),
    alias($.raw_identifier, $.identifier),
    alias($._supplementary_word, $.identifier),
  );
}

function boundName($, name = $._identifier) {
  return choice(name, alias("self", $.identifier));
}

function borrowedName($) {
  const name = choice(boundName($), $._projection);
  return seq("borrowing", $._ownership_operand, name);
}

function tuplePattern(element) {
  return seq("(", optional(commaList(element)), ")");
}

function tuplePatternElement($, pattern) {
  return seq(
    optional(seq(field("label", $._identifier), ":")),
    field("pattern", pattern),
  );
}

function conditionVariable($) {
  return choice(
    boundName($, $._condition_name),
    rename($.borrowed_variable, $.value_binding_pattern),
    $._projection,
  );
}

function conditionPattern($) {
  return choice(
    conditionVariable($),
    $.wildcard_pattern,
    alias($.condition_tuple, $.tuple_pattern),
  );
}

function onlyPattern(rule) {
  return prec.dynamic(10000, rule);
}

function optionalPattern($, operand) {
  return seq(operand, alias($._attached_question, "?"));
}

function ifBranch($, expression) {
  const block = expression ? rename($.value_block, $.code_block) : $.code_block;
  const next = expression ? $.if_expression : $.if_statement;
  const alternative = seq("else", field("alternative", choice(next, block)));
  return prec.right(
    seq(
      "if",
      $._conditions,
      field("consequence", block),
      expression ? alternative : optional(alternative),
    ),
  );
}

function switchRules(prefix, items, separatedItems) {
  const cases = `_${prefix}switch_cases`;
  const clause = `${prefix}switch_case`;
  const fallback = `${prefix}default_case`;
  const separatedClause = `${prefix}separated_switch_case`;
  const separatedFallback = `${prefix}separated_default_case`;
  const group = `_${prefix}case_group`;
  const following = `_${prefix}following_cases`;
  const lastCase = `_${prefix}last_case`;
  const branchCases = `_${prefix}branch_cases`;
  const directives = `${prefix}conditional_switch_cases`;
  const afterCase = `${prefix}conditional_following_cases`;
  const node = ($, rule, name) => (prefix ? rename($[rule], $[name]) : $[rule]);
  const conditional = (
    $,
    rule = node($, directives, "conditional_switch_cases"),
  ) => seq(rule, optional($._switch_diagnostics));
  const entry = ($, label, last, separated) =>
    choice(
      seq(last, repeat(conditional($))),
      seq(rename($[separated], $.switch_case), optional($[following])),
      seq(rename(label, $.switch_case), $[following]),
    );
  const list = ($, last) => {
    const groups = choice(repeat1($[group]), seq(repeat($[group]), last));
    return choice(seq(repeat1(conditional($)), optional(groups)), groups);
  };
  const branches = ($, head) => {
    const branch = optional($[branchCases]);
    return seq(
      head,
      branch,
      repeat(seq($._elseif, branch)),
      optional(seq($._else, branch)),
      $._endif,
    );
  };
  return {
    [prefix ? "switch_expression" : "switch_statement"]: ($) =>
      seq(
        $._switch_head,
        block($, seq(optional($._switch_diagnostics), optional($[cases]))),
      ),
    [clause]: ($) => seq($._case_label, $[items]),
    [separatedClause]: ($) => seq($._case_label, $[separatedItems]),
    [fallback]: ($) => seq($._default_label, $[items]),
    [separatedFallback]: ($) => seq($._default_label, $[separatedItems]),
    [group]: ($) =>
      entry($, $._case_label, node($, clause, "switch_case"), separatedClause),
    [following]: ($) =>
      seq(
        conditional($, rename($[afterCase], $.conditional_switch_cases)),
        repeat(conditional($)),
      ),
    [lastCase]: ($) =>
      entry(
        $,
        $._default_label,
        rename($[fallback], $.switch_case),
        separatedFallback,
      ),
    [cases]: ($) => list($, $[lastCase]),
    [branchCases]: ($) => {
      const labels = list($, choice($[lastCase], $._bodiless_case));
      return choice(
        $.inactive_code,
        labels,
        seq($._switch_diagnostics, optional(labels)),
      );
    },
    [directives]: ($) => branches($, $._if),
    [afterCase]: ($) => branches($, $._case_if),
  };
}

function keywordNameRules(name, words, open = "_quoted_keyword_open") {
  const quoted = `quoted${name}`;
  const alternatives = (tokens) =>
    tokens.length === 1 ? tokens[0] : choice(...tokens);
  return {
    [name]: ($) =>
      choice(
        alias(alternatives(words), $.identifier),
        alias($[quoted], $.identifier),
      ),
    [quoted]: ($) =>
      seq(
        alias($[open], "`"),
        field(
          "text",
          alias(
            alternatives(words.map((word) => token.immediate(word))),
            $.identifier_text,
          ),
        ),
        token.immediate("`"),
      ),
  };
}

function conditionalDirective($, keyword, start = $._if_condition) {
  return seq(
    keyword,
    start,
    field("condition", $._directive_condition),
    $._directive_end,
  );
}

function conditionSequence($, operand, operator) {
  const term = field("operand", operand);
  return seq(
    term,
    repeat1(seq(field("operator", alias(operator, $.infix_operator)), term)),
  );
}

function predicateArguments($, argument, ...before) {
  return seq("(", ...before, alias(argument, $.argument), optional(","), ")");
}

function conditionalBlock($, branch) {
  return seq(
    branch("if_directive"),
    repeat(branch("elseif_directive")),
    optional(branch("else_directive")),
    $._endif,
  );
}

function compilationRules(prefix, items) {
  const body = ($) => optional(choice($[items], $.inactive_code));
  return {
    [`${prefix}conditional_compilation_block`]: ($) =>
      conditionalBlock($, (name) =>
        prefix ? rename($[prefix + name], $[name]) : $[name],
      ),
    [`${prefix}if_directive`]: ($) => seq($._if, body($)),
    [`${prefix}elseif_directive`]: ($) => seq($._elseif, body($)),
    [`${prefix}else_directive`]: ($) => seq($._else, body($)),
  };
}

function attributeList($) {
  return seq($._attribute, repeat($._attribute));
}

function conditionalAttributes($) {
  return alias($.conditional_attributes, $.conditional_compilation_block);
}

function conditionalAttributeRules() {
  const rules = {};
  for (const keyword of ["if", "elseif", "else"]) {
    rules[`empty_${keyword}_directive`] = ($) => $[`_${keyword}`];
    rules[`inactive_${keyword}_directive`] = ($) =>
      seq($[`_${keyword}`], $.inactive_code);
    rules[`attribute_${keyword}_directive`] = ($) =>
      seq(
        $[`_${keyword}`],
        choice(
          $._branch_attributes,
          alias($._inactive_attribute, $.inactive_code),
        ),
      );
  }
  return {
    ...rules,
    _branch_attributes: ($) =>
      choice($.attribute, seq(attributeList($), optional($.attribute))),
    conditional_attributes: ($) => seq($._attribute_branches, $._endif),
    _attribute_branches: ($) => {
      const branch = (kind, name) => alias($[`${kind}_${name}`], $[name]);
      const either = (name) =>
        choice(branch("attribute", name), branch("empty", name));
      const rest = seq(
        repeat(either("elseif_directive")),
        optional(either("else_directive")),
      );
      return choice(
        seq(branch("attribute", "if_directive"), rest),
        seq(
          branch("empty", "if_directive"),
          repeat(branch("empty", "elseif_directive")),
          choice(
            seq(branch("attribute", "elseif_directive"), rest),
            branch("attribute", "else_directive"),
          ),
        ),
      );
    },
  };
}

function argument($, value) {
  return seq(
    optional(seq(field("label", $._argument_name), ":")),
    field("value", value),
  );
}

function typeAnnotation(type) {
  return seq(":", field("type", type));
}

function parameterHead($, labeled, subscript) {
  const local = field("local_name", $._label);
  return seq(
    optional($._attributes),
    field("name", labeled ? $._named_label : $._label),
    labeled && subscript ? local : optional(local),
  );
}

function parameterRules(prefix, defaults, subscript) {
  const plain = `${prefix}parameter`;
  const labeled = `${prefix}labeled_parameter`;
  function parameter($, label) {
    const kind = subscript ? "subscript" : "parameter";
    const annotation = (name) =>
      alias($[`signature_${name}_annotation`], $.type_annotation);
    return seq(
      parameterHead($, label, subscript),
      choice(
        defaults
          ? seq(annotation(kind), optional($._default_value))
          : annotation(kind),
        annotation(`required_${kind}`),
      ),
    );
  }
  return {
    [prefix ? `${prefix}parameters` : "parameter_clause"]: ($) => {
      const variadics = seq(
        alias($.variadic_parameter, $.parameter),
        repeat(
          seq(
            ",",
            alias(
              subscript ? $.labeled_subscript_variadic : $.labeled_variadic,
              $.parameter,
            ),
          ),
        ),
      );
      const regular = choice(
        prefix ? alias($[plain], $.parameter) : $.parameter,
        seq(variadics, ",", alias($[labeled], $.parameter)),
      );
      return seq(
        "(",
        repeat(seq(regular, ",")),
        optional(choice(regular, seq(variadics, optional(",")))),
        ")",
      );
    },
    [plain]: ($) => parameter($, false),
    [labeled]: ($) => parameter($, true),
  };
}

function variadicParameter($, labeled, subscript) {
  return seq(
    parameterHead($, labeled, subscript),
    alias($.signature_variadic_annotation, $.type_annotation),
    "...",
  );
}

function closureHead($) {
  return seq(
    optional($._attributes),
    choice(
      field("name", choice($._label, $._projection)),
      seq(field("name", "_"), field("local_name", $._label)),
    ),
  );
}

function functionTypeRules(parameters, result) {
  return {
    function_type: ($) =>
      prec.right(1, seq($._function_head, field("result", result($)))),
    _function_head: ($) =>
      seq(
        field("parameters", rename($[parameters], $.tuple_type)),
        optional(alias($.plain_effects, $.function_effects)),
        alias($._function_arrow, "->"),
      ),
  };
}

function functionParameterLabel($) {
  return seq("_", optional(choice("_", $._element_label)), ":");
}

function modifiedParameter($, guard, qualified) {
  return seq(guard, field("type", rename(qualified, $.attributed_type)));
}

function parameterPack($) {
  return choice(
    rename($.pack_expansion_type, $.pack_type),
    rename($.parameter_pack, $.pack_type),
  );
}

function packExpansion(...types) {
  return prec.right(1, seq("repeat", choice(...types)));
}

function parameterAnnotation($, defaults) {
  return seq(
    ":",
    choice(
      field(
        "type",
        choice(
          $._declared_type,
          $._parameter_attributes_type,
          defaults ? $._grouped_defaultable_type : $._grouped_parameter_type,
          ...(defaults ? [] : [parameterPack($)]),
        ),
      ),
      modifiedParameter($, $._parameter_specifiers, $.qualified_parameter),
      modifiedParameter(
        $,
        defaults ? $._defaultable_inout_specifiers : $._inout_specifiers,
        $.qualified_inout,
      ),
    ),
  );
}

function groupedType($, name) {
  return rename($[`grouped_${name}`], $.tuple_type);
}

function groupedTypes(name, content, attributes) {
  const element = `${name}_element`;
  const group = `_grouped_${name}`;
  const attributed = `attributed_grouped_${name}`;
  return {
    [`grouped_${name}`]: ($) =>
      seq("(", rename($[element], $.tuple_type_element), optional(","), ")"),
    ...(attributes ? { [attributed]: ($) => prec(1, attributes($)) } : {}),
    [group]: ($) =>
      attributes
        ? choice(groupedType($, name), rename($[attributed], $.attributed_type))
        : groupedType($, name),
    [element]: ($) => $[`_${element}`],
    [`_${element}`]: ($) => choice(field("type", $[group]), content($)),
  };
}

const functionParameterElements = [
  "parameter_element",
  "inout_element",
  "subscript_element",
  "result_element",
];

function qualifiedType(name, type, qualifier = ($) => $._qualifier) {
  return {
    [name]: ($) =>
      prec.right(
        1,
        seq(qualifier($), choice(type($), rename($[name], $.attributed_type))),
      ),
  };
}

function resultTypes(prefix, type) {
  const qualified = `${prefix}qualified_result`;
  return {
    [`_${prefix}result_type`]: ($) =>
      choice(
        $[type],
        $._grouped_result,
        seq($._result_specifiers, rename($[qualified], $.attributed_type)),
      ),
    ...qualifiedType(qualified, ($) => choice($[type], $._grouped_result)),
  };
}

function subscriptTypes(prefix, type) {
  return qualifiedType(`${prefix}qualified_subscript`, ($) =>
    choice($[type], $._parameter_attributes_type, $._grouped_subscript_type),
  );
}

function parameterTypes(prefix, type, inoutQualifier) {
  return {
    ...qualifiedType(
      `${prefix}qualified_inout`,
      ($) => $[type],
      inoutQualifier,
    ),
    ...qualifiedType(`${prefix}qualified_parameter`, ($) =>
      choice($[type], $._parameter_attributes_type, $._grouped_parameter_type),
    ),
  };
}

function headClosure($) {
  return prec.dynamic(30000, $._before_trailing_closure);
}

function trailingClosures($, callee, bareMacro = false) {
  return seq(
    field("function", callee),
    bareMacro ? $._before_macro_closure : optional(headClosure($)),
    field("closure", $.closure_expression),
    repeat($.labeled_closure),
  );
}

function builtinHead($, pound) {
  return seq(alias(pound, "#"), field("name", alias($._word, $.identifier)));
}

function macroRules(scope, prefix) {
  const expansion = `${scope}_macro_expansion`;
  const call = `${scope}_macro_call`;
  return {
    [expansion]: ($) => seq(prefix($), $._macro_body),
    [call]: ($) => trailingClosures($, alias($[expansion], $.macro_expansion)),
    [`_${scope}_macro`]: ($) =>
      choice(
        alias($[expansion], $.macro_expansion),
        alias($[call], $.trailing_closure_call),
      ),
  };
}

function memberRules(scope, declarations) {
  const members = `_${scope}_members`;
  const item = `_${scope}_member_item`;
  return {
    [members]: ($) =>
      itemList($, $[item], field("member", $.source_location_directive)),
    [item]: ($) =>
      field(
        "member",
        choice(
          ...declarations($),
          alias(
            $[`${scope}_conditional_compilation_block`],
            $.conditional_compilation_block,
          ),
        ),
      ),
    ...compilationRules(`${scope}_`, members),
  };
}

function regexNameDelimiters(rule) {
  return [rule("<", ">"), rule("'", "'")];
}

function regexPair(open, close, ...body) {
  return seq(field("opening", open), ...body, field("closing", close));
}

function regexBraces(...body) {
  return regexPair(joined("{"), joined("}"), ...body);
}

function regexParentheses($, open, ...body) {
  return regexPair(alias(open, "("), alias($._regex_group_close, ")"), ...body);
}

function regexGroup($, ...body) {
  return regexParentheses($, $._regex_group_open, ...body);
}

function regexCondition($, ...body) {
  return regexParentheses($, $._regex_condition_open, ...body);
}

function regexDigits(pattern, node) {
  return field("digits", alias(joined(pattern), node));
}

function regexBranches($, left, right) {
  const space = optional($.regex_verbose_whitespace);
  const branch = (name) => seq(field(name, $.regex_concatenation), space);
  return seq(
    space,
    optional(branch(left)),
    optional(seq("|", space, optional(branch(right)))),
  );
}

const regexGroupKinds = [
  ["atomic_group", ">", "atomic"],
  ["positive_lookahead_assertion", "=", "pla", "positive_lookahead"],
  ["negative_lookahead_assertion", "!", "nla", "negative_lookahead"],
  ["positive_lookbehind_assertion", "<=", "plb", "positive_lookbehind"],
  ["negative_lookbehind_assertion", "<!", "nlb", "negative_lookbehind"],
  [
    "non_atomic_positive_lookahead_assertion",
    "*",
    "napla",
    "non_atomic_positive_lookahead",
  ],
  [
    "non_atomic_positive_lookbehind_assertion",
    "<*",
    "naplb",
    "non_atomic_positive_lookbehind",
  ],
  ["script_run_group", "", "sr", "script_run"],
  ["atomic_script_run_group", "", "asr", "atomic_script_run"],
];

function regexGroupRules() {
  return Object.fromEntries(
    regexGroupKinds.map(([name, symbol, ...words]) => [
      `regex_${name}`,
      ($) => {
        const spelled = seq(
          alias($._regex_kind_start, "*"),
          choice(...words.map((word) => joined(word))),
          joined(":"),
        );
        return regexGroup(
          $,
          symbol
            ? choice(seq("?", field("operator", joined(symbol))), spelled)
            : spelled,
          optional($._regex_body),
        );
      },
    ]),
  );
}

function regexCharacter($, type, quoted = false) {
  return choice(
    quoted ? alias($._regex_quoted_character, type) : type,
    alias($.regex_partial_character, type),
  );
}

function regexQuote($, inClass) {
  const character = regexCharacter(
    $,
    inClass ? $.regex_class_character : $.regex_literal_character,
    true,
  );
  return seq(
    $.regex_quote_start,
    inClass ? repeat1(character) : repeat(character),
    inClass
      ? $.regex_quote_end
      : choice($.regex_quote_end, $._regex_quote_boundary),
  );
}

const regexCalloutQuotes = [
  ["'", "single"],
  ['"', "double"],
  ["\x60", "backtick"],
  ["^", "caret"],
  ["%", "percent"],
  ["#", "hash"],
  ["$", "dollar"],
  ["{", "brace"],
];

function regexRange($, start) {
  return seq(
    field("start", start),
    repeat($._regex_trivia),
    field("operator", alias($._regex_range_dash, "-")),
    repeat($._regex_trivia),
    field(
      "end",
      choice(
        $._regex_endpoint,
        alias($._regex_member_dash, $.regex_class_character),
      ),
    ),
  );
}

function regexBinaryClass($, operator) {
  return prec.left(
    seq(
      field("left", $._regex_set),
      repeat($._regex_trivia),
      field("operator", token.immediate(operator)),
      repeat($._regex_trivia),
      field("right", $._regex_class_operand),
    ),
  );
}

function regexDirective($, name) {
  return regexGroup(
    $,
    "*",
    field("name", alias(name, $.regex_directive_name)),
    optional(seq(joined(":"), field("argument", $.regex_directive_argument))),
  );
}

function regexCapture($, balancing) {
  const name = field("name", alias($._regex_capture_name, $.regex_group_name));
  const contents = balancing
    ? seq(optional(name), joined("-"), field("subtract", $.regex_group_name))
    : name;
  return regexGroup(
    $,
    choice(
      seq(
        choice("?", alias($._regex_python_prefix, "?P")),
        joined("<"),
        contents,
        joined(">"),
      ),
      seq("?", joined("'"), contents, joined("'")),
    ),
    optional($._regex_body),
  );
}

const identifierHead = characterRanges(identifierHeads);
const identifierNonDigit = identifierHead + characterRanges(identifierExtras);
const identifierCharacters = `${identifierNonDigit}0-9`;

function controlTransfer($, keyword, operand) {
  return prec.right(seq(keyword, $._after_transfer, optional(operand)));
}

function jumpLabel($) {
  return field("label", $._referenced_name);
}

function attribute($, at, ...args) {
  return prec.right(
    seq(
      alias(at, "@"),
      field("name", alias($.builtin_attribute_name, $.type_identifier)),
      ...args,
    ),
  );
}

function attributeArguments($, content, before = $._attached) {
  return seq(before, "(", content, ")");
}

function macroRole($, role) {
  return seq(role, optional(seq(",", repeat1($._attribute_token))));
}

function builtinAttribute($, name, optionalArguments = false) {
  const args = alias($[`${name}_arguments`], $.attribute_arguments);
  return attribute(
    $,
    $[`_${name}_at`],
    optionalArguments ? optional(args) : args,
  );
}

function platformVersions($) {
  const wildcard = seq(
    alias("*", $.operator_name),
    optional($._availability_version),
  );
  return seq(
    repeat(seq(wildcard, ",")),
    $.availability_argument,
    repeat(seq(",", choice(wildcard, $.availability_argument))),
  );
}

function abiDeclarations(scope) {
  const member = scope !== "file";
  const name = `${scope}_abi`;
  const prefix = `_${scope}_declaration_prefix`;
  return {
    [`${name}_arguments`]: ($) =>
      attributeArguments(
        $,
        choice(
          alias($[`${scope}_function_requirement`], $.function_declaration),
          alias($[`${name}_constant`], $.constant_declaration),
          alias($[`${name}_variable`], $.variable_declaration),
          ...(member
            ? [
                alias($.protocol_initializer, $.initializer_declaration),
                alias($[`${name}_subscript`], $.subscript_declaration),
              ]
            : []),
        ),
      ),
    [`${scope}_function_requirement`]: ($) =>
      seq(
        optional($[prefix]),
        functionHead($, alias($.protocol_parameters, $.parameter_clause)),
        optional(field("result", alias($.function_result, $.return_clause))),
        optional($.generic_where_clause),
      ),
    [`${name}_constant`]: ($) =>
      seq(
        optional($[prefix]),
        "let",
        alias($.typed_property, $.pattern_binding),
      ),
    [`${name}_variable`]: ($) =>
      seq(
        optional($[prefix]),
        "var",
        alias($.typed_property, $.pattern_binding),
      ),
    ...(member && {
      [`${name}_subscript`]: ($) =>
        subscriptHead(
          $,
          $[prefix],
          alias($.protocol_subscript_parameters, $.parameter_clause),
        ),
    }),
  };
}

function constPrefix($, member, guard = $._const_modifiers) {
  return seq(
    optional(
      choice(
        $._before_modifiers,
        member ? $._attributes : $._statement_attributes,
      ),
    ),
    guard,
    $._modifier_list,
  );
}

function declarationPrefixes(scope, guard, attributed = guard) {
  const prefix = scope ? `_${scope}_` : "_";
  const modifiers = `${prefix}modifiers_prefix`;
  const attributes = `${prefix}attributes_prefix`;
  return {
    [modifiers]: ($) =>
      seq(optional($._before_modifiers), $[guard], $._modifier_list),
    [attributes]: ($) =>
      seq(
        scope === "" || scope === "file"
          ? $._statement_attributes
          : $._attributes,
        optional(seq($[attributed], $._modifier_list)),
      ),
    [`${prefix}declaration_prefix`]: ($) => choice($[modifiers], $[attributes]),
  };
}

const declarationBodies = {
  function_declaration: ($) =>
    prec.right(
      seq(
        functionHead($),
        choice(
          seq(optional($.generic_where_clause), optionalBody($)),
          seq(
            field("result", alias($.function_result, $.return_clause)),
            optional($.generic_where_clause),
            optionalBody($, resultBlock($)),
          ),
        ),
      ),
    ),
  typealias_declaration: ($) =>
    seq(
      "typealias",
      field("name", $._identifier),
      optional($.generic_parameter_clause),
      alias($._equal, "="),
      field("type", $._concrete_type),
      optional($.generic_where_clause),
    ),
  struct_declaration: ($) => nominal($, "struct", $.member_block),
  class_declaration: ($) =>
    nominal($, "class", alias($.class_block, $.member_block)),
  actor_declaration: ($) =>
    nominal(
      $,
      seq("actor", optional(choice($._before_name, $._before_declaration))),
      alias($.class_block, $.member_block),
    ),
  enum_declaration: ($) => nominal($, "enum", $.enum_member_block),
  protocol_declaration: ($) =>
    nominal(
      $,
      "protocol",
      alias($.protocol_block, $.member_block),
      $.primary_associated_type_list,
      alias($.protocol_inheritance, $.inheritance_clause),
    ),
  macro_declaration: ($) =>
    seq(
      "macro",
      optional($._before_name),
      field("name", $._identifier),
      optional($.generic_parameter_clause),
      field("parameters", $.parameter_clause),
      optional($.return_clause),
      optional(seq(alias($._equal, "="), field("definition", $._expression))),
      optional($.generic_where_clause),
    ),
};

function variableBody($, member) {
  const initialized = (property, accessors) =>
    seq(
      rename(property, $.pattern_binding),
      field(
        "body",
        choice(
          alias($.initialized_observers, $.accessor_block),
          ...(member ? [alias(accessors, $.accessor_block)] : []),
        ),
      ),
    );
  return prec.right(
    seq(
      "var",
      choice(
        separated($._binding_group),
        initialized($.initialized_property, $.initialized_accessors),
        initialized($.inferred_property, $.inferred_accessors),
        seq(
          rename($.typed_property, $.pattern_binding),
          field("body", member ? $._member_property_body : $._property_body),
        ),
      ),
    ),
  );
}

function binding($, pattern, initialized = false) {
  const annotation = field("type_annotation", $.type_annotation);
  const value = seq(optional(annotation), $._initializer);
  return seq(
    field("pattern", pattern),
    initialized ? value : choice(annotation, value),
  );
}

const bindingBodies = {
  constant_declaration: ($) =>
    seq(
      optional(prec.dynamic(3, seq("async", optional($._before_declaration)))),
      "let",
      separated($._binding_group),
    ),
  variable_declaration: ($) => variableBody($, false),
};

const declarations = { ...declarationBodies, ...bindingBodies };

function scopedDeclarations(scope, definitions) {
  const rules = {};
  const prefix = scope ? `_${scope}_declaration_prefix` : "_declaration_prefix";
  for (const [name, rule] of Object.entries(definitions)) {
    const member = scope === "member" || scope === "class";
    const body =
      member && name === "variable_declaration"
        ? "_member_variable_body"
        : `_${name}_body`;
    if (!scope) rules[body] = rule;
    rules[scope ? `${scope}_${name}` : name] = ($) => {
      const declaration = seq(optional($[prefix]), $[body]);
      if (name === "constant_declaration")
        return choice(
          declaration,
          seq(
            constPrefix($, member),
            "let",
            member
              ? separated(rename($.initialized_binding, $.pattern_binding))
              : $._const_bindings,
          ),
        );
      if (name !== "variable_declaration") return declaration;
      const start = scope ? `_${scope}_` : "_";
      const observed = (property) =>
        member
          ? []
          : [
              seq(
                "var",
                rename(property, $.pattern_binding),
                field("body", alias($.observer_block, $.accessor_block)),
              ),
            ];
      const variable = choice(
        seq(
          optional($[`${start}modifiers_prefix`]),
          choice($[body], ...observed($.observed_property)),
        ),
        seq(
          $[`${start}attributes_prefix`],
          choice(
            $[body],
            ...observed($.typed_property),
            seq(
              "var",
              rename($.shared_binding, $.pattern_binding),
              optional(
                field("body", alias($.initialized_observers, $.accessor_block)),
              ),
            ),
          ),
        ),
      );
      if (member) return variable;
      const discard = choice(
        rename($.empty_binding, $.pattern_binding),
        rename($.discard_binding, $.pattern_binding),
      );
      return choice(
        variable,
        seq(constPrefix($, false), "var", separated(discard)),
      );
    };
  }
  if (scope)
    rules[`_${scope}_declaration`] = ($) =>
      choice(
        ...Object.keys(definitions).map((name) =>
          alias($[`${scope}_${name}`], $[name]),
        ),
        ...(scope === "file"
          ? [
              $.import_declaration,
              $.extension_declaration,
              $.operator_declaration,
              $.precedencegroup_declaration,
              $._file_macro,
            ]
          : []),
      );
  return rules;
}

const statementRules = {
  _leading_items: ($) => repeat1(separatedItem($, $._item, $._directive)),
  _items: ($) => listItems($._leading_items, choice($._item, $._directive)),
  _result_items: ($) => $._items,
  _item: ($) => choice($._plain_statement, $._declaration, $._full_expression),
  code_block: ($) => block($, optional($._items)),
  _directive: ($) => choice($._line_directive, $.conditional_compilation_block),
  _plain_statement: ($) =>
    choice(
      $.if_statement,
      $.switch_statement,
      $.guard_statement,
      $.while_statement,
      $.repeat_while_statement,
      $.for_statement,
      $.labeled_statement,
      $.return_statement,
      $.discard_statement,
      $.throw_statement,
      $.break_statement,
      $.continue_statement,
      $.fallthrough_statement,
      $.defer_statement,
      $.do_statement,
    ),
  if_statement: ($) => ifBranch($, false),
  guard_statement: ($) =>
    seq("guard", $._conditions, "else", field("body", $.code_block)),
  while_statement: ($) =>
    seq("while", $._conditions, field("body", $.code_block)),
  repeat_while_statement: ($) =>
    seq(
      "repeat",
      $._after_keyword,
      $._before_control_body,
      field("body", $.code_block),
      optional($._before_while),
      "while",
      $._after_control_keyword,
      field("condition", $._expression),
    ),
  for_statement: ($) => seq($._for_head, field("body", $.code_block)),
  ...switchRules("", "_items", "_leading_items"),
  labeled_statement: ($) =>
    seq(
      field("label", choice($._identifier, alias("await", $.identifier))),
      ":",
      choice(
        $.for_statement,
        $.while_statement,
        $.repeat_while_statement,
        $.if_statement,
        $.switch_statement,
        $.do_statement,
      ),
    ),
  return_statement: ($) => controlTransfer($, "return", $._value),
  break_statement: ($) => controlTransfer($, "break", jumpLabel($)),
  continue_statement: ($) => controlTransfer($, "continue", jumpLabel($)),
  do_statement: ($) =>
    prec.right(
      choice(
        seq("do", field("body", $.code_block), repeat($.catch_clause)),
        seq(
          "do",
          alias($._plain_throws, $.throws_clause),
          field("body", $.code_block),
          repeat1($.catch_clause),
        ),
      ),
    ),
  catch_clause: ($) => seq($._catch_head, field("body", $.code_block)),
  ...compilationRules("", "_result_items"),
};

const valueRules = {
  _declaration: ($) =>
    choice(...Object.keys(declarations).map((name) => $[name]), $._local_macro),
  _binding_group: ($) =>
    choice(
      $.pattern_binding,
      rename($.empty_binding, $.pattern_binding),
      rename($.initialized_property, $.pattern_binding),
      rename($.inferred_property, $.pattern_binding),
      seq(
        repeat(seq(rename($.shared_binding, $.pattern_binding), ",")),
        rename($.typed_property, $.pattern_binding),
      ),
    ),
  ...scopedDeclarations("", bindingBodies),
  _const_bindings: ($) =>
    separated(
      choice(
        rename($.empty_binding, $.pattern_binding),
        rename($.initialized_binding, $.pattern_binding),
        rename($.discard_binding, $.pattern_binding),
      ),
    ),
  _initializer: ($) => seq(alias($._equal, "="), field("value", $._value)),
  initialized_binding: ($) => binding($, $._named_pattern, true),
  discard_binding: ($) => binding($, $._discard_pattern),
  pattern_binding: ($) =>
    binding($, choice($.wildcard_pattern, $.tuple_pattern)),
  initialized_property: ($) =>
    seq(
      field("pattern", $._identifier),
      field("type_annotation", $.type_annotation),
      $._initializer,
    ),
  inferred_property: ($) =>
    seq(field("pattern", $._identifier), $._initializer),
  _conditions: ($) =>
    seq(
      $._after_control_keyword,
      field("conditions", $.condition_list),
      $._before_control_body,
    ),
  condition_list: ($) => {
    const binding = choice($.optional_binding_condition, $.case_condition);
    const condition = choice(
      $._expression,
      $.availability_condition,
      rename($.symbol_condition, $.macro_expansion),
    );
    return seq(
      repeat(
        choice(seq(condition, ","), seq(binding, ",", $._after_binding_comma)),
      ),
      choice(condition, binding),
    );
  },
  optional_binding_condition: ($) =>
    choice(
      seq(
        choice("let", "var"),
        field("pattern", conditionPattern($)),
        optional($.type_annotation),
        $._condition_initializer,
      ),
      seq(
        choice("let", "var"),
        field("pattern", conditionVariable($)),
        optional($.type_annotation),
      ),
    ),
  _condition_initializer: ($) =>
    seq(
      alias($._equal, "="),
      field("value", choice($._expression, $._conditional_value)),
    ),
  case_condition: ($) =>
    seq(
      "case",
      $._after_keyword,
      choice(
        seq(
          rename($.case_variable, $.value_binding_pattern),
          optional($.type_annotation),
          optional($._case_initializer),
        ),
        seq(
          $._matching_pattern,
          optional($.type_annotation),
          $._case_initializer,
        ),
      ),
    ),
  _case_initializer: ($) =>
    seq(alias($._equal, "="), choice($._expression, $._conditional_value)),
  if_expression: ($) => ifBranch($, true),
  value_block: ($) => block($, $._branch_value),
  _leading_directives: ($) => repeat1(seq($._directive, $._line_break)),
  _branch_value: ($) =>
    choice($._unseparated_branch_value, $._separated_branch_value),
  _unseparated_branch_value: ($) =>
    choice(
      seq(
        $._final_value,
        optional(
          seq($._separator, optional($._leading_directives), $._directive),
        ),
      ),
      $._final_directives,
    ),
  _separated_branch_value: ($) =>
    choice(
      seq($._final_value, $._separator, optional($._leading_directives)),
      seq($._final_directives, $._line_break),
    ),
  _final_value: ($) =>
    choice(
      seq(
        optional($._leading_directives),
        choice($._full_expression, $._branch_expression, $._result_value),
      ),
      seq(
        optional($._leading_items),
        choice($.throw_statement, $.fallthrough_statement),
      ),
    ),
  _final_directives: ($) =>
    choice(
      $._value_directives,
      prec.dynamic(
        -1,
        seq(
          optional($._leading_items),
          $._item,
          $._separator,
          $._value_directives,
        ),
      ),
    ),
  _value_directives: ($) => {
    const block = rename(
      $.value_conditional_compilation_block,
      $.conditional_compilation_block,
    );
    return seq(
      repeat(seq($._line_directive, $._line_break)),
      block,
      repeat(seq($._line_break, choice($._line_directive, block))),
    );
  },
  _value_items: ($) =>
    choice(
      $._branch_value,
      seq(separated($._line_directive, $._line_break), optional($._line_break)),
    ),
  ...compilationRules("value_", "_value_items"),
  ...switchRules(
    "value_",
    "_unseparated_branch_value",
    "_separated_branch_value",
  ),
  throw_statement: ($) => seq("throw", $._after_keyword, $._value),
  _branch_expression: ($) => choice($.if_expression, $.switch_expression),
  _marked_branch_expression: ($) =>
    choice(
      rename($.conditional_try, $.try_expression),
      rename($.conditional_await, $.await_expression),
      rename($.conditional_unsafe, $.unsafe_expression),
    ),
  _conditional_operand: ($) =>
    choice($._branch_expression, $._marked_branch_expression),
  _result_value: ($) =>
    choice(
      $._marked_conditional_value,
      rename($.statement_cast_expression, $.infix_expression),
    ),
  statement_cast_expression: ($) =>
    seq(field("operand", $._branch_expression), upcast($)),
  _conditional_value: ($) =>
    choice(
      $._branch_expression,
      rename($.branch_cast_expression, $.infix_expression),
      $._marked_conditional_value,
    ),
  branch_cast_expression: ($) =>
    seq(field("operand", $._branch_expression), repeat1(upcast($))),
  _marked_conditional_value: ($) =>
    choice(
      $._marked_branch_expression,
      rename($.marked_cast_expression, $.infix_expression),
    ),
  marked_cast_expression: ($) =>
    seq(field("operand", $._marked_branch_expression), repeat1(upcast($))),
  conditional_try: ($) =>
    seq(
      choice("try", "try?", "try!"),
      $._after_keyword,
      $._conditional_operand,
    ),
  conditional_await: ($) =>
    seq("await", $._after_keyword, $._conditional_operand),
  conditional_unsafe: ($) =>
    seq($._unsafe_keyword, field("operand", $._conditional_operand)),
  _value: ($) => choice($._full_expression, $._conditional_value),
  _full_expression: ($) =>
    choice($._expression, rename($.conditional_assignment, $.infix_expression)),
  conditional_assignment: ($) =>
    seq(
      field("operand", choice($._base_expression, $.unsafe_expression)),
      field("operator", alias($._assignment, $.infix_operator)),
      field("operand", $._conditional_operand),
      repeat(upcast($)),
    ),
};

const patternRules = {
  _expression: ($) =>
    choice(
      $._operand,
      $.infix_expression,
      $.conditional_expression,
      $._pack_expansion,
    ),
  infix_expression: ($) =>
    prec.left(
      1,
      seq(
        field("operand", $._operand),
        choice(
          repeat1($._infix_part),
          seq(repeat($._infix_part), $._infix_tail),
        ),
      ),
    ),
  _infix_tail: ($) =>
    seq(
      field(
        "operator",
        choice($.infix_operator, alias($._assignment, $.infix_operator)),
      ),
      field("operand", $._pack_expansion),
    ),
  _infix_part: ($) =>
    choice(
      seq(
        field("operator", $.infix_operator),
        field(
          "operand",
          choice($._operand, rename($.address_expression, $.prefix_expression)),
        ),
      ),
      seq(
        field("operator", alias($._assignment, $.infix_operator)),
        field("operand", $._operand),
      ),
      seq(
        field(
          "operator",
          choice(
            "is",
            "as",
            alias($._conditional_cast, "as?"),
            alias($._forced_cast, "as!"),
          ),
        ),
        field("operand", $._type),
      ),
    ),
  conditional_expression: ($) =>
    prec.right(
      seq(
        field("condition", $._expression),
        alias($._ternary_question, "?"),
        field("consequence", $._expression),
        ":",
        field("alternative", $._expression),
      ),
    ),
  _operand: ($) => choice($._unary, $.unsafe_expression),
  _unary: ($) =>
    choice(
      $._base_expression,
      $._type_operand,
      $.prefix_expression,
      $.try_expression,
      $.await_expression,
      $.ownership_expression,
    ),
  prefix_expression: ($) =>
    prec.right(
      2,
      seq(
        field(
          "operator",
          choice(
            $.prefix_operator,
            alias($._address_before_operator, $.prefix_operator),
          ),
        ),
        field("operand", $._base_expression),
      ),
    ),
  address_expression: ($) =>
    prec.right(
      2,
      seq(
        field("operator", alias($._address_of, $.prefix_operator)),
        field("operand", $._base_expression),
      ),
    ),
  // _never shares operand lookahead without accepting address operations.
  _address: ($) =>
    choice(
      rename($.address_expression, $.prefix_expression),
      rename($.address_operation, $.infix_expression),
      rename($.address_condition, $.conditional_expression),
    ),
  address_operation: ($) =>
    seq(
      field("operand", $._bare_address),
      field(
        "operator",
        choice(
          $.infix_operator,
          alias($._assignment, $.infix_operator),
          alias($._conditional_cast, "as?"),
          alias($._forced_cast, "as!"),
        ),
      ),
      $._never,
    ),
  address_condition: ($) =>
    seq(
      field("condition", $._bare_address),
      alias($._ternary_question, "?"),
      $._never,
      field("consequence", $._expression),
      ":",
      field("alternative", $._expression),
    ),
  _bare_address: ($) =>
    choice(
      rename($.address_expression, $.prefix_expression),
      rename($.unsafe_address, $.unsafe_expression),
    ),
  unsafe_address: ($) =>
    seq(
      $._unsafe_keyword,
      field("operand", rename($.address_expression, $.prefix_expression)),
    ),
  _accessed_address: ($) =>
    choice($._address, rename($.unsafe_address, $.unsafe_expression)),
  try_expression: ($) =>
    prec.right(
      2,
      seq(choice("try", "try?", "try!"), $._after_keyword, $._operand),
    ),
  await_expression: ($) =>
    prec.right(2, seq("await", $._after_keyword, $._operand)),
  unsafe_expression: ($) =>
    prec.right(2, seq($._unsafe_keyword, field("operand", $._operand))),
  ownership_expression: ($) =>
    prec.right(
      2,
      seq(choice("consume", "copy", "each"), $._ownership_operand, $._operand),
    ),
  _pack_expansion: ($) =>
    choice(
      rename($.pack_ownership, $.ownership_expression),
      rename($.pack_try, $.try_expression),
      rename($.pack_await, $.await_expression),
      rename($.pack_unsafe, $.unsafe_expression),
    ),
  pack_ownership: ($) =>
    prec.right(seq("repeat", $._after_keyword, $._expression)),
  pack_try: ($) =>
    seq(choice("try", "try?", "try!"), $._after_keyword, $._pack_expansion),
  pack_await: ($) => seq("await", $._after_keyword, $._pack_expansion),
  pack_unsafe: ($) =>
    seq($._unsafe_keyword, field("operand", $._pack_expansion)),
  _postfix_operation: ($) =>
    choice(
      $._callable_operation,
      $._application,
      rename($.application_closure_call, $.trailing_closure_call),
      rename($.key_path_closure_call, $.trailing_closure_call),
      $.trailing_closure_call,
    ),
  _callable_operation: ($) =>
    choice(
      $.postfix_expression,
      $.member_expression,
      $.compound_name_expression,
      rename($.implicit_compound_name, $.compound_name_expression),
      $.specialized_expression,
      $.postfix_compilation_expression,
    ),
  _application: ($) =>
    choice($.call_expression, $.subscript_expression, $.macro_expansion),
  postfix_expression: ($) =>
    prec.left(
      5,
      seq(
        field(
          "operand",
          choice(
            $._number,
            $._callable_primary,
            $._literal_primary,
            $._postfix_operation,
          ),
        ),
        field("operator", $.postfix_operator),
      ),
    ),
  member_expression: ($) =>
    prec.left(
      5,
      choice(
        namedMember($),
        member($, $._number, field("member", alias("self", $.identifier))),
        member(
          $,
          $._non_numeric_postfix,
          field("member", choice(alias("self", $.identifier), tupleIndex($))),
        ),
      ),
    ),
  specialized_expression: ($) =>
    seq(
      field("base", choice(namedCallee($), $.compound_name_expression)),
      $.generic_argument_clause,
    ),
  named_member: ($) => prec.left(5, namedMember($)),
  compound_name_expression: ($) => compoundName($, namedCallee($)),
  call_expression: ($) =>
    prec.left(
      5,
      seq(field("function", $._postfix), field("arguments", $.argument_clause)),
    ),
  application_closure_call: ($) =>
    choice(
      trailingClosures($, $._application),
      trailingClosures($, rename($.bare_expansion, $.macro_expansion), true),
    ),
  key_path_closure_call: ($) =>
    seq(
      field("function", $.key_path_expression),
      headClosure($),
      field("closure", $.closure_expression),
    ),
  trailing_closure_call: ($) =>
    trailingClosures(
      $,
      choice(
        $._callable_primary,
        $._callable_operation,
        rename($.application_closure_call, $.trailing_closure_call),
      ),
    ),
  subscript_expression: ($) =>
    prec.left(
      5,
      seq(
        field("base", choice($._postfix, $._subscripted_super)),
        "[",
        optional($._subscript_arguments),
        "]",
      ),
    ),
  argument_clause: ($) => seq("(", optional($._arguments), ")"),
  _arguments: ($) => commaList($.argument),
  _subscript_arguments: ($) => commaList(rename($.tuple_element, $.argument)),
  argument: ($) =>
    argument($, choice($._expression, $._address, $._operator_reference)),
  tuple_element: ($) =>
    argument($, choice($._expression, $._operator_reference)),
  _literal_primary: ($) =>
    choice(
      $.string_literal,
      $.regex_literal,
      $.boolean_literal,
      $.nil_literal,
      $.tuple_expression,
      rename($.literal_expansion, $.macro_expansion),
    ),
  _non_callable_primary: ($) =>
    choice($._literal_primary, $.key_path_expression),
  _callable_primary: ($) =>
    choice(
      $._reference_name,
      $.wildcard_expression,
      $.self_expression,
      $._callable_value,
    ),
  _primary: ($) => choice($._callable_primary, $._non_callable_primary),
  _non_numeric_postfix: ($) => choice($._primary, $._postfix_operation),
  _postfix: ($) => choice($._number, $._non_numeric_postfix),
  _base_expression: ($) => $._postfix,
  _callable_value: ($) =>
    choice(
      $._projection,
      $._shorthand_argument,
      alias($.any_type, $.type_identifier),
      $.parenthesized_expression,
      $.array_literal,
      $.inline_array_expression,
      $.dictionary_literal,
      $.closure_expression,
      $.implicit_member_expression,
      rename($.builtin_expansion, $.macro_expansion),
    ),
  parenthesized_expression: ($) =>
    seq(
      "(",
      optional(seq("_", ":")),
      choice($._expression, $._operator_reference),
      optional(","),
      ")",
    ),
  labeled_pack: ($) =>
    prec.dynamic(
      -1,
      seq(
        field("label", $._argument_name),
        ":",
        field("value", rename($.pack_ownership, $.ownership_expression)),
      ),
    ),
  tuple_expression: ($) => seq("(", optional($._tuple_elements), ")"),
  _tuple_elements: ($) => {
    const element = rename($.tuple_element, $.argument);
    return choice(
      seq(element, ",", commaList(element)),
      seq(rename($.labeled_pack, $.argument), optional(",")),
    );
  },
  array_literal: ($) => seq("[", optional($._array_elements), "]"),
  _array_elements: ($) => commaList($._expression),
  dictionary_literal: ($) => seq("[", choice(":", $._dictionary_items), "]"),
  _dictionary_items: ($) => commaList($.dictionary_item),
  dictionary_item: ($) =>
    seq(field("key", $._expression), ":", field("value", $._expression)),
  builtin_expansion: ($) =>
    choice(
      seq(builtinHead($, $._builtin_pound), $.argument_clause),
      seq(
        builtinHead($, $._selector_pound),
        rename($.selector_arguments, $.argument_clause),
      ),
    ),
  selector_arguments: ($) =>
    seq("(", rename($.selector_argument, $.argument), ")"),
  selector_argument: ($) => argument($, $._expression),
  macro_expansion: ($) => $._macro_body,
  _macro_body: ($) =>
    prec.right(5, seq($._macro_head, optional($.argument_clause))),
  key_path_expression: ($) => {
    const unnamed = rename($.unnamed_component, $.key_path_component);
    const element = rename($.element_component, $.key_path_component);
    return prec.right(
      seq(
        "\\",
        choice(
          seq(optional($._key_path_base), $.key_path_component),
          seq(optional(keyPathRoot($)), unnamed),
          seq($._key_path_base, $._before_subscript, element),
          seq(
            optional(keyPathRoot($)),
            alias($._key_path_dot, "."),
            $.key_path_component,
          ),
        ),
        repeat($.key_path_component),
      ),
    );
  },
  key_path_component: ($) =>
    prec.right(
      seq(
        alias($._member_dot, "."),
        choice(tupleIndex($), memberReference($)),
        repeat($._key_path_postfix),
      ),
    ),
  unnamed_component: ($) =>
    prec.right(
      seq(
        alias($._member_dot, "."),
        choice($._key_path_mark, $.key_path_subscript),
        repeat($._key_path_postfix),
      ),
    ),
  element_component: ($) =>
    prec.right(seq($.key_path_subscript, repeat($._key_path_postfix))),
  _key_path_postfix: ($) =>
    choice($._key_path_mark, $.key_path_subscript, $.argument_clause),
  key_path_subscript: ($) => seq("[", optional($._subscript_arguments), "]"),
  postfix_compilation_expression: ($) =>
    seq(
      field(
        "base",
        choice(
          $._postfix,
          $.super_expression,
          rename($.key_path_root, $.key_path_expression),
        ),
      ),
      $._before_if,
      $.conditional_postfix_block,
    ),
  conditional_postfix_block: ($) =>
    seq(
      $._if,
      $._postfix_branch,
      repeat(seq($._elseif, optional($._postfix_branch))),
      optional(seq($._else, optional($._postfix_branch))),
      $._endif,
    ),
  _postfix_branch: ($) =>
    choice(
      $.inactive_code,
      seq(
        choice($.postfix_member_suffix, $._nested_postfix_block),
        repeat(
          choice(
            $.postfix_member_suffix,
            seq($._before_if, $._nested_postfix_block),
          ),
        ),
        optional($._line_break),
      ),
    ),
  _nested_postfix_block: ($) =>
    seq(
      $.conditional_postfix_block,
      optional(
        seq(
          $._trailing_closures,
          optional(seq($._postfix_suffix, optional($._postfix_suffixes))),
        ),
      ),
    ),
  _postfix_suffixes: ($) =>
    choice(
      $._trailing_closures,
      seq(
        repeat1(seq(optional($._trailing_closures), $._postfix_suffix)),
        optional($._trailing_closures),
      ),
    ),
  _postfix_suffix: ($) =>
    choice(
      $.postfix_operator,
      $.argument_clause,
      seq("[", optional($._subscript_arguments), "]"),
    ),
  postfix_member_suffix: ($) =>
    prec.right(
      seq(
        alias($._member_dot, "."),
        choice(
          field("member", tupleIndex($)),
          memberReference($, (name) => field("member", name)),
        ),
        optional($._postfix_suffixes),
      ),
    ),
  _case_pattern: ($) =>
    choice(
      rename($.case_variable, $.value_binding_pattern),
      $._matching_pattern,
    ),
  _matching_pattern: ($) => choice($.value_binding_pattern, $._pattern_body),
  _pattern_body: ($) =>
    choice(
      $.type_casting_pattern,
      $._structured_pattern,
      $._expression_pattern,
    ),
  _expression_pattern: ($) => choice($._expression, $._accessed_address),
  _structured_pattern: ($) =>
    choice(
      $._definite_pattern,
      rename($.unqualified_case_pattern, $.enum_case_pattern),
      rename($.optional_case_pattern, $.optional_pattern),
    ),
  _definite_pattern: ($) =>
    choice(
      $.wildcard_pattern,
      $.enum_case_pattern,
      $.optional_pattern,
      rename($.case_tuple, $.tuple_pattern),
    ),
  case_tuple: ($) =>
    prec.dynamic(
      2,
      seq(
        "(",
        optional(
          commaList(rename($.case_pattern_element, $.tuple_pattern_element)),
        ),
        ")",
      ),
    ),
  enum_case_pattern: ($) =>
    prec.dynamic(
      1,
      seq(
        choice(".", seq(typeName($), alias($._member_dot, "."))),
        optional($.module_selector),
        field("name", $._member_name),
        optional($.associated_pattern),
      ),
    ),
  unqualified_case_pattern: ($) =>
    prec.dynamic(
      -100,
      seq(
        field("name", $._identifier),
        rename($.required_associated_pattern, $.associated_pattern),
      ),
    ),
  associated_pattern: ($) => seq("(", optional($._case_pattern_elements), ")"),
  required_associated_pattern: ($) => seq("(", $._case_pattern_elements, ")"),
  _case_pattern_elements: ($) => commaList($.case_pattern_element),
  case_pattern_element: ($) =>
    seq(
      optional(seq(field("label", $._argument_name), ":")),
      field("pattern", choice($._case_pattern, $._operator_reference)),
    ),
  optional_pattern: ($) =>
    onlyPattern(
      optionalPattern(
        $,
        choice(
          $._identifier,
          alias($.instance_self, $.self_expression),
          $._definite_pattern,
        ),
      ),
    ),
  optional_case_pattern: ($) =>
    optionalPattern(
      $,
      choice(
        rename($.unqualified_case_pattern, $.enum_case_pattern),
        rename($.optional_case_pattern, $.optional_pattern),
      ),
    ),
  type_casting_pattern: ($) =>
    seq(
      choice("is", seq(choice($._structured_pattern, $._bare_address), "as")),
      $._type,
    ),
  string_literal: ($) =>
    seq(
      $.string_open,
      repeat(
        choice($.string_content, $._string_escape, $.string_interpolation),
      ),
      $.string_close,
    ),
  string_interpolation: ($) =>
    seq(
      $.interpolation_open,
      optional(
        seq(
          optional(seq($._argument_name, ":")),
          choice(
            $._expression,
            $._address,
            seq(
              choice($._expression, $._address, $._operator_reference),
              ",",
              repeat(seq($.argument, ",")),
              optional(rename($.last_interpolation_argument, $.argument)),
            ),
          ),
        ),
      ),
      alias(")", $.interpolation_close),
      $._string_resume,
    ),
  last_interpolation_argument: ($) =>
    argument($, choice($._expression, $._address)),
};

const rootRules = {
  qualified_type_name: ($) => qualifiedName($, typeName($)),
  _key_path_base: ($) =>
    choice(
      $._type_reference,
      $.array_type,
      $.inline_array_type,
      $.dictionary_type,
      $.tuple_type,
      rename($.root_optional_type, $.optional_type),
      rename($.root_unwrapped_type, $.implicitly_unwrapped_type),
    ),
  key_path_root: ($) => seq("\\", $._key_path_base),
  qualified_key_path_root: ($) =>
    qualifiedName($, keyPathRoot($), { dot: $._key_path_root_dot }),
  root_optional_type: ($) => seq(keyPathRoot($), alias($._type_question, "?")),
  root_unwrapped_type: ($) =>
    seq(keyPathRoot($), alias($._type_exclamation, "!")),
};

function variantName(context, name) {
  return name.replace(/^_?/, `$&${context}_`);
}

function variantSymbols($, context, rules, named) {
  const symbols = Object.create($);
  for (const name of Object.keys(rules)) {
    const variant = $[variantName(context, name)];
    symbols[name] =
      named && !name.startsWith("_") ? rename(variant, $[name]) : variant;
  }
  return symbols;
}

function variants(context, rules) {
  const result = {};
  for (const [name, rule] of Object.entries(rules)) {
    result[variantName(context, name)] = ($) =>
      rule(variantSymbols($, context, rules, true));
  }
  return result;
}

const boundRules = {
  ...patternRules,
  ...rootRules,
  _definite_pattern: ($) =>
    choice(boundName($), patternRules._definite_pattern($)),
  optional_pattern: ($) => onlyPattern(optionalPattern($, $._definite_pattern)),
  _base_expression: ($) =>
    choice(
      $._number,
      $._postfix_operation,
      $._non_callable_primary,
      $._callable_value,
      alias("Self", $.self_expression),
    ),
  _reference_name: ($) => $._identifier,
  _type_reference: ($) =>
    choice(
      alias($.unselected_type, $.type_identifier),
      alias($.any_type, $.type_identifier),
    ),
};

const bodyRules = {
  ...statementRules,
  ...valueRules,
  ...patternRules,
  empty_binding: ($) => field("pattern", alias($.empty_tuple, $.tuple_pattern)),
  discard_statement: ($) =>
    seq("discard", field("value", alias($.instance_self, $.self_expression))),
  _switch_head: ($) =>
    seq(
      "switch",
      $._after_control_keyword,
      field("value", $._expression),
      $._before_control_body,
    ),
  _for_head: ($) =>
    seq(
      "for",
      optional("try"),
      optional("await"),
      optional("unsafe"),
      choice(seq("case", $._after_keyword, $._case_pattern), $._loop_pattern),
      optional($.type_annotation),
      "in",
      $._after_control_keyword,
      field("sequence", $._expression),
      optional(
        seq("where", $._after_keyword, field("condition", $._expression)),
      ),
      $._before_control_body,
    ),
  _catch_head: ($) =>
    seq(
      "catch",
      $._after_keyword,
      optional(commaList(choice($.case_item, $._guard))),
      $._before_control_body,
    ),
  _bodiless_case: ($) =>
    choice(
      rename($._case_label, $.switch_case),
      rename($._default_label, $.switch_case),
    ),
  _case_label: ($) =>
    seq(
      optional(seq("@", "unknown")),
      "case",
      $._after_keyword,
      separated($.case_item),
      ":",
    ),
  case_item: ($) => seq(field("pattern", $._case_pattern), optional($._guard)),
  _guard: ($) => seq("where", $._after_keyword, field("guard", $._expression)),
  _trailing_directives: ($) =>
    seq($._separator, optional($._leading_directives), optional($._directive)),
  _result_items: ($) =>
    choice(
      $._items,
      seq(
        optional($._leading_directives),
        $._result_value,
        optional($._trailing_directives),
      ),
    ),
  _subscripted_super: ($) => seq($.super_expression, $._before_subscript),
  _trailing_closures: ($) =>
    seq($.closure_expression, repeat($.labeled_closure)),
  labeled_closure: ($) =>
    seq(
      $._before_closure_label,
      field("label", $._argument_name),
      ":",
      $.closure_expression,
    ),
  closure_expression: ($) =>
    block($, optional($._result_items), choice("{", $._signature_open)),
  _signature_open: ($) => seq($._before_signature, "{", $.closure_signature),
  closure_signature: ($) =>
    seq(
      repeat($._declaration_attribute),
      optional($.capture_list),
      optional(
        seq(
          choice(
            $.closure_parameter_clause,
            separated(choice($._identifier, $._projection, "_")),
          ),
          optional(alias($.plain_effects, $.function_effects)),
          optional(alias($.closure_result, $.return_clause)),
        ),
      ),
      "in",
      $._after_keyword,
    ),
  capture_list: ($) => seq("[", optional(commaList($.capture_item)), "]"),
  capture_item: ($) => {
    const specifier = choice(
      "weak",
      seq(
        "unowned",
        optional(
          seq(optional($._attached), "(", choice("safe", "unsafe"), ")"),
        ),
      ),
    );
    return choice(
      seq(
        choice(
          seq(specifier, choice($._identifier, "self")),
          $._unowned_name,
          "self",
        ),
        optional(seq(alias($._equal, "="), $._value)),
      ),
      seq(optional(specifier), $._projection),
    );
  },
  value_binding_pattern: ($) =>
    prec(2, seq(choice("let", "var"), $._after_keyword, $._bound_pattern_body)),
  ...variants("bound", boundRules),
};

const yieldRules = {
  ...statementRules,
  ...valueRules,
  _plain_statement: ($) =>
    choice($.yield_statement, statementRules._plain_statement($)),
  return_statement: ($) =>
    controlTransfer($, "return", choice($._before_yield, $._value)),
  break_statement: ($) =>
    controlTransfer($, "break", choice($._before_yield, jumpLabel($))),
  continue_statement: ($) =>
    controlTransfer($, "continue", choice($._before_yield, jumpLabel($))),
};

function bodyContexts($) {
  return [$, variantSymbols($, "yield", yieldRules, false)];
}

function boundContext($) {
  return variantSymbols($, "bound", boundRules, false);
}

function patternContexts($) {
  return [$, boundContext($)];
}

function parameterAttribute($) {
  return choice(
    alias($.escaping_attribute, $.attribute),
    alias($.autoclosure_attribute, $.attribute),
  );
}

function parameterAttributes($, attribute, rest, plain, attributed) {
  return prec.right(
    1,
    choice(
      seq(attribute, choice(plain, attributed, rest)),
      seq($._type_attribute, rest),
    ),
  );
}

function typeNameRules(concrete) {
  return {
    _type_name: ($) => choice($._type_word, $._projection, "Self"),
    _type_word: ($) =>
      concrete
        ? choice(
            names($, reserved("concrete", $._word)),
            alias($._some_name, $.identifier),
          )
        : names($, $._word),
    type_module_selector: ($) =>
      seq(field("name", $._type_word), alias($._module_separator, "::")),
  };
}

function baseTypeRules(context) {
  return {
    _constraint_type: ($) => choice($._simple_type, $.composition_type),
    _simple_type: ($) => choice($._postfix_type, $.suppressed_type),
    _postfix_type: ($) => choice($._nonoptional_type, $.optional_type),
    _nonoptional_type: ($) =>
      choice(
        $._type_reference,
        $.array_type,
        $.inline_array_type,
        ...(context === "inferred" ? [$.inferred_type] : []),
        $.dictionary_type,
        $.tuple_type,
        $.qualified_type,
        $.metatype_type,
      ),
    _type_reference: ($) =>
      choice($.type_identifier, rename($.any_type, $.type_identifier)),
    type_identifier: ($) =>
      prec.right(
        3,
        seq(
          choice(
            field("name", $._type_name),
            seq(
              rename($.type_module_selector, $.module_selector),
              field("name", $._member_name),
            ),
          ),
          optional($.generic_argument_clause),
        ),
      ),
    ...typeSuffixRules("", "_postfix_type"),
    array_type: ($) => seq($._array_head, "]"),
    _array_head: ($) => seq("[", field("element", $._type)),
    inline_array_type: ($) => seq($._inline_array_head, "]"),
    _inline_array_head: ($) => inlineArrayHead($),
    dictionary_type: ($) => seq($._dictionary_head, "]"),
    _dictionary_head: ($) =>
      seq("[", field("key", $._type), ":", field("value", $._type)),
    tuple_type: ($) => seq(choice($._tuple_open, $._tuple_head), ")"),
    _tuple_head: ($) => seq("(", $._tuple_type_elements),
    _tuple_type_elements: ($) => {
      const element = choice(
        $.tuple_type_element,
        rename($.labeled_type_element, $.tuple_type_element),
      );
      return choice(
        seq($.tuple_type_element, optional(",")),
        seq(element, ",", commaList(element)),
      );
    },
    tuple_type_element: ($) =>
      seq(optional(seq("_", ":")), field("type", $._expandable_type)),
    labeled_type_element: ($) =>
      seq($._element_label, ":", field("type", $._type)),
    composition_type: ($) =>
      prec.left(
        2,
        seq($._constraint_type, alias($._type_ampersand, "&"), $._simple_type),
      ),
    suppressed_type: ($) => seq("~", $._postfix_type),
    generic_argument_clause: ($) =>
      seq($._generic_argument_head, alias($._specialize_end, ">")),
    _generic_argument_head: ($) =>
      seq(alias($._specialize, "<"), optional($._generic_arguments)),
    _generic_arguments: ($) => commaList($._generic_argument),
    _generic_argument: ($) => choice($._expandable_type, $._integer_argument),
    _type_argument: ($) => choice($._type, $._integer_argument),
    _expandable_type: ($) =>
      choice($._type, rename($.pack_expansion_type, $.pack_type)),
    pack_expansion_type: ($) => packExpansion($._type),
  };
}

const opaqueTypes = {
  opaque_type: ($) => seq("some", $._box_operand),
  single_opaque: ($) => seq("some", $._box_constraint),
};

const groupedParameterRules = {
  ...groupedTypes("inout", ($) =>
    modifiedParameter($, $._inout_specifiers, $.function_qualified_inout),
  ),
  ...groupedTypes(
    "parameter",
    ($) =>
      choice(
        modifiedParameter(
          $,
          $._defaultable_inout_specifiers,
          $.function_qualified_inout,
        ),
        modifiedParameter(
          $,
          $._parameter_specifiers,
          $.function_qualified_parameter,
        ),
        modifiedParameter(
          $,
          choice($._subscript_specifiers, $._result_specifiers),
          $.qualified_grouped_parameter,
        ),
      ),
    ($) =>
      seq(
        choice(
          $._const_specifier,
          $._nonsending_specifier,
          parameterAttribute($),
        ),
        choice(groupedType($, "parameter"), groupedType($, "inout")),
      ),
  ),
  ...groupedTypes(
    "subscript",
    ($) =>
      choice(
        field("type", $._parameter_attributes_type),
        modifiedParameter(
          $,
          $._subscript_specifiers,
          $.function_qualified_subscript,
        ),
        modifiedParameter(
          $,
          $._result_specifiers,
          $.qualified_grouped_subscript,
        ),
      ),
    ($) =>
      choice(
        seq(
          choice($._const_specifier, $._nonsending_specifier),
          groupedType($, "subscript"),
        ),
        seq(
          parameterAttribute($),
          choice(groupedType($, "subscript"), groupedType($, "result")),
        ),
      ),
  ),
  ...groupedTypes(
    "result",
    ($) =>
      modifiedParameter($, $._result_specifiers, $.function_qualified_result),
    ($) =>
      seq(
        choice($._const_specifier, $._nonsending_specifier),
        groupedType($, "result"),
      ),
  ),
  _grouped_subscript_type: ($) =>
    choice($._grouped_subscript, $._grouped_result),
  _grouped_defaultable_type: ($) =>
    choice($._grouped_parameter, $._grouped_subscript_type),
  _grouped_parameter_type: ($) =>
    choice($._grouped_defaultable_type, $._grouped_inout),
  ...qualifiedType("qualified_grouped_subscript", ($) =>
    choice($._parameter_attributes_type, groupedType($, "subscript")),
  ),
  ...qualifiedType("qualified_grouped_parameter", ($) =>
    choice(groupedType($, "parameter"), groupedType($, "inout")),
  ),
};

function typeRules(context) {
  const concrete = context === "concrete";
  return {
    ...resultTypes("function_", "_type"),
    ...subscriptTypes("function_", "_type"),
    ...parameterTypes("function_", "_type"),
    ...groupedParameterRules,
    _declared_type: ($) =>
      choice(
        $._type,
        $._unwrapped_type,
        rename($.const_unwrapped_type, $.attributed_type),
      ),
    const_unwrapped_type: ($) => seq($._const_specifier, $._unwrapped_type),
    implicitly_unwrapped_type: ($) => unwrappedType($, $._postfix_type),
    _unwrapped_type: ($) =>
      choice(
        $.implicitly_unwrapped_type,
        rename($.unwrapped_box, $.implicitly_unwrapped_type),
      ),
    _type: ($) => choice($._plain_type, $.attributed_type),
    parameter_pack: ($) => packExpansion($._modified_parameter),
    _modified_parameter: ($) =>
      choice(
        $._parameter_attributes_type,
        $._grouped_parameter_type,
        seq(
          $._parameter_specifiers,
          rename($.function_qualified_parameter, $.attributed_type),
        ),
        seq(
          $._inout_specifiers,
          rename($.function_qualified_inout, $.attributed_type),
        ),
      ),
    _plain_type: ($) =>
      choice($._constraint_type, $.function_type, $._boxed_type, $.pack_type),
    ...baseTypeRules(context),
    function_parameters: ($) => {
      const parameter = choice(
        rename($.function_type_parameter, $.tuple_type_element),
        ...functionParameterElements.map((name) =>
          rename($[name], $.tuple_type_element),
        ),
      );
      const variadic = rename($.variadic_type_parameter, $.tuple_type_element);
      const comma = seq(",", $._after_parameter_comma);
      return seq(
        choice(
          $._tuple_open,
          seq(
            "(",
            choice(
              seq(separated(parameter, comma), optional(",")),
              seq(
                optional(seq(separated(parameter, comma), comma)),
                variadic,
                repeat(seq(comma, parameter)),
                optional(","),
              ),
            ),
          ),
        ),
        ")",
      );
    },
    function_type_parameter: ($) => {
      const type = field(
        "type",
        choice($._expandable_type, rename($.parameter_pack, $.pack_type)),
      );
      return choice(
        type,
        seq(
          functionParameterLabel($),
          choice(
            type,
            ...functionParameterElements.map((name) => $[`_${name}`]),
          ),
        ),
      );
    },
    variadic_type_parameter: ($) =>
      seq(optional(functionParameterLabel($)), $._variadic_element),
    ...groupedTypes("variadic", ($) => seq(field("type", $._type), "...")),
    ...functionTypeRules("function_parameters", ($) => $._function_result_type),
    _boxed_type: ($) =>
      choice(
        ...(concrete ? [] : [$.opaque_type]),
        $.existential_type,
        rename($.optional_box, $.optional_type),
      ),
    _single_box: ($) =>
      choice(
        ...(concrete ? [] : [rename($.single_opaque, $.opaque_type)]),
        rename($.single_existential, $.existential_type),
        rename($.optional_box, $.optional_type),
      ),
    optional_box: ($) =>
      prec.dynamic(-1, seq($._single_box, alias($._type_question, "?"))),
    unwrapped_box: ($) => seq($._single_box, alias($._type_exclamation, "!")),
    single_existential: ($) => seq("any", $._box_constraint),
    existential_type: ($) => seq("any", $._box_operand),
    _box_operand: ($) =>
      choice($._box_constraint, rename($.box_composition, $.composition_type)),
    _box_constraint: ($) =>
      choice($._nonoptional_type, rename($.box_suppression, $.suppressed_type)),
    box_suppression: ($) => seq("~", $._nonoptional_type),
    box_composition: ($) =>
      seq($._constraint_type, alias($._type_ampersand, "&"), $._box_constraint),
    attributed_type: ($) =>
      choice(
        $._nonsending_type,
        prec.right(1, seq($._const_specifier, $._type)),
        $._type_with_attributes,
      ),
    _nonsending_type: ($) =>
      prec.right(2, seq($._nonsending_specifier, $._type)),
    _parameter_attributes_type: ($) =>
      choice(
        rename($.parameter_attributes, $.attributed_type),
        rename($.specified_parameter_attributes, $.attributed_type),
      ),
    specified_parameter_attributes: ($) =>
      prec.right(
        1,
        seq(
          choice($._const_specifier, $._nonsending_specifier),
          choice(
            rename($.parameter_attributes, $.attributed_type),
            rename($.specified_parameter_attributes, $.attributed_type),
          ),
        ),
      ),
    parameter_attributes: ($) =>
      parameterAttributes(
        $,
        parameterAttribute($),
        rename($.parameter_attributes, $.attributed_type),
        $._plain_type,
        rename($._type_with_attributes, $.attributed_type),
      ),
    _type_with_attributes: ($) =>
      prec.right(
        1,
        seq(
          $._type_attribute,
          choice(
            $._plain_type,
            rename($._type_with_attributes, $.attributed_type),
          ),
        ),
      ),
    pack_type: ($) =>
      prec.right(
        1,
        seq(optional($._before_type_modifier), "each", $._constraint_type),
      ),
  };
}

function typeContexts($) {
  return [
    $,
    ...["concrete", "signature"].map((context) =>
      variantSymbols($, context, typeRules(context), false),
    ),
  ];
}

const standaloneVersions = ["swift", "_PackageDescription"];
const availabilityOptions = [
  "deprecated",
  "introduced",
  "obsoleted",
  "message",
  "renamed",
  "unavailable",
];

const reservedWords = [
  "Any",
  "Self",
  "as",
  "associatedtype",
  "break",
  "case",
  "catch",
  "class",
  "continue",
  "default",
  "defer",
  "deinit",
  "do",
  "else",
  "enum",
  "extension",
  "fallthrough",
  "false",
  "fileprivate",
  "for",
  "func",
  "guard",
  "if",
  "import",
  "in",
  "init",
  "inout",
  "internal",
  "is",
  "let",
  "nil",
  "operator",
  "precedencegroup",
  "private",
  "protocol",
  "public",
  "repeat",
  "rethrows",
  "return",
  "self",
  "static",
  "struct",
  "subscript",
  "super",
  "switch",
  "throw",
  "throws",
  "true",
  "try",
  "typealias",
  "var",
  "where",
  "while",
  "_",
];

function digitRuns($, run, { first = run, end = $._digits_end } = {}) {
  return seq(
    first,
    repeat(seq(alias($._digit_separator, "_"), optional(run))),
    end,
  );
}

function blockComment($, start) {
  return seq(
    alias(start, "/*"),
    repeat(
      choice(alias($._block_text, $.comment_text), $.nested_block_comment),
    ),
    alias($._block_end, "*/"),
  );
}

function lineComment($, start, marker) {
  return seq(
    alias(start, marker),
    optional(alias($._line_text, $.comment_text)),
    $._line_end,
  );
}

function exponent($, marker) {
  return seq(
    marker,
    optional(choice(joined("+"), joined("-"))),
    digitRuns($, $.decimal_digits),
  );
}

export default grammar({
  name: "swift",
  word: ($) => $._word,
  inline: ($) => [
    ...patternContexts($).flatMap(($) => [
      $._expression,
      $._operand,
      $._unary,
      $._postfix,
      $._non_numeric_postfix,
      $._postfix_operation,
      $._callable_operation,
      $._application,
      $._primary,
      $._callable_primary,
      $._accessed_address,
      $._bare_address,
    ]),
    ...bodyContexts($).flatMap(($) => [
      $._item,
      $._value,
      $._full_expression,
      $._final_value,
      $._branch_value,
    ]),
    $._trailing_directives,
    $._mutate_item,
    ...typeContexts($).flatMap(($) => [
      $._plain_type,
      $._constraint_type,
      $._simple_type,
      $._nonoptional_type,
    ]),
    $._type_word,
    $._concrete_type_word,
    $._contextual_name,
    $._reference_name,
    $._named_member,
    $._declaration_attribute,
    $._type_attribute,
    $._quoted_name,
    $._decimal_integer,
    $._standalone_version,
    $._file_item,
    $._file_declaration,
    $._separator,
  ],
  reserved: {
    global: () => reservedWords,
    label: () => ["inout", "_"],
    concrete: () => [...reservedWords, "some"],
    condition: () => [...reservedWords, "await"],
    associated: () => [...reservedWords, "each"],
    availability: () => [
      ...reservedWords,
      ...standaloneVersions,
      ...availabilityOptions,
    ],
  },
  extras: ($) => [
    /[ \t\v\f\u00a0]/,
    String.fromCharCode(0),
    $.line_comment,
    $.block_comment,
    $._continuation,
  ],
  conflicts: ($) => [
    ...patternContexts($).flatMap(($) => [
      [$.parenthesized_expression, $._argument_name],
      [$.parenthesized_expression, $.tuple_element],
      [$._type_name, $._callable_value],
      [$._type_reference, $._callable_value],
      [$._type_name, $.specialized_expression],
      [$.tuple_element, $._expression_pattern],
      [$.tuple_element, $.parenthesized_expression, $._expression_pattern],
      [$.parenthesized_expression, $._expression_pattern],
      [$.tuple_element, $.case_pattern_element],
      [$.tuple_element, $.parenthesized_expression, $.case_pattern_element],
      [$.parenthesized_expression, $.case_pattern_element],
      [$.tuple_expression, $.case_tuple],
      [$._pack_expansion, $.labeled_pack],
      [$.implicit_member_expression, $.enum_case_pattern],
    ]),
    ...bodyContexts($).flatMap(($) => [
      [$._items, $._unseparated_branch_value],
      ...[[], [$.separated_switch_case], [$.separated_default_case]].map(
        (clause) => [
          $._items,
          ...clause,
          $._unseparated_branch_value,
          $._separated_branch_value,
          $._final_directives,
        ],
      ),
      [$._plain_statement, $._unseparated_branch_value],
      [
        $._plain_statement,
        $._unseparated_branch_value,
        $._separated_branch_value,
      ],
      [
        $._unseparated_branch_value,
        $._separated_branch_value,
        $._final_directives,
      ],
      [$._final_directives],
      [$._directive, $._value_directives],
      [$._directive, $._value_directives, $._value_items],
      [$._directive, $._value_items],
      [$._value_directives],
      [$._value_directives, $._value_items],
      [$.conditional_following_cases, $.value_conditional_following_cases],
      [$.switch_statement, $.switch_expression],
      [$._branch_cases, $._value_branch_cases],
      [$.conditional_switch_cases, $.value_conditional_switch_cases],
      [$.if_directive, $.value_if_directive],
      [$.if_directive, $.value_if_directive, $.empty_if_directive],
      [$.if_directive, $.empty_if_directive],
    ]),
    [$._items, $._result_items],
    [$._result_items, $._unseparated_branch_value],
    [$._result_items, $._separated_branch_value],
    [
      $._items,
      $._result_items,
      $._unseparated_branch_value,
      $._separated_branch_value,
      $._final_directives,
    ],
    [$.mutate_if_directive, $.empty_if_directive],
    [$.argument, $._expression_pattern],
    [$.argument, $.case_pattern_element],
    [$.bound_unqualified_case_pattern, $._bound_reference_name],
    ...typeContexts($).flatMap(($) => [
      [$.function_type_parameter, $.tuple_type_element],
      [$.variadic_type_parameter, $.variadic_element],
      [$._postfix_type, $._box_constraint],
      [$._postfix_type, $.box_suppression],
    ]),
    ...["file", "struct", "class", "extension", "protocol", "enum"].map(
      (scope) => [$[`${scope}_if_directive`], $.empty_if_directive],
    ),
    [$.following_conditional_compilation_block, $._attribute_branches],
    [$._attribute, $._statement_attributes],
    [$._ownership],
    [$._type_name, $._identifier],
    [$.type_module_selector, $._identifier],
    ...["", "file_", "member_", "class_"].flatMap((scope) => [
      [$[`_${scope}modifiers_prefix`]],
      [$[`_${scope}attributes_prefix`]],
    ]),
    [$.wildcard_expression, $.wildcard_pattern],
    [$.tuple_pattern, $.empty_tuple],
    [$.discard_tuple, $.empty_tuple],
    [$._type_name, $.self_expression],
    [$.regex_quantifier],
    [$.regex_concatenation, $._regex_terms],
    [$.regex_alternation],
    [$.regex_class_union],
    [$.regex_class_union, $._regex_class_item],
    [$._regex_class_item, $.regex_class_range],
    [$._regex_class_operand, $.regex_class_union],
    [$.operand_tuple_type_element, $.operand_parameter],
    [$.operand_parameter, $.operand_element],
    [$.operand_labeled_type_element, $._operand_expandable_type],
    [$._regex_terms, $.regex_repetition],
  ],
  externals: ($) => [
    $._unexpected,
    $._never,
    $._source_start,
    $._shebang_start,
    $._endif_end,
    $._top_item_start,
    $._binary_prefix,
    $._octal_prefix,
    $._hex_prefix,
    $._digit_separator,
    $._digits_end,
    $._fraction_end,
    $.hex_digits,
    $._lower_e,
    $._upper_e,
    $._lower_p,
    $._upper_p,
    $._decimal_point,
    $._hex_point,
    $._raw_identifier_open,
    $._quoted_keyword_open,
    $._supplementary_word,
    $._raw_projection_open,
    $.identifier_text,
    $._line_break,
    $._continuation,
    $._line_comment_start,
    $._block_comment_start,
    $._line_text,
    $._line_end,
    $._block_text,
    $._nested_block_start,
    $._block_end,
    $.string_open,
    $.string_close,
    $.string_content,
    $._string_simple_escape,
    $.string_unicode_start,
    $._interpolation_start,
    $._string_resume,
    $.regex_open,
    $.regex_close,
    $.regex_multiline_start,
    $.regex_verbose_whitespace,
    $.regex_literal_character,
    $.regex_class_character,
    $._regex_capture_name,
    $.regex_group_name,
    $._regex_reference_digits,
    $._regex_empty_octal,
    $._regex_octal,
    $._regex_bare_hex,
    $._regex_short_hex,
    $._regex_byte_hex,
    $._regex_non_newline,
    $._regex_byte_class,
    $._regex_special_control,
    $._regex_meta_control,
    $._regex_escaped_space,
    $._regex_escape_space,
    $.regex_quote_start,
    $._regex_quote_boundary,
    $._regex_partial_slash,
    $._regex_quoted_character,
    $._regex_python_prefix,
    $._regex_callout_prefix,
    $._regex_kind_start,
    $._regex_posix_open,
    $._regex_negated_posix_open,
    $._regex_negated_open,
    $._regex_absent_separator,
    $._regex_range_dash,
    $._regex_member_dash,
    $._regex_count_open,
    $._regex_count_space,
    $._regex_group_open,
    $._regex_implicit_open,
    $._regex_condition_open,
    $._regex_named_condition_open,
    $._regex_recursion,
    $._regex_group_close,
    $._regex_option_open,
    $.regex_flag_set,
    $._regex_comment_open,
    $._regex_line_marker,
    $._regex_empty_line_marker,
    $._regex_line_content,
    $.regex_option_name,
    $._regex_limit_name,
    $._regex_accept,
    $._regex_directive,
    $._regex_mark,
    $.regex_callout_name,
    $.regex_unicode_character_name,
    $._regex_property_text,
    $._regex_paren_text,
    $.regex_callout_argument,
    $._regex_block_text,
    ...regexCalloutQuotes.map(([, name]) => $[`_regex_${name}_text`]),
    $._specialize,
    $._specialize_end,
    $._keyword_label,
    $._before_closure_label,
    $._conditional_cast,
    $._forced_cast,
    $._try_member,
    $._before_signature,
    $._names_open,
    $._throws_open,
    $._type_question,
    $._type_exclamation,
    $._type_ampersand,
    $._ternary_question,
    $._attached_question,
    $._attached_exclamation,
    $._inline_of,
    $._integer_of,
    $._before_if,
    $._before_while,
    $._before_modifiers,
    $._local_modifiers,
    $._file_modifiers,
    $._attributed_file_modifiers,
    $._member_modifiers,
    $._class_modifiers,
    $._const_modifier,
    $._const_modifiers,
    $._const_requirement,
    $._before_declaration,
    $._before_name,
    $._before_body,
    $._before_effects,
    $._same_line,
    $._if_condition,
    $._elseif_condition,
    $._else_end,
    $.inactive_code,
    $._inactive_attribute,
    $._directive_end,
    $._case_if_keyword,
    $._location_close,
    $._static_string_open,
    $._after_keyword,
    $._after_transfer,
    $._after_control_keyword,
    $._after_binding_comma,
    $._after_parameter_comma,
    $._payload_start,
    $._condition_prefix,
    $._condition_infix,
    $._unchecked_call,
    $._unchecked_infix,
    $._before_version,
    $._before_platform,
    $._before_unknown_platforms,
    $._before_bit_width,
    $._before_compiler_build,
    $.operator_reference,
    $.operator_name,
    $._prefix_name,
    $._postfix_name,
    $.prefix_operator,
    $._equal,
    $._arrow,
    $._function_arrow,
    $._member_dot,
    $._key_path_dot,
    $._key_path_root_dot,
    $._before_subscript,
    $._import_dot,
    $._module_separator,
    $._macro_pound,
    $._literal_pound,
    $._builtin_pound,
    $._selector_pound,
    $._symbol_pound,
    $._diagnostic_pound,
    $._attribute_at,
    $._prefixed_type_at,
    $._before_type_modifier,
    $._parameter_specifiers,
    $._inout_specifiers,
    $._defaultable_inout_specifiers,
    $._subscript_specifiers,
    $._result_specifiers,
    $._inheritance_specifiers,
    $._operand_specifiers,
    $._before_const_type,
    $._some_name,
    $._declaration_at,
    $._inheritance_at,
    $._escaping_at,
    $._autoclosure_at,
    $._bare_attribute_at,
    $._objc_at,
    $._export_at,
    $._effects_at,
    $._inline_at,
    $._attached_at,
    $._freestanding_at,
    $._available_at,
    $._back_deployed_at,
    $._file_abi_at,
    $._member_abi_at,
    $._class_abi_at,
    $._documentation_at,
    $._originally_defined_in_at,
    $._specialized_at,
    $._differentiable_at,
    $._isolated_at,
    $._convention_at,
    $._attribute_end,
    $._attached,
    $._attached_minus,
    $._before_inline_array,
    $._before_constraint,
    $._accessor_open,
    $._getter_open,
    $._before_initialized,
    $._before_control_body,
    $._before_trailing_closure,
    $._before_macro_closure,
    $._before_yield,
    $._yield_value_start,
    $._address_of,
    $._address_before_operator,
    $._before_type_operand,
    $._unsafe_prefix,
    $._ambiguous_unsafe,
    $._ownership_operand,
    $._assignment,
    $.infix_operator,
    $.postfix_operator,
  ],
  rules: {
    source_file: ($) =>
      seq(choice($._source_start, $.shebang), optional($._file_items)),
    _file_items: ($) => itemList($, $._file_item, $._file_directive),
    _file_item: ($) =>
      seq(
        $._top_item_start,
        choice($._file_declaration, $._plain_statement, $._full_expression),
      ),
    _file_directive: ($) =>
      seq(
        $._top_item_start,
        choice(
          $._line_directive,
          alias(
            $.file_conditional_compilation_block,
            $.conditional_compilation_block,
          ),
        ),
      ),
    ...compilationRules("file_", "_file_items"),
    ...scopedDeclarations("", declarationBodies),
    _member_variable_body: ($) => variableBody($, true),
    ...scopedDeclarations("file", declarations),
    ...scopedDeclarations("member", declarations),
    ...scopedDeclarations("class", declarations),
    ...macroRules("local", ($) => $._declaration_prefix),
    ...macroRules("file", ($) => $._file_declaration_prefix),
    ...macroRules("member", ($) => optional($._member_declaration_prefix)),
    ...macroRules("class", ($) => optional($._class_declaration_prefix)),
    ...declarationPrefixes("", "_local_modifiers"),
    ...declarationPrefixes(
      "file",
      "_file_modifiers",
      "_attributed_file_modifiers",
    ),
    ...declarationPrefixes("member", "_member_modifiers"),
    ...declarationPrefixes("class", "_class_modifiers"),
    shebang: ($) => lineComment($, $._shebang_start, "#!"),
    line_comment: ($) => lineComment($, $._line_comment_start, "//"),
    block_comment: ($) => blockComment($, $._block_comment_start),
    nested_block_comment: ($) => blockComment($, $._nested_block_start),
    _separator: ($) => choice(";", $._line_break),
    _modifier_list: ($) =>
      repeat1(seq($.declaration_modifier, optional($._before_declaration))),
    declaration_modifier: ($) =>
      choice(
        seq(
          choice(...accessModifiers),
          optional(seq($._attached, "(", "set", ")")),
        ),
        ...ambiguousModifiers,
        "final",
        "override",
        "required",
        "convenience",
        "dynamic",
        "optional",
        "lazy",
        "indirect",
        "distributed",
        "_compilerInitialized",
        "_local",
        alias($._const_modifier, "_const"),
        "async",
        "static",
        "class",
        seq(
          "unowned",
          optional(seq($._attached, "(", choice("safe", "unsafe"), ")")),
        ),
        seq(
          "nonisolated",
          optional(seq($._attached, "(", choice("unsafe", "nonsending"), ")")),
        ),
      ),
    protocol_variable: ($) =>
      seq(
        optional(
          choice(
            $._member_declaration_prefix,
            constPrefix($, true, $._const_requirement),
          ),
        ),
        "var",
        alias($.typed_property, $.pattern_binding),
        optional($._before_body),
        field("body", alias($.requirement_block, $.accessor_block)),
      ),
    import_declaration: ($) =>
      seq(
        optional($._file_declaration_prefix),
        "import",
        choice(
          field("path", $.import_path),
          seq(
            choice(
              "typealias",
              "struct",
              "class",
              "enum",
              "protocol",
              "let",
              "var",
              "func",
            ),
            field("path", alias($.member_import_path, $.import_path)),
          ),
        ),
      ),
    import_path: ($) =>
      separated($._referenced_name, alias($._import_dot, ".")),
    member_import_path: ($) => {
      const dot = alias($._import_dot, ".");
      return choice(
        seq(
          separated($._referenced_name, dot),
          dot,
          choice($._referenced_name, $.operator_name),
        ),
        seq($.module_selector, choice($._identifier, $.operator_name)),
      );
    },
    extension_declaration: ($) =>
      seq(
        optional($._file_declaration_prefix),
        "extension",
        field("type", $._type),
        optional($.inheritance_clause),
        optional($.generic_where_clause),
        field("body", alias($.extension_block, $.member_block)),
      ),
    inheritance_clause: ($) => seq(":", separated($._inherited_type)),
    protocol_inheritance: ($) =>
      seq(
        ":",
        choice(
          separated($._inherited_type),
          seq("class", repeat(seq(",", $._inherited_type))),
        ),
      ),
    _inherited_type: ($) =>
      choice(
        $._inheritance_target,
        seq(
          $._inheritance_specifiers,
          alias($.qualified_inheritance, $.attributed_type),
        ),
      ),
    qualified_inheritance: ($) =>
      prec.right(
        1,
        seq(
          choice("isolated", $._const_specifier, $._nonsending_specifier),
          choice(
            $._inheritance_target,
            alias($.qualified_inheritance, $.attributed_type),
          ),
        ),
      ),
    _inheritance_target: ($) =>
      choice($._plain_type, alias($.inherited_modifier, $.attributed_type)),
    inheritance_attribute: ($) => attribute($, $._inheritance_at),
    inherited_modifier: ($) =>
      prec.right(
        1,
        choice(
          seq($._before_type_modifier, "nonisolated", $._plain_type),
          seq(
            choice(
              alias($.inheritance_attribute, $.attribute),
              $._type_attribute,
            ),
            $._inheritance_target,
          ),
        ),
      ),
    _member: ($) =>
      choice(
        $._member_declaration,
        $._member_macro,
        $._member_only,
        $.subscript_declaration,
        $.deinitializer_declaration,
      ),
    _member_only: ($) => choice($.initializer_declaration, $._diagnostic),
    _class_member: ($) =>
      choice(
        $._class_declaration,
        $._class_macro,
        $._member_only,
        alias($.class_subscript, $.subscript_declaration),
      ),
    member_block: ($) => block($, optional($._struct_members)),
    ...memberRules("struct", ($) => [$._member]),
    class_block: ($) => block($, optional($._class_members)),
    ...memberRules("class", ($) => [
      $._class_member,
      $.deinitializer_declaration,
    ]),
    extension_block: ($) => block($, optional($._extension_members)),
    ...memberRules("extension", ($) => [$._class_member]),
    subscript_declaration: ($) => subscript($, $._member_declaration_prefix),
    class_subscript: ($) => subscript($, $._class_declaration_prefix),
    protocol_block: ($) => block($, optional($._protocol_members)),
    ...memberRules("protocol", ($) => [
      alias($.member_typealias_declaration, $.typealias_declaration),
      alias($.member_function_requirement, $.function_declaration),
      alias($.protocol_initializer, $.initializer_declaration),
      $.associatedtype_declaration,
      $._member_macro,
      $._diagnostic,
      alias($.protocol_variable, $.variable_declaration),
      alias($.protocol_subscript, $.subscript_declaration),
    ]),
    enum_member_block: ($) => block($, optional($._enum_members)),
    ...memberRules("enum", ($) => [$._member, $.enum_case_declaration]),
    enum_case_declaration: ($) =>
      seq(
        optional($._member_declaration_prefix),
        "case",
        separated($.enum_case),
      ),
    enum_case: ($) =>
      seq(
        field("name", $._identifier),
        optional(
          choice(
            alias($.associated_values, $.tuple_type),
            seq(alias($._equal, "="), $._raw_value),
          ),
        ),
      ),
    associated_values: ($) =>
      seq("(", commaList(alias($.associated_value, $.tuple_type_element)), ")"),
    const_payload_attributes: ($) =>
      seq($._const_specifier, alias($.payload_attributes, $.attributed_type)),
    payload_attributes: ($) =>
      parameterAttributes(
        $,
        alias($.autoclosure_attribute, $.attribute),
        alias($.payload_attributes, $.attributed_type),
        $._concrete_plain_type,
        alias($._concrete_type_with_attributes, $.attributed_type),
      ),
    associated_value: ($) =>
      seq(
        $._payload_start,
        optional(seq(optional("_"), choice("_", $._element_label), ":")),
        field(
          "type",
          choice(
            $._concrete_declared_type,
            alias($.payload_attributes, $.attributed_type),
            alias($.const_payload_attributes, $.attributed_type),
          ),
        ),
        optional($._default_value),
      ),
    _raw_value: ($) =>
      choice(
        $._number,
        alias($.negative_number, $.prefix_expression),
        alias($.uninterpolated_string, $.string_literal),
        $.boolean_literal,
        $.nil_literal,
      ),
    negative_number: ($) =>
      seq(
        field("operator", alias($._attached_minus, $.prefix_operator)),
        field("operand", $._number),
      ),
    associatedtype_declaration: ($) =>
      seq(
        optional($._member_declaration_prefix),
        "associatedtype",
        field("name", $._associated_name),
        optional($.inheritance_clause),
        optional(seq(alias($._equal, "="), $._type)),
        optional($.generic_where_clause),
      ),
    initializer_declaration: ($) =>
      prec.right(seq(initializerHead($), optionalBody($))),
    deinitializer_declaration: ($) =>
      seq(
        optional($._member_declaration_prefix),
        "deinit",
        field("body", $.code_block),
      ),
    getter_block: ($) =>
      block($, optional($._result_items), alias($._getter_open, "{")),
    protocol_initializer: ($) =>
      initializerHead($, alias($.protocol_parameters, $.parameter_clause)),
    protocol_subscript: ($) =>
      subscript(
        $,
        $._member_declaration_prefix,
        alias($.requirement_block, $.accessor_block),
        alias($.protocol_subscript_parameters, $.parameter_clause),
      ),
    primary_associated_type_list: ($) =>
      seq("<", commaList($.primary_associated_type), ">"),
    primary_associated_type: ($) =>
      field("name", choice($._identifier, $._self_name)),
    result_block: ($) => block($, optional($._result_items)),
    _property_body: ($) =>
      choice(
        alias($.nonmember_accessors, $.accessor_block),
        alias($.getter_block, $.code_block),
      ),
    _member_property_body: ($) =>
      choice(
        $.accessor_block,
        alias($.observer_block, $.accessor_block),
        alias($.getter_block, $.code_block),
      ),
    ...accessorBlocks(),
    _accessor_prefix: ($) =>
      accessorPrefix($, "consuming", "borrowing", "__consuming"),
    coroutine_accessor: ($) => coroutineAccessor($, "_read"),
    read_accessor: ($) =>
      choice(
        coroutineAccessor($, "_read"),
        accessor(
          $,
          choice(seq(optional("yielding"), "get"), "unsafeAddress"),
          resultBlock($),
        ),
      ),
    set_accessor: ($) => namedAccessor($, "set"),
    init_accessor: ($) => namedAccessor($, "init"),
    will_accessor: ($) => namedAccessor($, "willSet"),
    did_accessor: ($) => namedAccessor($, "didSet"),
    modify_accessor: ($) => coroutineAccessor($, "_modify"),
    address_accessor: ($) =>
      accessor($, "unsafeMutableAddress", resultBlock($)),
    borrow_accessor: ($) => accessor($, "borrow", resultBlock($)),
    mutate_accessor: ($) =>
      accessor($, "mutate", alias($.mutate_code_block, $.code_block)),
    effectful_accessor: ($) => seq($._effectful_getter, resultBlock($)),
    _effectful_getter: ($) =>
      accessor(
        $,
        seq(optional("yielding"), "get"),
        alias($.plain_effects, $.function_effects),
      ),
    requirement_block: ($) => {
      function pair(read, write) {
        const getter = alias(read, $.accessor_declaration);
        const setter = alias(write, $.accessor_declaration);
        return choice(seq(getter, optional(setter)), seq(setter, getter));
      }
      return seq(
        "{",
        choice(
          pair($.get_requirement, $.set_requirement),
          pair($.borrow_requirement, $.mutate_requirement),
          alias($._effectful_getter, $.accessor_declaration),
        ),
        "}",
      );
    },
    get_requirement: ($) => accessor($, seq(optional("yielding"), "get")),
    set_requirement: ($) => accessor($, "set"),
    borrow_requirement: ($) => accessor($, "borrow"),
    mutate_requirement: ($) => accessor($, "mutate"),
    operator_declaration: ($) => {
      const declaration = (fixity, name) =>
        seq(
          fixity,
          optional($._before_declaration),
          "operator",
          field("name", name),
        );
      return choice(
        declaration("prefix", alias($._prefix_name, $.operator_name)),
        declaration("postfix", alias($._postfix_name, $.operator_name)),
        seq(
          declaration("infix", $.operator_name),
          optional(seq(":", $._referenced_name)),
        ),
      );
    },
    precedencegroup_declaration: ($) =>
      seq(
        "precedencegroup",
        field("name", choice($._identifier, $._self_name)),
        "{",
        repeat(
          choice(
            alias($.higher_than, $.precedencegroup_attribute),
            alias($.lower_than, $.precedencegroup_attribute),
            alias($.assignment_flag, $.precedencegroup_attribute),
            alias($.associativity, $.precedencegroup_attribute),
          ),
        ),
        "}",
      ),
    higher_than: ($) => seq("higherThan", ":", separated($._referenced_name)),
    lower_than: ($) => seq("lowerThan", ":", separated($._referenced_name)),
    assignment_flag: ($) => seq("assignment", ":", $.boolean_literal),
    associativity: () =>
      seq("associativity", ":", choice("left", "right", "none")),

    ...rootRules,
    ...bodyRules,
    ...variants("yield", yieldRules),
    ...variants("mutate", {
      ...statementRules,
      _item: ($) => choice(statementRules._item($), $._accessed_address),
      return_statement: ($) =>
        controlTransfer($, "return", choice($._value, $._accessed_address)),
    }),
    typed_property: ($) =>
      seq(
        field("pattern", $._identifier),
        field("type_annotation", $.type_annotation),
      ),
    observed_property: ($) =>
      seq(
        field("pattern", $._identifier),
        field(
          "type_annotation",
          alias($.observed_annotation, $.type_annotation),
        ),
      ),
    observed_annotation: ($) =>
      typeAnnotation(
        choice(
          $.optional_type,
          alias($.optional_box, $.optional_type),
          $._unwrapped_type,
          $.tuple_type,
        ),
      ),
    shared_binding: ($) => field("pattern", $._identifier),
    case_variable: ($) =>
      prec(
        2,
        choice(
          borrowedName($),
          seq(
            choice("let", "var"),
            $._after_keyword,
            choice(
              boundName($),
              rename($.borrowed_variable, $.value_binding_pattern),
            ),
          ),
        ),
      ),
    borrowed_variable: ($) => borrowedName($),
    _default_label: () => seq(optional(seq("@", "unknown")), "default", ":"),
    _type_operand: ($) =>
      seq(
        $._before_type_operand,
        choice(
          $.attributed_type,
          alias($.operand_function_type, $.function_type),
          $._boxed_type,
        ),
      ),
    _macro_head: ($) =>
      prec.right(
        5,
        seq(
          alias($._macro_pound, "#"),
          optional($.module_selector),
          field("name", $._member_name),
          optional($.generic_argument_clause),
        ),
      ),
    bare_expansion: ($) => $._macro_head,
    literal_expansion: ($) => builtinHead($, $._literal_pound),
    availability_condition: ($) => {
      const argument = alias($.condition_platform, $.availability_argument);
      const clause = (keyword, args) =>
        seq(keyword, $._same_line, "(", args, ")");
      return choice(
        clause(
          "#available",
          seq(
            repeat(seq(argument, ",")),
            "*",
            repeat(seq(",", choice(argument, "*"))),
          ),
        ),
        clause("#unavailable", commaList(argument)),
      );
    },
    symbol_condition: ($) =>
      seq(
        builtinHead($, $._symbol_pound),
        $._same_line,
        alias($.symbol_arguments, $.argument_clause),
      ),
    symbol_arguments: ($) =>
      seq("(", alias($.symbol_argument, $.argument), ")"),
    symbol_argument: ($) => field("value", $._expression),
    condition_platform: ($) =>
      seq(
        $._before_platform,
        choice($._identifier, $._projection, $._self_name),
        optional($._availability_version),
      ),
    availability_argument: ($) =>
      seq(choice($._identifier, $._projection), $._availability_version),
    _availability_version: ($) => alias($._platform_version, $.version),
    _platform_version: ($) =>
      seq(
        alias(/[0-9]+/, $.decimal_digits),
        optional(seq($._version_part, optional($._version_part))),
      ),
    _if: ($) => conditionalDirective($, "#if"),
    _case_if: ($) => conditionalDirective($, alias($._case_if_keyword, "#if")),
    _elseif: ($) => conditionalDirective($, "#elseif", $._elseif_condition),
    _else: ($) => seq("#else", $._else_end),
    _endif: ($) => seq("#endif", optional($._endif_end)),
    _directive_condition: ($) =>
      choice(
        $._directive_operand,
        alias($.directive_sequence, $.infix_expression),
      ),
    _directive_operand: ($) =>
      choice(
        $.boolean_literal,
        $._directive_name,
        $._platform_query,
        $._bit_width_query,
        $._version_query,
        $._import_query,
        $._compiler_query,
        alias($.directive_negation, $.prefix_expression),
        alias($.directive_group, $.parenthesized_expression),
        alias($.directive_call, $.call_expression),
        seq($._unchecked_call, alias($.unchecked_call, $.call_expression)),
      ),
    directive_sequence: ($) =>
      conditionSequence($, $._directive_operand, $._condition_infix),
    directive_negation: ($) =>
      seq(
        field("operator", alias($._condition_prefix, $.prefix_operator)),
        field(
          "operand",
          choice($._directive_operand, alias("await", $.identifier)),
        ),
      ),
    directive_group: ($) =>
      seq("(", $._directive_condition, optional(","), ")"),
    ...keywordNameRules("_platform_query", [
      "os",
      "arch",
      "objectFormat",
      "targetEnvironment",
      "hasFeature",
      "hasAttribute",
      "_ptrauth",
      "_runtime",
      "_endian",
    ]),
    ...keywordNameRules("_bit_width_query", [
      "_pointerBitWidth",
      "_hasAtomicBitWidth",
    ]),
    ...keywordNameRules("_version_query", ["swift", "compiler"]),
    ...keywordNameRules("_import_query", ["canImport"]),
    ...keywordNameRules("_compiler_query", ["_compiler_version"]),
    directive_call: ($) => {
      const call = (name, args) =>
        seq(
          field("function", name),
          field("arguments", alias(args, $.argument_clause)),
        );
      return choice(
        call($._platform_query, $.platform_arguments),
        call($._bit_width_query, $.bit_width_arguments),
        call(choice($._version_query, $._compiler_query), $.version_arguments),
        call($._import_query, $.import_arguments),
        call($._compiler_query, $.compiler_arguments),
      );
    },
    unchecked_call: ($) =>
      seq(
        field("function", $._directive_path),
        field("arguments", alias($.unchecked_arguments, $.argument_clause)),
      ),
    unchecked_arguments: ($) =>
      seq(
        "(",
        optional(
          commaList(
            choice(
              alias($.unchecked_argument, $.argument),
              seq($._before_version, alias($.import_version, $.argument)),
            ),
          ),
        ),
        ")",
      ),
    unchecked_argument: ($) =>
      argument(
        $,
        choice(
          $._unchecked_operand,
          alias($.unchecked_sequence, $.infix_expression),
          $._operator_reference,
        ),
      ),
    unchecked_sequence: ($) =>
      conditionSequence($, $._unchecked_operand, $._unchecked_infix),
    _unchecked_operand: ($) =>
      choice(
        $._operand,
        seq($._before_version, $.version),
        alias($.unchecked_comparison, $.prefix_expression),
      ),
    unchecked_comparison: ($) =>
      seq(
        field("operator", $.prefix_operator),
        $._before_version,
        field("operand", $.version),
      ),
    platform_arguments: ($) => predicateArguments($, $.platform_argument),
    platform_argument: ($) => field("value", $._directive_name),
    bit_width_arguments: ($) =>
      predicateArguments($, $.platform_argument, $._before_bit_width),
    version_arguments: ($) => predicateArguments($, $.version_argument),
    version_argument: ($) =>
      field("value", alias($.version_comparison, $.prefix_expression)),
    compiler_arguments: ($) =>
      predicateArguments($, $.diagnostic_message, $._before_compiler_build),
    import_arguments: ($) =>
      seq(
        "(",
        alias($.import_argument, $.argument),
        optional(seq(",", alias($.import_version, $.argument))),
        optional(","),
        ")",
      ),
    import_argument: ($) => field("value", $._directive_path),
    import_version: ($) =>
      seq(
        field(
          "label",
          alias(choice("_version", "_underlyingVersion"), $.identifier),
        ),
        ":",
        field(
          "value",
          choice(
            $.version,
            alias($.version_comparison, $.prefix_expression),
            $.string_literal,
          ),
        ),
      ),
    _directive_path: ($) =>
      choice($._directive_name, alias($.directive_member, $.member_expression)),
    directive_member: ($) =>
      member($, $._directive_path, field("member", $._member_name)),
    version_comparison: ($) =>
      seq(
        field("operator", alias($._condition_prefix, $.prefix_operator)),
        field("operand", $.version),
      ),
    version: ($) =>
      seq(alias(/[0-9]+/, $.decimal_digits), repeat($._version_part)),
    _version_part: ($) => seq(alias($._decimal_point, "."), $.decimal_digits),
    yield_statement: ($) => {
      const value = choice($._expression, $._accessed_address);
      return seq(
        $._before_yield,
        "yield",
        choice(
          seq("(", choice(value, $._operator_reference), optional(","), ")"),
          seq($._yield_value_start, value),
        ),
      );
    },
    fallthrough_statement: () => "fallthrough",
    defer_statement: ($) => seq("defer", field("body", $.code_block)),
    _switch_diagnostics: ($) => repeat1($._diagnostic),
    _line_directive: ($) => choice($.source_location_directive, $._diagnostic),
    _diagnostic: ($) => alias($.diagnostic_expansion, $.macro_expansion),
    diagnostic_expansion: ($) =>
      seq(
        alias($._diagnostic_pound, "#"),
        field("name", $._identifier),
        $._same_line,
        alias($.diagnostic_arguments, $.argument_clause),
        $._directive_end,
      ),
    diagnostic_arguments: ($) =>
      seq("(", alias($.diagnostic_message, $.argument), ")"),
    diagnostic_message: ($) =>
      field("value", alias($.uninterpolated_string, $.string_literal)),
    uninterpolated_string: ($) =>
      seq(
        $.string_open,
        repeat(choice($.string_content, $._string_escape)),
        $.string_close,
      ),
    source_location_directive: ($) =>
      seq(
        "#sourceLocation",
        $._same_line,
        "(",
        choice(
          ")",
          seq(
            "file",
            ":",
            alias($.static_string, $.string_literal),
            ",",
            "line",
            ":",
            $.integer_literal,
            alias($._location_close, ")"),
          ),
        ),
      ),
    _string_escape: ($) =>
      choice(alias($._string_simple_escape, $.string_escape), $.string_escape),
    string_escape: ($) =>
      seq(
        $.string_unicode_start,
        joined("{"),
        field("digits", $.string_hex_digits),
        joined("}"),
      ),
    string_hex_digits: () => joined(/[a-fA-F0-9]{1,8}/),
    interpolation_open: ($) =>
      seq(alias($._interpolation_start, $.interpolation_prefix), joined("(")),
    static_string: ($) =>
      choice(
        seq(alias($._static_string_open, $.string_open), $.string_close),
        $._nonempty_static_string,
      ),
    _nonempty_static_string: ($) =>
      seq(
        alias($._static_string_open, $.string_open),
        repeat1(choice($.string_content, $._string_escape)),
        $.string_close,
      ),
    _label: ($) => choice("_", $._named_label),
    _named_label: ($) => names($, reserved("label", $._word)),
    _argument_name: ($) => choice("_", $._named_argument),
    _named_argument: ($) => choice($._element_label, $._projection),
    _element_label: ($) =>
      choice($._identifier, alias($._keyword_label, $.identifier)),
    _reference_name: ($) => choice($._identifier, $.module_qualified_name),
    module_selector: ($) =>
      seq(field("name", $._identifier), alias($._module_separator, "::")),
    module_qualified_name: ($) =>
      seq($.module_selector, field("name", $._member_name)),
    _operator_reference: ($) =>
      choice(
        $.operator_reference,
        alias($.selected_operator, $.module_qualified_name),
      ),
    selected_operator: ($) =>
      seq($.module_selector, field("name", $.operator_reference)),
    _member_name: ($) => choice($._named_member, alias("self", $.identifier)),
    _named_member: ($) => {
      const keywords = {
        fallthrough: $.fallthrough_statement,
        nil: $.nil_literal,
        super: $.super_expression,
      };
      return choice(
        $._identifier,
        $._projection,
        alias($._try_member, $.identifier),
        alias(
          choice(
            ...reservedWords
              .filter((word) => word !== "self")
              .map((word) => keywords[word] ?? word),
          ),
          $.identifier,
        ),
      );
    },
    _declaration_attribute: ($) => seq($.attribute, $._attribute_end),
    _type_attribute: ($) =>
      seq(alias($.type_attribute, $.attribute), $._attribute_end),
    attribute: ($) =>
      choice(
        $._general_attribute,
        attribute($, $._declaration_at),
        builtinAttribute($, "objc", true),
        builtinAttribute($, "export"),
        builtinAttribute($, "inline"),
        builtinAttribute($, "effects"),
        builtinAttribute($, "attached"),
        builtinAttribute($, "freestanding"),
        builtinAttribute($, "available"),
        builtinAttribute($, "back_deployed"),
        builtinAttribute($, "file_abi"),
        builtinAttribute($, "member_abi"),
        builtinAttribute($, "class_abi"),
        builtinAttribute($, "documentation"),
        builtinAttribute($, "originally_defined_in"),
        builtinAttribute($, "specialized"),
        builtinAttribute($, "differentiable", true),
      ),
    _attribute: ($) =>
      choice($._declaration_attribute, conditionalAttributes($)),
    _attributes: attributeList,
    _statement_attributes: ($) =>
      choice(
        seq(conditionalAttributes($), repeat($._attribute)),
        seq(
          $._declaration_attribute,
          repeat(
            choice(
              $._attribute,
              alias(
                $.following_conditional_compilation_block,
                $.conditional_compilation_block,
              ),
            ),
          ),
        ),
      ),
    following_conditional_compilation_block: ($) =>
      conditionalBlock($, (name) =>
        choice(
          alias($[`empty_${name}`], $[name]),
          alias($[`inactive_${name}`], $[name]),
        ),
      ),
    ...conditionalAttributeRules(),
    escaping_attribute: ($) => attribute($, $._escaping_at),
    autoclosure_attribute: ($) => attribute($, $._autoclosure_at),
    type_attribute: ($) =>
      choice(
        $._general_attribute,
        builtinAttribute($, "isolated"),
        builtinAttribute($, "convention"),
      ),
    builtin_attribute_name: ($) =>
      field("name", choice($._identifier, alias("rethrows", $.identifier))),
    _general_attribute: ($) => {
      function custom(at, name) {
        return prec.right(
          seq(
            alias(at, "@"),
            field("name", name),
            optional("..."),
            optional($.attribute_arguments),
          ),
        );
      }
      return choice(
        custom($._attribute_at, $._attribute_name),
        custom(
          $._prefixed_type_at,
          choice(
            alias($.attribute_pack, $.pack_type),
            alias($.attribute_opaque, $.opaque_type),
            alias($.attribute_existential, $.existential_type),
          ),
        ),
        attribute($, $._bare_attribute_at),
      );
    },
    _attribute_name: ($) =>
      choice(
        $._attribute_primary,
        alias($.attribute_composition, $.composition_type),
      ),
    _attribute_primary: ($) =>
      choice(
        $._type_reference,
        alias($.attribute_qualified_type, $.qualified_type),
        alias($.attribute_metatype_type, $.metatype_type),
        alias($.attribute_optional_type, $.optional_type),
        alias(
          $.attribute_implicitly_unwrapped_type,
          $.implicitly_unwrapped_type,
        ),
      ),
    ...typeSuffixRules("attribute_", "_attribute_primary"),
    attribute_implicitly_unwrapped_type: ($) =>
      unwrappedType($, $._attribute_primary),
    attribute_composition: ($) =>
      prec.left(
        2,
        seq($._attribute_name, alias($._type_ampersand, "&"), $._simple_type),
      ),
    attribute_pack: ($) => seq("each", $._simple_type),
    attribute_opaque: ($) => seq("some", $._constraint_type),
    attribute_existential: ($) => seq("any", $._constraint_type),
    objc_arguments: ($) => attributeArguments($, $._objc_name),
    _objc_name: ($) =>
      choice($._member_name, repeat1(seq(optional($._member_name), ":"))),
    ...keywordNameRules("_inline_kind", ["always", "__always", "never"]),
    ...keywordNameRules("_export_kind", ["implementation", "interface"]),
    ...keywordNameRules("_attached_role", [
      "member",
      "accessor",
      "memberAttribute",
      "peer",
      "conformance",
      "extension",
      "body",
    ]),
    ...keywordNameRules("_freestanding_role", ["declaration", "expression"]),
    ...keywordNameRules("_before_label", ["before"]),
    ...keywordNameRules("_isolation_kind", ["any"]),
    ...keywordNameRules("_convention_kind", ["c", "swift", "thin", "block"]),
    ...keywordNameRules("_convention_label", ["cType"]),
    ...keywordNameRules("_visibility_label", ["visibility"]),
    ...keywordNameRules("_visibility_level", accessModifiers),
    ...keywordNameRules("_metadata_label", ["metadata"]),
    ...keywordNameRules("_module_label", ["module"]),
    ...keywordNameRules(
      "_standalone_version",
      standaloneVersions,
      "_raw_identifier_open",
    ),
    ...keywordNameRules("_availability_status", [
      "unavailable",
      "deprecated",
      "noasync",
    ]),
    ...keywordNameRules("_availability_platform", availabilityOptions),
    ...keywordNameRules("_availability_version_label", [
      "introduced",
      "deprecated",
      "obsoleted",
    ]),
    ...keywordNameRules("_availability_string_label", ["message", "renamed"]),
    inline_arguments: ($) => attributeArguments($, $._inline_kind),
    export_arguments: ($) => attributeArguments($, $._export_kind),
    effects_arguments: ($) =>
      attributeArguments($, seq($._identifier, repeat($._attribute_token))),
    attached_arguments: ($) => attributeArguments($, $._attached_macro),
    _attached_macro: ($) => macroRole($, $._attached_role),
    freestanding_arguments: ($) => attributeArguments($, $._freestanding_macro),
    _freestanding_macro: ($) => macroRole($, $._freestanding_role),
    available_arguments: ($) =>
      choice(
        attributeArguments($, $._availability),
        attributeArguments(
          $,
          $._unknown_availability,
          $._before_unknown_platforms,
        ),
      ),
    _unknown_availability: ($) =>
      seq(
        choice($._identifier, $._projection),
        $._availability_version,
        repeat(seq(",", $._availability_entry)),
      ),
    _availability: ($) => {
      const star = alias("*", $.operator_name);
      const special = $._standalone_version;
      const status = $._availability_status;
      return choice(
        seq(special, $._availability_version),
        seq(
          choice(
            $._identifier,
            $._projection,
            alias($.quoted_standalone_version, $.identifier),
          ),
          $._availability_version,
          repeat(seq(",", $._availability_entry)),
          ",",
          star,
          repeat(seq(",", choice($._availability_entry, star))),
        ),
        seq(
          choice(star, special, $._identifier, $._projection),
          ",",
          repeat(seq($._availability_option, ",")),
          choice(
            $._availability_option,
            seq(status, repeat(seq(",", $._availability_option))),
          ),
        ),
      );
    },
    _availability_entry: ($) =>
      choice(
        seq(
          choice(
            alias(
              choice(
                reserved("availability", $._word),
                $._supplementary_word,
                $.raw_identifier,
              ),
              $.identifier,
            ),
            $._projection,
            $._self_name,
          ),
          optional($._availability_version),
        ),
        seq($._availability_platform, $._availability_version),
      ),
    _availability_option: ($) =>
      choice(
        seq($._availability_version_label, ":", $._availability_version),
        seq(
          $._availability_string_label,
          ":",
          alias($.static_string, $.string_literal),
        ),
      ),
    back_deployed_arguments: ($) => attributeArguments($, $._back_deployment),
    _back_deployment: ($) => seq($._before_label, ":", platformVersions($)),
    ...abiDeclarations("file"),
    ...abiDeclarations("member"),
    ...abiDeclarations("class"),
    documentation_arguments: ($) =>
      attributeArguments($, optional($._documentation_options)),
    _documentation_options: ($) =>
      commaList(
        choice(
          alias($.visibility_argument, $.argument),
          alias($.metadata_argument, $.argument),
        ),
      ),
    visibility_argument: ($) =>
      seq(
        field("label", $._visibility_label),
        ":",
        field("value", $._visibility_level),
      ),
    metadata_argument: ($) =>
      seq(
        field("label", $._metadata_label),
        ":",
        field("value", choice($._identifier, $._projection, $.string_literal)),
      ),
    originally_defined_in_arguments: ($) =>
      attributeArguments($, $._original_definition),
    _original_definition: ($) =>
      seq(
        alias($.original_module_argument, $.argument),
        ",",
        platformVersions($),
      ),
    original_module_argument: ($) =>
      seq(
        field("label", $._module_label),
        ":",
        field("value", alias($._nonempty_static_string, $.string_literal)),
      ),
    specialized_arguments: ($) => attributeArguments($, $._specialization),
    _specialization: ($) =>
      seq(repeat(seq($.argument, ",")), $.generic_where_clause),
    differentiable_arguments: ($) =>
      attributeArguments($, optional($._differentiation)),
    _differentiation: ($) =>
      choice(
        seq(separated($.argument), optional($.generic_where_clause)),
        $.generic_where_clause,
      ),
    isolated_arguments: ($) => attributeArguments($, $._isolation_kind),
    convention_arguments: ($) =>
      attributeArguments(
        $,
        seq(
          $._convention_kind,
          optional(
            seq(
              ",",
              $._convention_label,
              ":",
              alias($.static_string, $.string_literal),
            ),
          ),
        ),
      ),
    attribute_arguments: ($) => attributeArguments($, optional($._arguments)),
    _attribute_token: ($) =>
      choice(
        $._member_name,
        $.module_qualified_name,
        alias($.selected_operator, $.module_qualified_name),
        $.integer_literal,
        $.floating_point_literal,
        $.string_literal,
        $.regex_literal,
        $.operator_name,
        $._shorthand_argument,
        alias($._arrow, "->"),
        "\\",
        ".",
        ":",
        ",",
        "@",
        "#",
        ";",
        $.attribute_group,
      ),
    attribute_group: ($) =>
      choice(
        seq("(", repeat($._attribute_token), ")"),
        seq("[", repeat($._attribute_token), "]"),
        seq("{", repeat($._attribute_token), "}"),
      ),
    _default_value: ($) => seq(alias($._equal, "="), $._expression),
    ...parameterRules("", true, false),
    ...parameterRules("protocol_", false, false),
    ...parameterRules("subscript_", true, true),
    ...parameterRules("protocol_subscript_", false, true),
    variadic_parameter: ($) => variadicParameter($, false, false),
    labeled_variadic: ($) => variadicParameter($, true, false),
    labeled_subscript_variadic: ($) => variadicParameter($, true, true),
    closure_parameter_clause: ($) => {
      const variadic = alias($.variadic_closure_parameter, $.closure_parameter);
      return seq(
        "(",
        repeat(seq($.closure_parameter, ",")),
        optional(choice($.closure_parameter, seq(variadic, optional(",")))),
        ")",
      );
    },
    closure_parameter: ($) =>
      seq(
        closureHead($),
        optional(alias($.closure_annotation, $.type_annotation)),
      ),
    variadic_closure_parameter: ($) =>
      seq(
        closureHead($),
        alias($.variadic_annotation, $.type_annotation),
        "...",
      ),
    return_clause: ($) =>
      seq(alias($._arrow, "->"), field("type", $._signature_result_type)),
    function_result: ($) =>
      seq(
        alias($._function_arrow, "->"),
        field("type", $._signature_result_type),
      ),
    closure_result: ($) =>
      seq(alias($._arrow, "->"), field("type", $._function_result_type)),
    _const_specifier: ($) =>
      prec.right(repeat1(seq($._before_const_type, "_const"))),
    ...parameterTypes("", "_declared_type"),
    _nonsending_specifier: ($) =>
      seq($._before_type_modifier, "nonisolated", "(", "nonsending", ")"),
    _ownership: () => {
      const ownership = choice(
        "inout",
        "borrowing",
        "consuming",
        "__owned",
        "__shared",
      );
      return choice(
        ownership,
        "isolated",
        prec.dynamic(1, seq(ownership, "isolated")),
        prec.dynamic(1, seq("isolated", ownership)),
      );
    },
    closure_annotation: ($) => parameterAnnotation($, false),
    variadic_annotation: ($) => typeAnnotation($._type),
    type_annotation: ($) => typeAnnotation($._declared_type),
    ...typeRules("inferred"),
    ...typeNameRules(false),
    ...opaqueTypes,
    ...variants("concrete", {
      ...typeRules("concrete"),
      ...typeNameRules(true),
    }),
    ...variants("signature", {
      ...typeRules("signature"),
      ...opaqueTypes,
      ...resultTypes("", "_declared_type"),
      ...subscriptTypes("", "_declared_type"),
      ...parameterTypes("", "_declared_type", ($) =>
        choice($._qualifier, $._const_inout),
      ),
      parameter_annotation: ($) => parameterAnnotation($, true),
      required_parameter_annotation: ($) =>
        seq(
          ":",
          choice(
            field("type", choice($._grouped_inout, parameterPack($))),
            modifiedParameter($, $._inout_specifiers, $.qualified_inout),
          ),
        ),
      subscript_annotation: ($) =>
        seq(
          ":",
          choice(
            field(
              "type",
              choice(
                $._declared_type,
                $._parameter_attributes_type,
                $._grouped_subscript_type,
              ),
            ),
            modifiedParameter(
              $,
              $._subscript_specifiers,
              $.qualified_subscript,
            ),
          ),
        ),
      required_subscript_annotation: ($) =>
        typeAnnotation(
          choice(
            rename($.pack_expansion_type, $.pack_type),
            rename($.subscript_pack, $.pack_type),
          ),
        ),
      subscript_pack: ($) =>
        packExpansion(
          $._parameter_attributes_type,
          $._grouped_subscript_type,
          seq(
            $._subscript_specifiers,
            rename($.function_qualified_subscript, $.attributed_type),
          ),
        ),
      variadic_annotation: ($) => typeAnnotation($._type),
    }),
    any_type: () => field("name", "Any"),
    self_type_identifier: ($) =>
      prec.right(
        3,
        seq(
          field("name", alias("self", $.identifier)),
          optional($.generic_argument_clause),
        ),
      ),
    unselected_type: ($) =>
      prec.right(
        3,
        seq(field("name", $._type_name), optional($.generic_argument_clause)),
      ),
    _key_path_mark: ($) =>
      choice(
        alias($._attached_question, "?"),
        alias($._attached_exclamation, "!"),
      ),
    inferred_type: () => "_",
    inline_array_expression: ($) =>
      seq($._before_inline_array, inlineArrayHead($), "]"),
    ...variants("operand", {
      ...baseTypeRules("inferred"),
      labeled_type_element: ($) =>
        seq($._named_argument, ":", field("type", $._type)),
      _type: ($) =>
        choice(
          $._constraint_type,
          $.attributed_type,
          $.existential_type,
          rename($.optional_box, $.optional_type),
          $.function_type,
          $.pack_type,
        ),
      attributed_type: ($) =>
        choice($._nonsending_type, $._type_with_attributes),
      ...functionTypeRules("operand_parameters", ($) =>
        choice($._type, rename($.nonsending_result, $.attributed_type)),
      ),
    }),
    operand_parameters: ($) =>
      seq(
        choice(
          $._tuple_open,
          seq("(", commaList(alias($.operand_parameter, $.tuple_type_element))),
        ),
        ")",
      ),
    _tuple_open: () => "(",
    operand_parameter: ($) =>
      seq(
        optional(seq(choice("_", $._named_argument), ":")),
        choice(
          $._operand_element,
          field(
            "type",
            choice(
              $._operand_expandable_type,
              rename($.operand_pack, $.pack_type),
            ),
          ),
        ),
      ),
    _qualifier: ($) =>
      seq(
        optional($._const_specifier),
        choice($._ownership, "sending", $._nonsending_specifier),
      ),
    _const_inout: ($) =>
      prec(2, seq(optional($._const_specifier), "inout", $._const_specifier)),
    nonsending_parameter: ($) =>
      prec.right(1, seq($._nonsending_specifier, $._modified_parameter)),
    nonsending_result: ($) =>
      prec.right(
        1,
        seq(
          $._nonsending_specifier,
          choice(
            $._grouped_result,
            seq(
              $._result_specifiers,
              rename($.function_qualified_result, $.attributed_type),
            ),
          ),
        ),
      ),
    _operand_attributes_type: ($) =>
      choice(
        rename($.parameter_attributes, $.attributed_type),
        rename($.nonsending_parameter, $.attributed_type),
      ),
    ...groupedTypes("operand", ($) =>
      choice(
        field("type", $._operand_attributes_type),
        modifiedParameter($, $._operand_specifiers, $.function_qualified_inout),
      ),
    ),
    operand_element: ($) =>
      seq(
        optional(seq("_", ":")),
        choice(
          $._operand_element,
          field("type", rename($.operand_pack, $.pack_type)),
        ),
      ),
    operand_pack: ($) =>
      packExpansion(
        $._grouped_operand,
        $._operand_attributes_type,
        seq(
          $._operand_specifiers,
          rename($.function_qualified_inout, $.attributed_type),
        ),
      ),
    function_effects: ($) => effects($.throws_clause),
    throws_clause: ($) => choice("rethrows", $._plain_throws),
    plain_effects: ($) => effects(alias($._plain_throws, $.throws_clause)),
    _plain_throws: ($) =>
      seq("throws", optional(seq(alias($._throws_open, "("), $._type, ")"))),
    _integer_argument: ($) => seq(optional("-"), $.integer_literal),
    _integer_count: ($) =>
      seq(optional(alias($._attached_minus, "-")), $.integer_literal),
    generic_parameter_clause: ($) =>
      seq("<", commaList($.generic_parameter), ">"),
    generic_parameter: ($) =>
      seq(
        optional($._attributes),
        optional(choice("each", "let")),
        field("name", choice($._type_word, $._self_name)),
        optional(alias($.generic_constraint, $.type_annotation)),
      ),
    generic_constraint: ($) =>
      seq(":", $._before_constraint, field("type", $._declared_type)),
    generic_where_clause: ($) => seq("where", separated($.generic_requirement)),
    generic_requirement: ($) =>
      choice(
        seq(field("left", $._expandable_type), ":", field("right", $._type)),
        seq(
          field("left", $._generic_argument),
          "==",
          field("right", $._type_argument),
        ),
      ),

    _number: ($) => choice($.integer_literal, $.floating_point_literal),
    argument_label: ($) => seq($._argument_name, ":"),
    argument_names: ($) =>
      seq(alias($._names_open, "("), repeat1($.argument_label), ")"),
    wildcard_expression: () => "_",
    boolean_literal: () => choice("false", "true"),
    nil_literal: () => "nil",
    instance_self: () => "self",
    self_expression: () => choice("self", "Self"),
    super_expression: () => "super",
    implicit_member_expression: ($) =>
      seq(".", optional($.module_selector), field("member", $._member_name)),
    implicit_compound_name: ($) =>
      compoundName($, $.implicit_member_expression),
    _named_pattern: ($) =>
      choice($._identifier, alias($.named_tuple, $.tuple_pattern)),
    named_tuple: ($) =>
      seq(
        "(",
        repeat(seq(alias($.discard_element, $.tuple_pattern_element), ",")),
        alias($.named_element, $.tuple_pattern_element),
        repeat(seq(",", $.tuple_pattern_element)),
        optional(","),
        ")",
      ),
    named_element: ($) => tuplePatternElement($, $._named_pattern),
    _discard_pattern: ($) =>
      choice($.wildcard_pattern, alias($.discard_tuple, $.tuple_pattern)),
    discard_tuple: ($) => {
      const element = alias($.discard_element, $.tuple_pattern_element);
      return seq("(", repeat(seq(element, ",")), optional(element), ")");
    },
    discard_element: ($) => tuplePatternElement($, $._discard_pattern),
    _binding_pattern: ($) =>
      choice($._identifier, $.wildcard_pattern, $.tuple_pattern),
    wildcard_pattern: () => onlyPattern("_"),
    tuple_pattern: ($) => tuplePattern($.tuple_pattern_element),
    tuple_pattern_element: ($) => tuplePatternElement($, $._binding_pattern),
    empty_tuple: ($) =>
      tuplePattern(alias($.empty_tuple_element, $.tuple_pattern_element)),
    empty_tuple_element: ($) =>
      tuplePatternElement($, alias($.empty_tuple, $.tuple_pattern)),
    condition_tuple: ($) =>
      tuplePattern(alias($.condition_tuple_element, $.tuple_pattern_element)),
    condition_tuple_element: ($) => tuplePatternElement($, conditionPattern($)),
    _loop_pattern: ($) =>
      choice(
        $._identifier,
        $.wildcard_pattern,
        alias($.loop_variable, $.value_binding_pattern),
        alias($.loop_tuple, $.tuple_pattern),
      ),
    loop_variable: ($) => seq("var", $._binding_pattern),
    loop_tuple: ($) =>
      tuplePattern(alias($.loop_tuple_element, $.tuple_pattern_element)),
    loop_tuple_element: ($) => tuplePatternElement($, $._loop_pattern),
    regex_literal: ($) =>
      seq(
        $.regex_open,
        optional(field("pattern", $.regex_pattern)),
        $.regex_close,
      ),
    regex_pattern: ($) =>
      choice(
        seq(
          choice($.regex_multiline_start, repeat1($.regex_global_option)),
          optional($._regex_body),
        ),
        seq(
          field("body", $.regex_alternation),
          optional($.regex_verbose_whitespace),
        ),
      ),
    _regex_body: ($) => {
      const space = $.regex_verbose_whitespace;
      return choice(
        space,
        seq(
          optional(space),
          field("body", $.regex_alternation),
          optional(space),
        ),
      );
    },
    regex_alternation: ($) => {
      const space = optional($.regex_verbose_whitespace);
      const branch = seq($.regex_concatenation, space);
      return choice(
        $.regex_concatenation,
        seq(
          optional(branch),
          "|",
          repeat(seq(space, optional(branch), "|")),
          optional(seq(space, $.regex_concatenation)),
        ),
      );
    },
    regex_concatenation: ($) => $._regex_terms,
    _regex_terms: ($) =>
      seq(
        optional(seq($._regex_terms, optional($.regex_verbose_whitespace))),
        choice(
          $._regex_atom,
          $.regex_anchor,
          $.regex_match_reset,
          $.regex_quoted_sequence,
          $._regex_assertion,
          $.regex_backtracking_directive,
          $.regex_repetition,
          $.regex_flag_setting,
          $.regex_comment_group,
          $.regex_verbose_comment,
        ),
      ),
    _regex_trivia: ($) =>
      choice($.regex_verbose_whitespace, $.regex_verbose_comment),
    regex_repetition: ($) =>
      seq(
        field("operand", $._regex_atom),
        optional($.regex_verbose_whitespace),
        field("quantifier", $.regex_quantifier),
      ),
    regex_quantifier: ($) =>
      seq(
        field("amount", $.regex_quant_amount),
        optional(
          seq(
            optional($.regex_verbose_whitespace),
            field("modifier", choice("?", "+")),
          ),
        ),
      ),
    regex_quant_amount: ($) =>
      choice(
        field("operator", choice("*", "+", "?")),
        regexPair(
          alias($._regex_count_open, "{"),
          joined("}"),
          $.regex_quant_range,
        ),
      ),
    regex_quant_range: ($) => {
      const space = optional(
        alias($._regex_count_space, $.regex_verbose_whitespace),
      );
      return seq(
        space,
        choice(
          seq(field("count", $.regex_decimal_digits), space),
          seq(
            field("minimum", $.regex_decimal_digits),
            space,
            joined(","),
            space,
            optional(seq(field("maximum", $.regex_decimal_digits), space)),
          ),
          seq(
            joined(","),
            space,
            field("maximum", $.regex_decimal_digits),
            space,
          ),
        ),
      );
    },
    regex_decimal_digits: () => joined(/[0-9]+/),
    _regex_atom: ($) =>
      choice(
        regexCharacter($, $.regex_literal_character),
        alias(joined("."), $.regex_wildcard),
        $._regex_escape,
        $.regex_character_class_escape,
        $._regex_property,
        $.regex_backreference,
        $.regex_subpattern_call,
        $.regex_character_class,
        $._regex_group,
        $.regex_conditional_group,
        $.regex_absent_function,
        $.regex_callout,
        alias($.regex_accept_directive, $.regex_backtracking_directive),
      ),
    regex_anchor: () => token.immediate(choice("^", "$", /\\[AbBGZzyY]/)),
    regex_match_reset: () => token.immediate("\\K"),
    _regex_escape: ($) =>
      choice(
        $.regex_literal_escape,
        $.regex_control_escape,
        $.regex_control_sequence,
        $.regex_octal_escape,
        $.regex_hex_escape,
        $.regex_unicode_escape,
        $.regex_named_unicode_escape,
      ),
    regex_literal_escape: ($) =>
      choice(
        token.immediate(/\\[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/),
        $._regex_escaped_space,
      ),
    regex_control_escape: () => token.immediate(/\\[aefnrt]/),
    regex_backspace_escape: () => token.immediate("\\b"),
    regex_character_class_escape: ($) =>
      choice(
        $._regex_byte_class,
        $._regex_non_newline,
        token.immediate(/\\[DHORSVWXdhsvw]/),
      ),
    regex_control_sequence: ($) =>
      seq(
        choice(
          token.immediate("\\c"),
          token.immediate("\\C-"),
          seq(
            token.immediate("\\M-"),
            optional(alias($._regex_meta_control, "\\C-")),
          ),
        ),
        $.regex_control_character,
      ),
    regex_control_character: ($) =>
      choice(
        token.immediate(/[\x20-\x2e\x30-\x5b\x5d-\x7e]/),
        $._regex_special_control,
      ),
    regex_octal_escape: ($) =>
      choice(
        alias($._regex_empty_octal, "\\0"),
        seq(
          alias($._regex_octal, "\\0"),
          regexDigits(/[0-7]{1,3}/, $.regex_octal_digits),
        ),
        seq(
          token.immediate("\\o"),
          regexBraces(field("digits", $.regex_octal_digits)),
        ),
      ),
    regex_octal_digits: () => joined(/[0-7]+/),
    regex_hex_escape: ($) =>
      choice(
        alias($._regex_bare_hex, "\\x"),
        seq(
          alias($._regex_short_hex, "\\x"),
          regexDigits(/[a-fA-F0-9]/, $.regex_hexadecimal_digits),
        ),
        seq(
          alias($._regex_byte_hex, "\\x"),
          regexDigits(/[a-fA-F0-9]{2}/, $.regex_hexadecimal_digits),
        ),
        seq(
          token.immediate("\\x"),
          regexBraces(field("digits", $.regex_hexadecimal_digits)),
        ),
      ),
    regex_unicode_escape: ($) => {
      const space = alias($._regex_escape_space, $.regex_verbose_whitespace);
      const scalar = field("digits", $.regex_hexadecimal_digits);
      return choice(
        seq(
          token.immediate("\\U"),
          regexDigits(/[a-fA-F0-9]{8}/, $.regex_hexadecimal_digits),
        ),
        seq(
          token.immediate("\\u"),
          choice(
            regexDigits(/[a-fA-F0-9]{4}/, $.regex_hexadecimal_digits),
            regexBraces(
              optional(space),
              separated(scalar, space),
              optional(space),
            ),
          ),
        ),
      );
    },
    regex_hexadecimal_digits: () => joined(/[a-fA-F0-9]+/),
    regex_named_unicode_escape: ($) =>
      seq(
        token.immediate("\\N"),
        regexBraces(
          optional(
            choice(
              seq(joined("U+"), field("digits", $.regex_hexadecimal_digits)),
              field("name", $.regex_unicode_character_name),
            ),
          ),
        ),
      ),
    regex_partial_character: ($) =>
      seq($._regex_partial_slash, token.immediate(/\//)),
    regex_quote_end: () => token.immediate("\\E"),
    regex_quoted_sequence: ($) => regexQuote($, false),
    regex_class_quote: ($) => regexQuote($, true),
    regex_comment_group: ($) =>
      regexPair(
        alias($._regex_comment_open, "("),
        joined(")"),
        joined("?"),
        joined("#"),
        optional(alias($._regex_paren_text, $.regex_comment_content)),
      ),
    regex_verbose_comment: ($) =>
      choice(
        alias($._regex_empty_line_marker, "#"),
        seq(
          alias($._regex_line_marker, "#"),
          alias($._regex_line_content, $.regex_comment_content),
        ),
      ),
    _regex_property: ($) =>
      choice($.regex_character_property, $.regex_posix_character_property),
    regex_character_property: ($) =>
      seq(
        choice(token.immediate("\\p"), token.immediate("\\P")),
        regexBraces($._regex_property_contents),
      ),
    regex_posix_character_property: ($) =>
      seq(
        choice(
          seq(field("opening", alias($._regex_posix_open, "[")), joined(":")),
          seq(
            field("opening", alias($._regex_negated_posix_open, "[")),
            joined(":"),
            joined("^"),
          ),
        ),
        $._regex_property_contents,
        joined(":"),
        field("closing", joined("]")),
      ),
    _regex_property_contents: ($) =>
      seq(
        field("name", alias($._regex_property_text, $.regex_property_name)),
        optional(
          seq(
            joined("="),
            field(
              "value",
              alias($._regex_property_text, $.regex_property_value),
            ),
          ),
        ),
      ),
    _regex_sign: () => choice(joined("+"), joined("-")),
    regex_recursion_level: ($) => seq($._regex_sign, $.regex_decimal_digits),
    _regex_number: ($) =>
      seq(optional($._regex_sign), field("group", $.regex_decimal_digits)),
    _regex_reference: ($) =>
      choice(field("name", $.regex_group_name), $._regex_number),
    regex_backreference: ($) =>
      choice(
        seq("\\k", regexBraces(field("name", $.regex_group_name))),
        seq("\\g", regexBraces($._regex_reference)),
        ...regexNameDelimiters((open, close) =>
          seq(
            "\\k",
            regexPair(
              joined(open),
              joined(close),
              $._regex_reference,
              optional(field("level", $.regex_recursion_level)),
            ),
          ),
        ),
        seq(
          choice("\\", seq("\\g", optional($._regex_sign))),
          field(
            "group",
            alias($._regex_reference_digits, $.regex_decimal_digits),
          ),
        ),
        regexGroup(
          $,
          alias($._regex_python_prefix, "?P"),
          joined("="),
          field("name", $.regex_group_name),
        ),
      ),
    regex_subpattern_call: ($) =>
      choice(
        ...regexNameDelimiters((open, close) =>
          seq(
            "\\g",
            regexPair(joined(open), joined(close), $._regex_reference),
          ),
        ),
        regexGroup(
          $,
          choice(
            seq(
              choice(
                seq("?", joined("&")),
                seq(alias($._regex_python_prefix, "?P"), joined(">")),
              ),
              field("name", $.regex_group_name),
            ),
            seq("?", joined("R")),
            seq("?", $._regex_number),
          ),
        ),
      ),
    _regex_group: ($) =>
      choice(
        $.regex_capturing_group,
        $.regex_non_capturing_group,
        $.regex_named_capturing_group,
        $.regex_balancing_group,
        $.regex_branch_reset_group,
        $.regex_atomic_group,
        $.regex_scoped_flags_group,
        $.regex_script_run_group,
        $.regex_atomic_script_run_group,
      ),
    _regex_assertion: ($) =>
      choice(
        $.regex_positive_lookahead_assertion,
        $.regex_negative_lookahead_assertion,
        $.regex_positive_lookbehind_assertion,
        $.regex_negative_lookbehind_assertion,
        $.regex_non_atomic_positive_lookahead_assertion,
        $.regex_non_atomic_positive_lookbehind_assertion,
      ),
    ...regexGroupRules(),
    regex_capturing_group: ($) => regexGroup($, optional($._regex_body)),
    regex_non_capturing_group: ($) =>
      choice(
        regexParentheses($, $._regex_implicit_open, optional($._regex_body)),
        regexGroup($, "?", joined(":"), optional($._regex_body)),
      ),
    regex_branch_reset_group: ($) =>
      regexGroup($, "?", joined("|"), optional($._regex_body)),
    regex_named_capturing_group: ($) => regexCapture($, false),
    regex_balancing_group: ($) => regexCapture($, true),
    regex_scoped_flags_group: ($) =>
      regexGroup(
        $,
        "?",
        $._regex_options,
        joined(":"),
        optional($._regex_body),
      ),
    regex_flag_setting: ($) =>
      regexPair(
        alias($._regex_option_open, "("),
        joined(")"),
        joined("?"),
        optional($._regex_options),
      ),
    _regex_options: ($) =>
      choice(
        seq(joined("^"), optional($._regex_enabled)),
        $._regex_enabled,
        seq(
          optional($._regex_enabled),
          joined("-"),
          optional(
            field(
              "disable",
              alias(joined(/[iJmnsUxwDPSW]+/), $.regex_flag_set),
            ),
          ),
        ),
      ),
    _regex_enabled: ($) =>
      repeat1(
        field("enable", choice($.regex_flag_set, $.regex_text_segment_option)),
      ),
    regex_text_segment_option: () =>
      seq(joined("y"), regexBraces(choice(joined("g"), joined("w")))),
    regex_character_class: ($) =>
      seq(
        choice(
          field("opening", "["),
          seq(field("opening", alias($._regex_negated_open, "[")), joined("^")),
        ),
        repeat($._regex_trivia),
        field("body", $._regex_set),
        repeat($._regex_trivia),
        field("closing", joined("]")),
      ),
    _regex_set: ($) =>
      choice(
        $._regex_class_operand,
        $.regex_class_intersection,
        $.regex_class_subtraction,
        $.regex_class_symmetric_difference,
      ),
    regex_class_intersection: ($) => regexBinaryClass($, "&&"),
    regex_class_subtraction: ($) => regexBinaryClass($, "--"),
    regex_class_symmetric_difference: ($) => regexBinaryClass($, "~~"),
    _regex_class_operand: ($) =>
      choice(
        $._regex_class_item,
        alias($.regex_leading_range, $.regex_class_range),
        $.regex_class_union,
      ),
    regex_class_union: ($) => {
      const dash = alias($._regex_range_dash, $.regex_class_character);
      const leading = alias($.regex_leading_range, $.regex_class_range);
      const afterRange = (range) => seq(range, repeat($._regex_trivia), dash);
      const member = choice(
        $._regex_class_item,
        afterRange($.regex_class_range),
      );
      return choice(
        afterRange(choice(leading, $.regex_class_range)),
        seq(
          choice(
            alias($._regex_member_dash, $.regex_class_character),
            leading,
            afterRange(leading),
            member,
          ),
          repeat1(seq(repeat($._regex_trivia), member)),
        ),
      );
    },
    _regex_class_item: ($) =>
      choice(
        $._regex_endpoint,
        $.regex_class_range,
        alias(
          token.immediate(/\\[DdHhSsVvWw]/),
          $.regex_character_class_escape,
        ),
        alias($.regex_class_quote, $.regex_quoted_sequence),
        $._regex_property,
        $.regex_character_class,
      ),
    _regex_endpoint: ($) =>
      choice(
        regexCharacter($, $.regex_class_character),
        $.regex_backspace_escape,
        $._regex_escape,
      ),
    regex_class_range: ($) => regexRange($, $._regex_endpoint),
    regex_leading_range: ($) =>
      regexRange($, alias($._regex_member_dash, $.regex_class_character)),
    regex_conditional_group: ($) => regexGroup($, "?", $._regex_conditional),
    _regex_conditional: ($) =>
      seq(
        field(
          "condition",
          choice(
            $.regex_reference_condition,
            $.regex_recursion_condition,
            $.regex_define_condition,
            $.regex_version_condition,
            $._regex_group,
            $._regex_assertion,
          ),
        ),
        regexBranches($, "yes_pattern", "no_pattern"),
      ),
    regex_reference_condition: ($) => {
      const level = optional(field("level", $.regex_recursion_level));
      return choice(
        regexCondition(
          $,
          choice(
            seq($._regex_number, level),
            ...regexNameDelimiters((open, close) =>
              seq(joined(open), $._regex_reference, joined(close)),
            ),
          ),
        ),
        regexParentheses(
          $,
          $._regex_named_condition_open,
          field("name", $.regex_group_name),
          level,
        ),
      );
    },
    regex_define_condition: ($) => regexCondition($, joined("DEFINE")),
    regex_recursion_condition: ($) =>
      regexCondition(
        $,
        alias($._regex_recursion, "R"),
        optional(
          choice(
            field("group", $.regex_decimal_digits),
            seq(joined("&"), field("name", $.regex_group_name)),
          ),
        ),
      ),
    regex_version_condition: ($) =>
      regexCondition(
        $,
        joined("VERSION"),
        field("operator", choice(joined("="), token.immediate(">="))),
        field("major", $.regex_decimal_digits),
        joined("."),
        field("minor", $.regex_decimal_digits),
      ),
    regex_absent_function: ($) =>
      regexGroup(
        $,
        "?",
        token.immediate("~"),
        optional(choice($._regex_body, $._regex_absent_branches)),
      ),
    _regex_absent_branches: ($) =>
      seq(
        alias($._regex_absent_separator, "|"),
        regexBranches($, "absent", "expression"),
      ),
    regex_backtracking_directive: ($) =>
      choice(
        regexGroup(
          $,
          "*",
          optional(field("name", alias($._regex_mark, $.regex_directive_name))),
          joined(":"),
          field("argument", $.regex_directive_argument),
        ),
        regexDirective($, $._regex_directive),
      ),
    regex_accept_directive: ($) => regexDirective($, $._regex_accept),
    regex_directive_argument: ($) => $._regex_paren_text,
    regex_global_option: ($) =>
      regexGroup(
        $,
        "*",
        choice(
          field("name", $.regex_option_name),
          seq(
            field("name", alias($._regex_limit_name, $.regex_option_name)),
            joined("="),
            field("value", $.regex_decimal_digits),
          ),
        ),
      ),
    regex_callout: ($) =>
      regexGroup(
        $,
        choice(
          seq(
            alias($._regex_callout_prefix, "?C"),
            optional(
              choice(
                field("number", $.regex_decimal_digits),
                $.regex_callout_string,
              ),
            ),
          ),
          seq(
            "*",
            field("name", $.regex_callout_name),
            optional($.regex_callout_tag),
            optional($.regex_callout_arguments),
          ),
          seq(
            "?",
            $.regex_callout_block,
            optional($.regex_callout_tag),
            optional(choice(joined("X"), joined("<"), joined(">"))),
          ),
        ),
      ),
    regex_callout_tag: ($) =>
      regexPair(
        joined("["),
        joined("]"),
        field("name", alias($.regex_group_name, $.regex_callout_tag_name)),
      ),
    regex_callout_arguments: ($) =>
      regexBraces(separated($.regex_callout_argument, joined(","))),
    regex_callout_block: ($) =>
      regexBraces(
        choice(
          $.regex_callout_block,
          alias($._regex_block_text, $.regex_callout_text),
        ),
      ),
    regex_callout_string: ($) =>
      choice(
        ...regexCalloutQuotes.map(([open, name]) =>
          regexPair(
            joined(open),
            joined(open === "{" ? "}" : open),
            alias($[`_regex_${name}_text`], $.regex_callout_text),
          ),
        ),
      ),

    _word: () =>
      new RegExp(`[${identifierHead}][${identifierCharacters}]*`, "u"),
    _unsafe_keyword: ($) =>
      choice(
        alias($._unsafe_prefix, "unsafe"),
        prec(1, alias($._ambiguous_unsafe, "unsafe")),
      ),
    _contextual_name: ($) =>
      alias(choice($._ambiguous_unsafe, ...contextualNames), $.identifier),
    _unowned_name: ($) => {
      const specifiers = ["weak", "unowned"];
      const contextual = contextualNames.filter(
        (word) => !specifiers.includes(word),
      );
      return names(
        $,
        $._word,
        alias(choice($._ambiguous_unsafe, "each", ...contextual), $.identifier),
      );
    },
    _associated_name: ($) => names($, reserved("associated", $._word)),
    _condition_name: ($) =>
      choice(
        names($, reserved("condition", $._word)),
        alias("each", $.identifier),
      ),
    raw_identifier: ($) =>
      seq(alias($._raw_identifier_open, "`"), $._quoted_name),
    raw_projection: ($) =>
      seq(alias($._raw_projection_open, "`"), $._quoted_name),
    _quoted_name: ($) =>
      seq(field("text", $.identifier_text), token.immediate("`")),
    identifier_text: () => token.immediate(/[^`]+/),
    _identifier: ($) => choice($._type_word, alias("each", $.identifier)),
    _referenced_name: ($) => choice($._identifier, $._projection),
    _self_name: ($) => alias(choice("self", "Self"), $.identifier),
    _projection: ($) =>
      choice(
        alias($.raw_projection, $.identifier),
        alias($.projected_name, $.identifier),
      ),
    _shorthand_argument: ($) => alias(/\$[0-9]+/, $.identifier),
    _directive_name: ($) =>
      choice($._condition_name, $._projection, $._shorthand_argument),
    projected_name: () =>
      new RegExp(
        `\\$[0-9]*[${identifierNonDigit}][${identifierCharacters}]*`,
        "u",
      ),
    integer_literal: ($) =>
      choice(
        $._decimal_integer,
        seq(alias($._binary_prefix, "0b"), digitRuns($, $.binary_digits)),
        seq(alias($._octal_prefix, "0o"), digitRuns($, $.octal_digits)),
        $._hex_integer,
      ),
    _decimal_integer: ($) =>
      digitRuns($, $.decimal_digits, {
        first: alias(/[0-9]+/, $.decimal_digits),
      }),
    _tuple_index: ($) => seq(alias(/[0-9]+/, $.decimal_digits), $._digits_end),
    _hex_integer: ($) =>
      seq(alias($._hex_prefix, "0x"), digitRuns($, $.hex_digits)),
    binary_digits: () => joined(/[01]+/),
    octal_digits: () => joined(/[0-7]+/),
    decimal_digits: () => joined(/[0-9]+/),
    floating_point_literal: ($) =>
      choice(
        seq(
          $._decimal_integer,
          choice(
            seq(
              alias($._decimal_point, "."),
              digitRuns($, $.decimal_digits, { end: $._fraction_end }),
              optional($.exponent_part),
            ),
            $.exponent_part,
          ),
        ),
        seq(
          $._hex_integer,
          optional(seq(alias($._hex_point, "."), digitRuns($, $.hex_digits))),
          alias($.hex_exponent_part, $.exponent_part),
        ),
      ),
    exponent_part: ($) =>
      exponent($, choice(alias($._lower_e, "e"), alias($._upper_e, "E"))),
    hex_exponent_part: ($) =>
      exponent($, choice(alias($._lower_p, "p"), alias($._upper_p, "P"))),
  },
});
