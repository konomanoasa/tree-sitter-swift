import { identifierExtras, identifierHeads } from "./unicode/characters.js";
import { characterRanges } from "./unicode/ranges.js";

function separated(item, separator) {
  return seq(item, repeat(seq(separator ?? ",", item)));
}

function commaList(item) {
  return seq(separated(item), optional(","));
}

function joined(text) {
  return "!()*+,.:<=>?[]{|}~".includes(text[0])
    ? text
    : token.immediate(prec(-1, text));
}

function oneOf(rules) {
  return rules.length === 1 ? rules[0] : choice(...rules);
}

function quotable($, ...words) {
  return choice(
    ...words,
    seq(alias($._quoted_keyword_open, "`"), oneOf(words), joined("`")),
  );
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
    optional($._declaration_prefix),
    keyword,
    field("name", $._identifier),
    optional(generics),
    optional(inheritance),
    optional($.generic_where_clause),
    field("body", body),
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

function member($, base, suffix) {
  return seq(field("base", base), alias($._member_dot, "."), suffix);
}

function memberName($) {
  return choice(
    field("member", $._named_member),
    seq($.module_selector, field("member", $._member_name)),
  );
}

function namedMember($) {
  return member($, choice($._postfix, $.super_expression), memberName($));
}

function namedCallee($) {
  return choice(
    $._identifier,
    $.module_qualified_name,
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

function typeSuffixRules(prefix, base) {
  return {
    [`${prefix}qualified_type`]: ($) =>
      prec.left(4, qualifiedName($, $[base], { member: $._member_type })),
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
    [`${prefix}implicitly_unwrapped_type`]: ($) =>
      prec.left(4, seq($[base], alias($._type_exclamation, "!"))),
  };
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

function keywordOperand($, keyword, operand) {
  return seq(keyword, $._after_keyword, field("operand", operand));
}

function tryOperand($, operand) {
  return keywordOperand($, choice("try", "try?", "try!"), operand);
}

function negativeNumber($, minus, number) {
  return seq(
    field("operator", alias(minus, $.prefix_operator)),
    field("operand", number),
  );
}

function resultBlock($) {
  return alias($.result_block, $.code_block);
}

function subscriptHead($) {
  return seq(
    optional($._declaration_prefix),
    "subscript",
    optional($.generic_parameter_clause),
    field("parameters", alias($.subscript_parameters, $.parameter_clause)),
    field("result", $.return_clause),
    optional($.generic_where_clause),
  );
}

function subscript($, body) {
  return seq(
    subscriptHead($),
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

function accessor($, kind, body) {
  const head = seq(optional($._accessor_prefix), kind);
  return body ? seq(head, field("body", body)) : head;
}

function coroutineAccessor($, kind) {
  return accessor($, kind, alias($.yield_code_block, $.code_block));
}

function namedAccessor($, kind) {
  return accessor(
    $,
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
    boundName($, $._operand_name),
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

function infixOperator($) {
  return field(
    "operator",
    choice($.infix_operator, alias("=", $.infix_operator)),
  );
}

function patternBody($, expression) {
  return choice($.type_casting_pattern, $._structured_pattern, expression);
}

function onlyPattern(rule) {
  return prec.dynamic(10000, rule);
}

function postfixOperator($) {
  return choice(
    $.postfix_operator,
    alias($._attached_question, $.postfix_operator),
  );
}

function optionalPattern($, operand) {
  return prec.left(5, seq(operand, alias($._attached_question, "?")));
}

function ifBranch($, branch, block, complete) {
  const alternative = seq("else", field("alternative", choice(branch, block)));
  return prec.right(
    seq(
      "if",
      $._conditions,
      field("consequence", block),
      complete(alternative),
    ),
  );
}

function conditionalCases($, cases = $.conditional_switch_cases) {
  return seq(cases, optional($._switch_diagnostics));
}

function caseBranches($, head) {
  const branch = optional($._branch_cases);
  return seq(
    head,
    branch,
    repeat(seq($._elseif, branch)),
    optional(seq($._else, branch)),
    $._endif,
  );
}

function caseList($, group, last) {
  const groups = choice(repeat1(group), seq(repeat(group), last));
  return choice(seq(repeat1(conditionalCases($)), optional(groups)), groups);
}

function switchRules(prefix, items, separatedItems) {
  const cases = `_${prefix}switch_cases`;
  const caseGroup = `_${prefix}case_group`;
  const defaultGroup = `_${prefix}default_group`;
  const clause = `${prefix}switch_case`;
  const fallback = `${prefix}default_case`;
  const separatedClause = `${prefix}separated_switch_case`;
  const separatedFallback = `${prefix}separated_default_case`;
  const group = ($, label, attached, separated) =>
    choice(
      seq(attached, repeat(conditionalCases($))),
      seq(rename($[separated], $.switch_case), optional($._following_cases)),
      seq(rename(label, $.switch_case), $._following_cases),
    );
  return {
    [prefix ? "switch_expression" : "switch_statement"]: ($) =>
      seq(
        $._switch_head,
        block($, seq(optional($._switch_diagnostics), optional($[cases]))),
      ),
    [cases]: ($) => caseList($, $[caseGroup], $[defaultGroup]),
    [caseGroup]: ($) =>
      group(
        $,
        $._case_label,
        prefix ? rename($[clause], $.switch_case) : $.switch_case,
        separatedClause,
      ),
    [defaultGroup]: ($) =>
      group(
        $,
        $._default_label,
        rename($[fallback], $.switch_case),
        separatedFallback,
      ),
    [clause]: ($) => seq($._case_label, $[items]),
    [separatedClause]: ($) => seq($._case_label, $[separatedItems]),
    [fallback]: ($) => seq($._default_label, $[items]),
    [separatedFallback]: ($) => seq($._default_label, $[separatedItems]),
  };
}

function memberWords($, ...excluded) {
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
          .filter((word) => !excluded.includes(word))
          .map((word) => keywords[word] ?? word),
      ),
      $.identifier,
    ),
  );
}

function keywordNameRules(name, words) {
  const quoted = `quoted${name}`;
  return {
    [name]: ($) =>
      choice(alias(oneOf(words), $.identifier), alias($[quoted], $.identifier)),
    [quoted]: ($) =>
      seq(
        alias($._quoted_keyword_open, "`"),
        field("text", alias(oneOf(words), $.identifier_text)),
        joined("`"),
      ),
  };
}

function conditionalDirective($, keyword, start = $._if_condition) {
  return seq(
    keyword,
    start,
    field("condition", $._directive_condition),
    $._condition_end,
    $._line_end,
  );
}

function directiveQueryRules(name, words) {
  return {
    ...keywordNameRules(name, words),
    [`selected${name}`]: ($) =>
      seq($._directive_selector, field("name", $[name])),
    [`negated${name}`]: ($) => seq($._negated_selector, field("name", $[name])),
  };
}

function directiveCalls($, ...functions) {
  const call = (query, args, ...before) =>
    seq(
      field("function", choice(...functions.map((name) => name(query)))),
      ...before,
      field("arguments", args),
    );
  return choice(
    call("_platform_query", alias($.platform_arguments, $.argument_clause)),
    call("_platform_query", $.argument_clause, $._before_unevaluated),
    call("_bit_width_query", alias($.bit_width_arguments, $.argument_clause)),
    call("_version_query", alias($.version_arguments, $.argument_clause)),
    call("_compiler_query", alias($.version_arguments, $.argument_clause)),
    call("_import_query", alias($.import_arguments, $.argument_clause)),
    call("_compiler_query", alias($.compiler_arguments, $.argument_clause)),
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

function attributeBranch($, start) {
  return seq(start, optional(choice($._branch_attributes, $.inactive_code)));
}

function argumentLabel($) {
  return optional(seq(field("label", $._argument_name), ":"));
}

function argument($, value) {
  return seq(argumentLabel($), field("value", value));
}

function typeAnnotation(type) {
  return seq(":", field("type", type));
}

function annotationField($, rule) {
  return field(
    "type_annotation",
    rule ? alias(rule, $.type_annotation) : $.type_annotation,
  );
}

function parameterHead($, labeled, subscript) {
  const local = field("local_name", $._label);
  return seq(
    optional($._attributes),
    field("name", labeled ? $._named_label : $._label),
    subscript ? local : optional(local),
  );
}

function parameterClause($, labeled, labeledVariadic) {
  const variadics = seq(
    alias($.variadic_parameter, $.parameter),
    repeat(seq(",", alias(labeledVariadic, $.parameter))),
  );
  const regular = choice(
    $.parameter,
    seq(variadics, ",", alias(labeled, $.parameter)),
  );
  return seq(
    "(",
    repeat(seq(regular, ",")),
    optional(choice(regular, seq(variadics, optional(",")))),
    ")",
  );
}

function regularParameter($, labeled, subscript) {
  return seq(
    parameterHead($, labeled, subscript),
    annotationField($, $.parameter_annotation),
    optional($._default_value),
  );
}

function variadicParameter($, labeled, subscript) {
  return seq(
    parameterHead($, labeled, subscript),
    choice(
      variadicAnnotation($, $.parameter_annotation, $.variadic_annotation),
      annotationField($, $.pack_annotation),
    ),
  );
}

function variadicAnnotation($, ...annotations) {
  return seq(
    choice(...annotations.map((rule) => annotationField($, rule))),
    "...",
  );
}

function functionTypeRules(parameters, result) {
  return {
    function_type: ($) => prec.right(1, seq($._function_head, result($))),
    _function_head: ($) =>
      seq(
        field("parameters", rename($[parameters], $.tuple_type)),
        optional(rename($.plain_effects, $.function_effects)),
        alias($._function_arrow, "->"),
      ),
  };
}

function functionParameterLabel($) {
  return seq("_", optional(choice("_", $._element_label)), ":");
}

function packExpansion(...types) {
  return prec.right(1, seq("repeat", choice(...types)));
}

function groupedType($, element) {
  return seq("(", rename(element, $.tuple_type_element), optional(","), ")");
}

function specifiedTypeRules(kind, run, ...outer) {
  const grouped = `grouped_${kind}`;
  const attributed = `attributed_${kind}`;
  const tail = `_${kind}_tail`;
  return {
    [`_${kind}_type`]: ($) =>
      choice(rename($[`${kind}_type`], $.attributed_type), $[tail]),
    [`${kind}_type`]: ($) =>
      prec.right(
        1,
        choice(
          seq($[run], choice($._unmodified_type, $._sending_tail, $[tail])),
          seq(choice(...outer.map((name) => $[name])), $[tail]),
        ),
      ),
    [tail]: ($) =>
      choice(
        rename($[grouped], $.tuple_type),
        rename($[attributed], $.attributed_type),
      ),
    [attributed]: ($) => prec.right(1, seq($._type_attribute, $[tail])),
    [grouped]: ($) => groupedType($, $[`${kind}_element`]),
    [`${kind}_element`]: ($) => field("type", $[`_${kind}_type`]),
  };
}

function bracketedSuffix(suffix, closures) {
  return prec.right(seq(suffix, optional(closures)));
}

function suffixRules(name, closures, suffixes) {
  const run = `_${name}_suffixes`;
  const open = `_open_${name}_suffixes`;
  const closed = `_closed_${name}_suffixes`;
  const suffix = `_${name}_suffix`;
  return {
    [run]: ($) => choice($[open], $[closed]),
    [open]: ($) => seq(optional($[run]), $[suffix]),
    [closed]: ($) => seq(optional($[open]), closures($)),
    [suffix]: ($) => choice(...suffixes($)),
  };
}

function headClosure($) {
  return prec.dynamic(30000, $._before_trailing_closure);
}

function trailingClosures($, callee, marker = optional(headClosure($))) {
  return seq(
    field("function", callee),
    marker,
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

function locationDirective($, boundary, item = (node) => node) {
  const bare = rename($.bare_location, $.source_location_directive);
  return choice(
    seq(item($.source_location_directive), optional(boundary)),
    seq(item(bare), boundary),
  );
}

function memberRules(scope, declarations) {
  const members = `_${scope}_members`;
  const item = `_${scope}_member_item`;
  return {
    [members]: ($) => {
      const directive = locationDirective($, $._after_member_location, (node) =>
        field("member", node),
      );
      return listItems(
        repeat1(separatedItem($, $[item], directive)),
        choice($[item], directive),
      );
    },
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

function regexBodyGroup($, open, ...kind) {
  return seq(field("opening", alias(open, "(")), ...kind, $._regex_group_end);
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
        return regexBodyGroup(
          $,
          $._regex_group_open,
          symbol
            ? choice(seq("?", field("operator", joined(symbol))), spelled)
            : spelled,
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

function regexDirectiveArgument($) {
  return field(
    "argument",
    alias($._regex_paren_text, $.regex_directive_argument),
  );
}

function regexDirective($, name) {
  return regexGroup(
    $,
    "*",
    field("name", alias(name, $.regex_directive_name)),
    optional(seq(joined(":"), regexDirectiveArgument($))),
  );
}

function regexCapture($, balancing) {
  const name = field("name", alias($._regex_capture_name, $.regex_group_name));
  const contents = balancing
    ? seq(optional(name), joined("-"), field("subtract", $.regex_group_name))
    : name;
  return regexBodyGroup(
    $,
    $._regex_group_open,
    choice(
      seq(
        choice("?", alias($._regex_python_prefix, "?P")),
        joined("<"),
        contents,
        joined(">"),
      ),
      seq("?", joined("'"), contents, joined("'")),
    ),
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
  const platform = choice(
    $.availability_argument,
    alias($.operator_platform, $.availability_argument),
  );
  return seq(
    repeat(seq(wildcard, ",")),
    platform,
    repeat(seq(",", choice(wildcard, platform))),
  );
}

function variable($, member) {
  const typed = rename($.typed_property, $.pattern_binding);
  const observers = field(
    "body",
    alias($.initialized_observers, $.accessor_block),
  );
  const initialized = (property, accessors) =>
    seq(
      rename(property, $.pattern_binding),
      member
        ? choice(observers, field("body", alias(accessors, $.accessor_block)))
        : observers,
    );
  const observed = (property) =>
    member
      ? []
      : [
          seq(
            rename(property, $.pattern_binding),
            field("body", alias($.observer_block, $.accessor_block)),
          ),
        ];
  const bindings = [
    separated($._binding_group),
    initialized($.initialized_property, $.initialized_accessors),
    initialized($.inferred_property, $.inferred_accessors),
    seq(
      typed,
      field("body", member ? $._member_property_body : $._property_body),
    ),
  ];
  return prec.right(
    choice(
      seq(
        optional($._modifiers_prefix),
        "var",
        choice(...bindings, ...observed($.observed_property)),
      ),
      seq(
        $._attributes_prefix,
        "var",
        choice(
          ...bindings,
          ...observed($.typed_property),
          seq(rename($.shared_binding, $.pattern_binding), optional(observers)),
        ),
      ),
    ),
  );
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
  if_statement: ($) =>
    ifBranch($, $.if_statement, $.code_block, (rule) => optional(rule)),
  guard_statement: ($) =>
    seq("guard", $._conditions, "else", field("body", $.code_block)),
  while_statement: ($) =>
    seq("while", $._conditions, field("body", $.code_block)),
  repeat_while_statement: ($) =>
    seq(
      "repeat",
      $._after_control_keyword,
      $._before_control_body,
      field("body", $.code_block),
      optional($._before_while),
      "while",
      $._after_keyword,
      field("condition", $._expression),
    ),
  for_statement: ($) => seq($._for_head, field("body", $.code_block)),
  ...switchRules("", "_items", "_leading_items"),
  _following_cases: ($) =>
    seq(
      conditionalCases(
        $,
        rename($.conditional_following_cases, $.conditional_switch_cases),
      ),
      repeat(conditionalCases($)),
    ),
  conditional_switch_cases: ($) => caseBranches($, $._if),
  conditional_following_cases: ($) => caseBranches($, $._case_if),
  _branch_cases: ($) => {
    const group = choice($._case_group, $._default_group);
    const cases = caseList($, group, $._bodiless_case);
    return choice(
      $.inactive_code,
      cases,
      seq($._switch_diagnostics, optional(cases)),
    );
  },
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
  return_statement: ($) =>
    controlTransfer($, "return", field("value", $._value)),
  break_statement: ($) => controlTransfer($, "break", jumpLabel($)),
  continue_statement: ($) => controlTransfer($, "continue", jumpLabel($)),
  do_statement: ($) =>
    prec.right(
      seq(
        "do",
        optional(alias($._plain_throws, $.throws_clause)),
        field("body", $.code_block),
        repeat($.catch_clause),
      ),
    ),
  catch_clause: ($) => seq($._catch_head, field("body", $.code_block)),
  ...compilationRules("", "_result_items"),
};

const valueRules = {
  _declaration: ($) =>
    choice($._shared_declaration, $.variable_declaration, $._local_macro),
  _shared_declaration: ($) =>
    choice(
      $.function_declaration,
      $.typealias_declaration,
      $.struct_declaration,
      $.class_declaration,
      $.actor_declaration,
      $.enum_declaration,
      $.protocol_declaration,
      $.macro_declaration,
      $.constant_declaration,
      $.import_declaration,
      $.extension_declaration,
      $.operator_declaration,
      $.precedencegroup_declaration,
      $.initializer_declaration,
      $.deinitializer_declaration,
      $.subscript_declaration,
    ),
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
  constant_declaration: ($) =>
    seq(
      optional($._declaration_prefix),
      optional(prec.dynamic(3, seq("async", optional($._before_declaration)))),
      "let",
      separated($._binding_group),
    ),
  variable_declaration: ($) => variable($, false),
  _initializer: ($) => seq("=", field("value", $._value)),
  pattern_binding: ($) =>
    seq(
      field("pattern", choice($.wildcard_pattern, $.tuple_pattern)),
      choice(
        annotationField($),
        $._variadic_annotation,
        seq(optional(annotationField($)), $._initializer),
      ),
    ),
  initialized_property: ($) =>
    seq(field("pattern", $._identifier), annotationField($), $._initializer),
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
        optional(annotationField($)),
        $._condition_initializer,
      ),
      seq(
        choice("let", "var"),
        field("pattern", conditionVariable($)),
        optional(annotationField($)),
      ),
    ),
  _condition_initializer: ($) =>
    seq("=", field("value", choice($._expression, $._conditional_value))),
  case_condition: ($) =>
    seq(
      "case",
      $._after_keyword,
      choice(
        seq(
          field("pattern", rename($.case_variable, $.value_binding_pattern)),
          optional(annotationField($)),
          optional($._condition_initializer),
        ),
        seq(
          field("pattern", choice($.value_binding_pattern, $._outer_pattern)),
          optional(annotationField($)),
          $._condition_initializer,
        ),
      ),
    ),
  if_expression: ($) =>
    ifBranch(
      $,
      $.if_expression,
      rename($.value_block, $.code_block),
      (rule) => rule,
    ),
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
    prec.dynamic(
      -1,
      seq(
        optional($._leading_items),
        $.conditional_compilation_block,
        repeat(seq($._line_break, $._line_directive)),
      ),
    ),
  ...switchRules(
    "value_",
    "_unseparated_branch_value",
    "_separated_branch_value",
  ),
  throw_statement: ($) =>
    seq("throw", $._after_keyword, field("value", $._value)),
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
  conditional_try: ($) => tryOperand($, $._conditional_operand),
  conditional_await: ($) => keywordOperand($, "await", $._conditional_operand),
  conditional_unsafe: ($) =>
    seq($._unsafe_keyword, field("operand", $._conditional_operand)),
  _value: ($) =>
    choice($._full_expression, $._unevaluated_branch, $._conditional_value),
  _full_expression: ($) =>
    choice(
      $._statement_expression,
      rename($.conditional_assignment, $.infix_expression),
    ),
  conditional_assignment: ($) =>
    seq(
      field(
        "operand",
        choice(
          $._base_expression,
          $.unsafe_expression,
          rename($.unsafe_address, $.unsafe_expression),
        ),
      ),
      field("operator", alias("=", $.infix_operator)),
      field("operand", $._conditional_operand),
      repeat(upcast($)),
    ),
};

const expressionRules = {
  _compound_expression: ($) =>
    choice(
      $._compound_operand,
      $.infix_expression,
      $.conditional_expression,
      $._marked_expansion,
    ),
  _statement_expression: ($) =>
    choice($._base_expression, $._compound_expression, $._bare_expansion),
  _single_expression: ($) =>
    choice($._base_expression, $._compound_expression, $._unevaluated_branch),
  _expression: ($) => choice($._single_expression, $._bare_expansion),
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
    seq(infixOperator($), field("operand", $._pack_expansion)),
  _infix_part: ($) =>
    choice(
      seq(infixOperator($), field("operand", $._operand)),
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
      2,
      seq(
        field("condition", $._expression),
        alias($._ternary_question, "?"),
        field("consequence", $._expression),
        ":",
        field("alternative", $._expression),
      ),
    ),
  _operand: ($) =>
    choice($._base_expression, $._compound_operand, $._unevaluated_branch),
  _compound_operand: ($) =>
    choice(
      $._type_operand,
      $.prefix_expression,
      $._bare_address,
      $.try_expression,
      $.await_expression,
      $.ownership_expression,
      $.unsafe_expression,
    ),
  _unevaluated_branch: ($) =>
    seq(
      $._before_unevaluated,
      choice(
        rename($.unevaluated_if, $.if_expression),
        rename($.switch_statement, $.switch_expression),
      ),
    ),
  unevaluated_if: ($) =>
    ifBranch(
      $,
      rename($.unevaluated_if, $.if_expression),
      $.code_block,
      (rule) => optional(seq($._before_else, rule)),
    ),
  prefix_expression: ($) =>
    prec.right(
      2,
      seq(
        field("operator", $.prefix_operator),
        field("operand", choice($._base_expression, $._unevaluated_branch)),
      ),
    ),
  address_expression: ($) =>
    prec.right(
      2,
      seq(
        field("operator", alias($._address_of, $.prefix_operator)),
        field("operand", choice($._base_expression, $._unevaluated_branch)),
      ),
    ),
  _bare_address: ($) =>
    choice(
      rename($.address_expression, $.prefix_expression),
      rename($.unsafe_address, $.unsafe_expression),
    ),
  unsafe_address: ($) =>
    prec(
      3,
      seq(
        $._unsafe_keyword,
        field("operand", rename($.address_expression, $.prefix_expression)),
      ),
    ),
  try_expression: ($) => prec.right(2, tryOperand($, $._operand)),
  await_expression: ($) =>
    prec.right(2, keywordOperand($, "await", $._operand)),
  unsafe_expression: ($) =>
    prec.right(2, seq($._unsafe_keyword, field("operand", $._operand))),
  ownership_expression: ($) =>
    prec.right(
      2,
      seq(
        choice("consume", "copy", "each"),
        $._ownership_operand,
        field("operand", $._operand),
      ),
    ),
  _pack_expansion: ($) => choice($._bare_expansion, $._marked_expansion),
  _bare_expansion: ($) => rename($.pack_ownership, $.ownership_expression),
  _marked_expansion: ($) =>
    choice(
      rename($.pack_try, $.try_expression),
      rename($.pack_await, $.await_expression),
      rename($.pack_unsafe, $.unsafe_expression),
    ),
  pack_ownership: ($) =>
    prec.right(2, keywordOperand($, "repeat", $._expression)),
  pack_try: ($) => tryOperand($, $._pack_expansion),
  pack_await: ($) => keywordOperand($, "await", $._pack_expansion),
  pack_unsafe: ($) =>
    seq($._unsafe_keyword, field("operand", $._pack_expansion)),
  _postfix_operation: ($) =>
    choice(
      $._callable_operation,
      $._application,
      rename($.application_closure_call, $.trailing_closure_call),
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
          choice($._callable_primary, $._literal_primary, $._postfix_operation),
        ),
        field("operator", postfixOperator($)),
      ),
    ),
  member_expression: ($) =>
    prec.left(
      5,
      choice(
        namedMember($),
        member(
          $,
          $._postfix,
          field("member", choice(alias("self", $.identifier), $._tuple_index)),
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
      trailingClosures(
        $,
        $._application,
        optional(prec.dynamic(30000, $._before_call_closure)),
      ),
      trailingClosures(
        $,
        rename($.bare_expansion, $.macro_expansion),
        $._before_macro_closure,
      ),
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
        optional($._arguments),
        "]",
      ),
    ),
  argument_clause: ($) => seq("(", optional($._call_arguments), ")"),
  _call_arguments: ($) => commaList(choice($.argument, $._version_argument)),
  _arguments: ($) => commaList($.argument),
  argument: ($) => argument($, choice($._expression, $._operator_reference)),
  _integer: ($) => seq($.integer_literal, $._digits_end),
  _literal_primary: ($) =>
    choice(
      $._number,
      $.string_literal,
      $.regex_literal,
      $.boolean_literal,
      $.nil_literal,
      $.tuple_expression,
      rename($.literal_expansion, $.macro_expansion),
    ),
  _unnamed_callable: ($) =>
    choice(
      $.module_qualified_name,
      $.wildcard_expression,
      $.self_expression,
      $._callable_value,
    ),
  _callable_primary: ($) => choice($._identifier, $._unnamed_callable),
  _unnamed_postfix: ($) =>
    choice($._unnamed_callable, $._literal_primary, $._postfix_operation),
  _postfix: ($) => choice($._identifier, $._unnamed_postfix),
  _base_expression: ($) => choice($._postfix, $.key_path_expression),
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
      choice($._single_expression, $._operator_reference),
      optional(","),
      ")",
    ),
  pack_argument: ($) => argument($, $._bare_expansion),
  tuple_expression: ($) => seq("(", optional($._tuple_elements), ")"),
  _tuple_elements: ($) =>
    choice(
      seq($.argument, ",", $._arguments),
      seq(rename($.pack_argument, $.argument), optional(",")),
    ),
  array_literal: ($) => seq("[", optional($._array_elements), "]"),
  _array_elements: ($) => commaList($._expression),
  dictionary_literal: ($) => seq("[", choice(":", $._dictionary_items), "]"),
  _dictionary_items: ($) => commaList($.dictionary_item),
  dictionary_item: ($) =>
    seq(field("key", $._expression), ":", field("value", $._expression)),
  builtin_expansion: ($) =>
    choice(
      seq(
        builtinHead($, $._builtin_pound),
        field("arguments", $.argument_clause),
      ),
      seq(
        builtinHead($, $._selector_pound),
        field("arguments", rename($.selector_arguments, $.argument_clause)),
      ),
      seq(
        builtinHead($, $._object_path_pound),
        field("arguments", rename($.object_path_arguments, $.argument_clause)),
      ),
    ),
  selector_arguments: ($) =>
    seq("(", rename($.selector_argument, $.argument), ")"),
  selector_argument: ($) => argument($, $._expression),
  object_path_arguments: ($) =>
    seq("(", rename($.object_path_argument, $.argument), ")"),
  object_path_argument: ($) => field("value", $._object_path),
  _object_path: ($) =>
    choice(
      $._object_reference,
      rename($.object_compound_name, $.compound_name_expression),
    ),
  _object_reference: ($) =>
    choice(
      $._identifier,
      $._projection,
      $.self_expression,
      rename($.object_member, $.member_expression),
    ),
  object_compound_name: ($) => compoundName($, $._object_reference),
  object_member: ($) =>
    seq(
      field("base", $._object_path),
      alias($._path_dot, "."),
      field("member", $._member_name),
    ),
  macro_expansion: ($) => $._macro_body,
  _macro_body: ($) =>
    prec.right(
      5,
      seq($._macro_head, optional(field("arguments", $.argument_clause))),
    ),
  key_path_expression: ($) => {
    const unnamed = rename($.unnamed_component, $.key_path_component);
    const element = rename($.element_component, $.key_path_component);
    return prec.right(
      seq(
        "\\",
        choice(
          seq($._key_path_base, $._before_unevaluated),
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
  qualified_type_name: ($) => qualifiedName($, typeName($)),
  _key_path_base: ($) =>
    choice(
      $._type_reference,
      $.inferred_type,
      rename($.self_type_identifier, $.type_identifier),
      rename($.operand_array_type, $.array_type),
      rename($.operand_inline_array_type, $.inline_array_type),
      rename($.operand_dictionary_type, $.dictionary_type),
      rename($.operand_tuple_type, $.tuple_type),
      rename($.root_optional_type, $.optional_type),
      rename($.root_unwrapped_type, $.implicitly_unwrapped_type),
    ),
  key_path_root: ($) => seq("\\", $._key_path_base),
  qualified_key_path_root: ($) =>
    qualifiedName($, keyPathRoot($), { dot: $._key_path_root_dot }),
  root_optional_type: ($) => seq(keyPathRoot($), alias($._type_question, "?")),
  root_unwrapped_type: ($) =>
    seq(keyPathRoot($), alias($._type_exclamation, "!")),
  key_path_component: ($) =>
    prec.right(
      seq(
        alias($._member_dot, "."),
        $._member_reference,
        optional($._key_path_suffixes),
      ),
    ),
  _member_reference: ($) =>
    choice(
      field("member", choice($._tuple_index, alias("self", $.identifier))),
      seq(
        memberName($),
        optional($.argument_names),
        optional($.generic_argument_clause),
      ),
    ),
  unnamed_component: ($) =>
    prec.right(
      seq(
        alias($._member_dot, "."),
        choice($._key_path_mark, $._key_path_element),
        optional($._key_path_suffixes),
      ),
    ),
  element_component: ($) =>
    prec.right(seq($._key_path_element, optional($._key_path_suffixes))),
  ...suffixRules(
    "key_path",
    ($) => $._key_path_closure,
    ($) => [
      $._key_path_mark,
      $._key_path_element,
      bracketedSuffix($.argument_clause, $._key_path_closure),
    ],
  ),
  _key_path_element: ($) =>
    bracketedSuffix($.key_path_subscript, $._key_path_closure),
  _key_path_closure: ($) =>
    seq(headClosure($), field("closure", $.closure_expression)),
  key_path_subscript: ($) => seq("[", optional($._arguments), "]"),
  postfix_compilation_expression: ($) =>
    seq(
      field(
        "base",
        choice(
          $._postfix,
          $.super_expression,
          $.key_path_expression,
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
  ...suffixRules(
    "postfix",
    ($) => $._trailing_closures,
    ($) => [
      postfixOperator($),
      bracketedSuffix(
        choice($.argument_clause, seq("[", optional($._arguments), "]")),
        $._trailing_closures,
      ),
    ],
  ),
  postfix_member_suffix: ($) =>
    prec.right(
      seq(
        alias($._member_dot, "."),
        $._member_reference,
        optional($._postfix_suffixes),
      ),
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
          argument($, choice($._expression, $._operator_reference)),
          optional(seq(",", optional($._arguments))),
        ),
      ),
      alias(")", $.interpolation_close),
      $._string_resume,
    ),
};

const patternRules = {
  _case_pattern: ($) =>
    choice(
      rename($.case_variable, $.value_binding_pattern),
      $.value_binding_pattern,
      $._pattern_body,
    ),
  _pattern_body: ($) => patternBody($, $._expression_pattern),
  _expression_pattern: ($) => $._expression,
  _outer_pattern: ($) => prec(2, patternBody($, $._expression)),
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
      argumentLabel($),
      field("pattern", choice($._case_pattern, $._operator_reference)),
    ),
  optional_pattern: ($) =>
    onlyPattern(
      optionalPattern(
        $,
        choice($._identifier, $._self_pattern, $._definite_pattern),
      ),
    ),
  _self_pattern: ($) => alias($.instance_self, $.self_expression),
  optional_case_pattern: ($) =>
    optionalPattern(
      $,
      choice(
        rename($.unqualified_case_pattern, $.enum_case_pattern),
        rename($.optional_case_pattern, $.optional_pattern),
      ),
    ),
  type_casting_pattern: ($) =>
    prec(
      1,
      seq(
        choice("is", seq(choice($._structured_pattern, $._bare_address), "as")),
        $._type,
      ),
    ),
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
  _expression_pattern: ($) =>
    choice(
      $._unnamed_postfix,
      $.key_path_expression,
      $._compound_expression,
      $._unevaluated_branch,
      $._bare_expansion,
    ),
  _case_pattern: ($) =>
    choice(
      rename($.borrowed_variable, $.value_binding_pattern),
      $._pattern_body,
    ),
  _structured_pattern: ($) =>
    choice(
      onlyPattern($._identifier),
      $._self_pattern,
      patternRules._structured_pattern($),
    ),
  _self_pattern: ($) => onlyPattern(alias("self", $.identifier)),
};

const bodyRules = {
  ...statementRules,
  ...valueRules,
  ...expressionRules,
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
      choice(
        seq("case", $._after_keyword, field("pattern", $._case_pattern)),
        field("pattern", $._loop_pattern),
      ),
      optional(annotationField($)),
      $._for_sequence,
    ),
  _for_sequence: ($) =>
    seq(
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
      $._after_control_keyword,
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
      field("closure", $.closure_expression),
    ),
  closure_expression: ($) =>
    block($, optional($._result_items), choice("{", $._signature_open)),
  _signature_open: ($) => seq($._before_signature, "{", $.closure_signature),
  closure_signature: ($) =>
    seq(
      repeat($._declaration_attribute),
      optional($.capture_list),
      $._signature_end,
    ),
  _signature_end: ($) =>
    seq(
      optional(
        seq(
          choice(
            field("parameters", $.closure_parameter_clause),
            separated(choice($._identifier, $._projection, "_")),
          ),
          optional(alias($.plain_effects, $.function_effects)),
          optional(field("result", $.return_clause)),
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
        optional(seq(optional($._attached), "(", $._reference_safety, ")")),
      ),
    );
    return choice(
      seq(
        choice(
          seq(specifier, field("name", choice($._identifier, "self"))),
          field("name", choice($._unowned_name, "self")),
        ),
        optional($._initializer),
      ),
      seq(optional(specifier), field("name", $._projection)),
    );
  },
  value_binding_pattern: ($) =>
    prec(
      2,
      seq(choice("let", "var"), $._after_keyword, $._bound_outer_pattern),
    ),
  ...variants("bound", boundRules),
};

const yieldRules = {
  ...statementRules,
  ...valueRules,
  _plain_statement: ($) =>
    choice($.yield_statement, statementRules._plain_statement($)),
  return_statement: ($) =>
    controlTransfer(
      $,
      "return",
      choice($._before_yield, field("value", $._value)),
    ),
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

function baseTypeRules(element) {
  return {
    _constraint_type: ($) => choice(element($), $.composition_type),
    _simple_type: ($) => choice($._postfix_type, $.suppressed_type),
    _postfix_type: ($) =>
      choice($._nonoptional_type, $.optional_type, $.implicitly_unwrapped_type),
    _nonoptional_type: ($) =>
      choice(
        $._type_reference,
        $.array_type,
        $.inline_array_type,
        $.inferred_type,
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
        seq($._constraint_type, alias($._type_ampersand, "&"), element($)),
      ),
    suppressed_type: ($) => seq("~", $._postfix_type),
    pack_type: ($) => seq("each", $._simple_type),
    _expandable_type: ($) =>
      choice($._type, rename($.pack_expansion_type, $.pack_type)),
    pack_expansion_type: ($) => packExpansion($._type),
  };
}

const parameterSpecifiers = [
  "sending",
  "isolated",
  "inout",
  "borrowing",
  "consuming",
  "__owned",
  "__shared",
];

const typeRules = {
  _type: ($) => choice($._plain_type, $.attributed_type),
  _unmodified_type: ($) =>
    choice($._plain_type, rename($._type_with_attributes, $.attributed_type)),
  _result_type: ($) => choice($._type, $._sending_type),
  ...specifiedTypeRules("sending", "_sending_specifiers", "_type_specifiers"),
  ...specifiedTypeRules(
    "modified",
    "_modified_specifiers",
    "_sending_specifiers",
    "_type_specifiers",
  ),
  parameter_pack: ($) => packExpansion($._sending_type, $._modified_type),
  _plain_type: ($) =>
    choice($._constraint_type, $.function_type, $._boxed_type, $.pack_type),
  ...baseTypeRules(($) => $._simple_type),
  inline_array_type: ($) => seq($._inline_array_head, "]"),
  _inline_array_head: ($) =>
    seq(
      "[",
      choice(
        seq(field("count", $._type), "of"),
        seq(field("count", $._integer_count), alias($._integer_of, "of")),
      ),
      $._inline_element,
    ),
  generic_argument_clause: ($) => seq($._generic_argument_head, ">"),
  _generic_argument_head: ($) =>
    seq(alias($._specialize, "<"), optional($._generic_arguments)),
  _generic_arguments: ($) => commaList($._generic_argument),
  _generic_argument: ($) => choice($._expandable_type, $._integer_argument),
  _type_argument: ($) => choice($._type, $._integer_argument),
  _inline_element: ($) => field("element", $._type_argument),
  function_parameters: ($) => {
    const parameter = choice(
      rename($.function_type_parameter, $.tuple_type_element),
      rename($.sending_element, $.tuple_type_element),
      rename($.modified_element, $.tuple_type_element),
    );
    const variadic = rename($.variadic_type_parameter, $.tuple_type_element);
    return seq(
      choice(
        $._tuple_open,
        seq(
          "(",
          choice(
            commaList(parameter),
            seq(
              optional(seq(separated(parameter, ","), ",")),
              variadic,
              repeat(seq(",", parameter)),
              optional(","),
            ),
          ),
        ),
      ),
      ")",
    );
  },
  function_type_parameter: ($) => {
    const type = choice(
      $._expandable_type,
      rename($.parameter_pack, $.pack_type),
    );
    return choice(
      field("type", type),
      seq(
        functionParameterLabel($),
        field("type", choice(type, $._sending_type, $._modified_type)),
      ),
    );
  },
  variadic_type_parameter: ($) =>
    seq(
      optional(functionParameterLabel($)),
      choice(
        $._variadic_element,
        seq(field("type", choice($._sending_type, $._modified_type)), "..."),
      ),
    ),
  _grouped_variadic: ($) => rename($.grouped_variadic, $.tuple_type),
  grouped_variadic: ($) => groupedType($, $.variadic_element),
  variadic_element: ($) => $._variadic_element,
  _variadic_element: ($) =>
    choice(
      field("type", $._grouped_variadic),
      seq(field("type", choice($._type, $._grouped_variadic)), "..."),
    ),
  ...functionTypeRules("function_parameters", ($) =>
    field("result", $._result_type),
  ),
  _boxed_type: ($) =>
    choice(
      $.opaque_type,
      $.existential_type,
      rename($.optional_box, $.optional_type),
      rename($.unwrapped_box, $.implicitly_unwrapped_type),
    ),
  _single_box: ($) =>
    choice(
      rename($.single_opaque, $.opaque_type),
      rename($.single_existential, $.existential_type),
      rename($.optional_box, $.optional_type),
      rename($.unwrapped_box, $.implicitly_unwrapped_type),
    ),
  optional_box: ($) =>
    prec.dynamic(-1, seq($._single_box, alias($._type_question, "?"))),
  unwrapped_box: ($) =>
    prec.dynamic(-1, seq($._single_box, alias($._type_exclamation, "!"))),
  opaque_type: ($) => seq("some", $._box_operand),
  single_opaque: ($) => seq("some", $._box_constraint),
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
      prec.right(1, seq($._type_specifiers, $._unmodified_type)),
      $._type_with_attributes,
    ),
  _type_with_attributes: ($) =>
    prec.right(1, seq($._type_attribute, $._unmodified_type)),
  plain_effects: ($) => effects(alias($._plain_throws, $.throws_clause)),
  _plain_throws: ($) =>
    seq("throws", optional(seq(alias($._throws_open, "("), $._type, ")"))),
};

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

function digitRuns($, run, first = run) {
  return seq(first, repeat(seq(alias($._digit_separator, "_"), optional(run))));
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
    $._statement_expression,
    $._expression,
    $._single_expression,
    $._compound_expression,
    $._operand,
    $._compound_operand,
    $._postfix,
    $._unnamed_postfix,
    $._postfix_operation,
    $._callable_operation,
    $._application,
    $._callable_primary,
    $._unnamed_callable,
    $._literal_primary,
    $._bare_address,
    ...bodyContexts($).flatMap(($) => [
      $._item,
      $._value,
      $._full_expression,
      $._final_value,
      $._branch_value,
    ]),
    $._trailing_directives,
    $._declaration,
    $._shared_declaration,
    $._member,
    $._declaration_prefix,
    $._plain_type,
    $._constraint_type,
    $._simple_type,
    $._nonoptional_type,
    $._member_type,
    $._type_word,
    $._contextual_name,
    $._named_member,
    $._declaration_attribute,
    $._type_attribute,
    $._quoted_name,
    $._label,
    $._decimal_integer,
    $._separator,
  ],
  reserved: {
    global: () => reservedWords,
    label: () => ["inout", "_"],
    operand: () => [...reservedWords, "await"],
    getter: () => ["borrow", "mutate"],
  },
  extras: ($) => [
    /[ \t\v\f\u00a0]/,
    String.fromCharCode(0),
    $.line_comment,
    $.block_comment,
    $._continuation,
  ],
  conflicts: ($) => [
    [$.parenthesized_expression, $._argument_name],
    [$.parenthesized_expression, $.argument],
    [$._type_name, $._callable_value],
    [$._type_reference, $._callable_value],
    [$._type_name, $.specialized_expression],
    [$.argument, $.pack_argument],
    ...patternContexts($).flatMap(($) => [
      [$.argument, $._expression_pattern],
      [$.argument, $.parenthesized_expression, $._expression_pattern],
      [$.argument, $.pack_argument, $._expression_pattern],
      [$.parenthesized_expression, $._expression_pattern],
      [$.pack_argument, $._expression_pattern],
      [$.argument, $.case_pattern_element],
      [$.argument, $.parenthesized_expression, $.case_pattern_element],
      [$.parenthesized_expression, $.case_pattern_element],
      [$.tuple_expression, $.case_tuple],
      [$.implicit_member_expression, $.enum_case_pattern],
      [$.postfix_expression, $.optional_pattern],
    ]),
    [$._base_expression, $._bound_structured_pattern],
    [$._base_expression, $._bound_expression_pattern],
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
      [$._directive, $._final_directives],
      [$._final_directives],
      [$.switch_statement, $.switch_expression],
      [$._switch_cases, $._value_switch_cases],
      [$._case_group, $._value_case_group],
      [$._default_group, $._value_default_group],
    ]),
    [$._items, $._result_items],
    [$.function_type_parameter, $.tuple_type_element],
    [$.variadic_type_parameter, $.variadic_element],
    [$._postfix_type, $._box_constraint],
    [$._postfix_type, $.box_suppression],
    [$._type_name, $._identifier],
    [$.type_module_selector, $._identifier],
    [$._modifiers_prefix],
    [$._modified_specifiers],
    [$.self_expression, $.instance_self],
    [$.self_expression, $._bound_self_pattern],
    [$.wildcard_expression, $.wildcard_pattern],
    [$.tuple_pattern, $.empty_tuple],
    [$._type_name, $.self_expression],
    [$.regex_quantifier],
    [$.regex_concatenation, $._regex_terms],
    [$.regex_alternation],
    [$.regex_class_union],
    [$.regex_class_union, $._regex_class_item],
    [$._regex_class_item, $.regex_class_range],
    [$._regex_class_operand, $.regex_class_union],
    [$._regex_terms, $.regex_repetition],
  ],
  externals: ($) => [
    $._unexpected,
    $._source_start,
    $._shebang_start,
    $._endif_end,
    $._binary_prefix,
    $._octal_prefix,
    $._hex_prefix,
    $._digit_separator,
    $._digits_end,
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
    $._integer_of,
    $._before_if,
    $._before_while,
    $._before_modifiers,
    $._before_declaration,
    $._before_name,
    $._before_body,
    $._before_effects,
    $._same_line,
    $._if_condition,
    $._elseif_condition,
    $._condition_end,
    $._else_end,
    $.inactive_code,
    $._directive_end,
    $._case_if_keyword,
    $._attribute_if_keyword,
    $._static_string_open,
    $._after_keyword,
    $._after_control_keyword,
    $._after_transfer,
    $._after_binding_comma,
    $._condition_prefix,
    $._condition_infix,
    $._before_unevaluated,
    $._before_version,
    $._before_version_label,
    $._before_platforms,
    $._platform_operator,
    $._before_bit_width,
    $._before_compiler_build,
    $.operator_reference,
    $.operator_name,
    $._prefix_name,
    $._postfix_name,
    $.prefix_operator,
    $._arrow,
    $._function_arrow,
    $._member_dot,
    $._key_path_dot,
    $._key_path_root_dot,
    $._before_subscript,
    $._path_dot,
    $._module_separator,
    $._pound,
    $._macro_pound,
    $._literal_pound,
    $._builtin_pound,
    $._selector_pound,
    $._object_path_pound,
    $._symbol_pound,
    $._diagnostic_pound,
    $._after_location,
    $._after_member_location,
    $._attribute_at,
    $._obsolete_at,
    $._prefixed_type_at,
    $._before_type_modifier,
    $._parameter_specifiers,
    $._result_specifiers,
    $._inheritance_specifiers,
    $._before_isolation,
    $._before_const_type,
    $._declaration_at,
    $._bare_attribute_at,
    $._objc_at,
    $._export_at,
    $._tokens_at,
    $._inline_at,
    $._attached_at,
    $._freestanding_at,
    $._available_at,
    $._back_deployed_at,
    $._abi_at,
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
    $._before_variadic,
    $._accessor_open,
    $._getter_open,
    $._before_initialized,
    $._before_control_body,
    $._before_trailing_closure,
    $._before_call_closure,
    $._before_else,
    $._before_macro_closure,
    $._before_yield,
    $._yield_value_start,
    $._address_of,
    $._before_type_operand,
    $._unsafe_prefix,
    $._ambiguous_unsafe,
    $._ownership_operand,
    $.infix_operator,
    $.postfix_operator,
  ],
  rules: {
    source_file: ($) =>
      seq(choice($._source_start, $.shebang), optional($._items)),
    _func_head: ($) =>
      seq(
        optional($._declaration_prefix),
        "func",
        field("name", choice($._identifier, $.operator_name)),
        optional($.generic_parameter_clause),
        field("parameters", $.parameter_clause),
      ),
    function_declaration: ($) =>
      prec.right(
        seq(
          $._func_head,
          declarationEffects($),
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
        optional($._declaration_prefix),
        "typealias",
        field("name", $._identifier),
        optional($.generic_parameter_clause),
        "=",
        field("type", $._type),
        optional($.generic_where_clause),
      ),
    struct_declaration: ($) => nominal($, "struct", $.member_block),
    class_declaration: ($) => nominal($, "class", $.member_block),
    actor_declaration: ($) =>
      nominal($, seq("actor", optional($._before_name)), $.member_block),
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
        optional($._declaration_prefix),
        "macro",
        optional($._before_name),
        field("name", $._identifier),
        optional($.generic_parameter_clause),
        $._macro_signature,
        optional($.generic_where_clause),
      ),
    _macro_signature: ($) =>
      seq(
        field("parameters", rename($.macro_parameters, $.parameter_clause)),
        optional(field("result", $.return_clause)),
        optional(seq("=", field("definition", $._expression))),
      ),
    member_variable: ($) => variable($, true),
    ...macroRules("local", ($) => $._declaration_prefix),
    ...macroRules("member", ($) => optional($._declaration_prefix)),
    _declaration_prefix: ($) =>
      choice($._modifiers_prefix, $._attributes_prefix),
    _modifiers_prefix: ($) => seq($._before_modifiers, $._modifier_list),
    _attributes_prefix: ($) =>
      seq($._attributes, optional($._modifiers_prefix)),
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
        "_const",
        "async",
        "static",
        "class",
        seq(
          "unowned",
          optional(seq($._attached, "(", $._reference_safety, ")")),
        ),
        seq(
          "nonisolated",
          optional(seq($._attached, "(", $._isolation_detail, ")")),
        ),
      ),
    _reference_safety: ($) => quotable($, "safe", "unsafe"),
    _isolation_detail: ($) => quotable($, "unsafe", "nonsending"),
    protocol_variable: ($) =>
      seq(
        optional($._declaration_prefix),
        "var",
        alias($.typed_property, $.pattern_binding),
        optional($._before_body),
        field("body", alias($.requirement_block, $.accessor_block)),
      ),
    import_declaration: ($) =>
      seq(
        optional($._declaration_prefix),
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
    import_path: ($) => seq($._import_name, optional($._import_members)),
    member_import_path: ($) =>
      choice(
        seq($._import_name, $._import_members),
        seq($.module_selector, choice($._identifier, $.operator_name)),
      ),
    _import_members: ($) =>
      repeat1(seq(alias($._path_dot, "."), $._import_name)),
    _import_name: ($) => choice($._referenced_name, $.operator_name),
    extension_declaration: ($) =>
      seq(
        optional($._declaration_prefix),
        "extension",
        field("type", $._type),
        optional($.inheritance_clause),
        optional($.generic_where_clause),
        field("body", $.member_block),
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
        alias($.qualified_inheritance, $.attributed_type),
      ),
    qualified_inheritance: ($) =>
      prec.right(
        1,
        seq(
          choice(
            $._type_specifiers,
            seq(
              $._inheritance_specifiers,
              repeat1(choice("isolated", $._type_specifier)),
            ),
          ),
          $._inheritance_target,
        ),
      ),
    _inheritance_target: ($) =>
      choice($._plain_type, alias($.inherited_modifier, $.attributed_type)),
    inherited_modifier: ($) =>
      prec.right(
        1,
        choice(
          seq($._before_isolation, "nonisolated", $._plain_type),
          seq($._type_attribute, $._inheritance_target),
        ),
      ),
    _member: ($) =>
      choice(
        $._shared_declaration,
        alias($.member_variable, $.variable_declaration),
        $._member_macro,
        $._diagnostic,
      ),
    member_block: ($) => block($, optional($._type_members)),
    ...memberRules("type", ($) => [$._member]),
    subscript_declaration: ($) => subscript($),
    protocol_block: ($) => block($, optional($._protocol_members)),
    ...memberRules("protocol", ($) => [
      $.typealias_declaration,
      alias($.function_requirement, $.function_declaration),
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
      seq(optional($._declaration_prefix), "case", separated($.enum_case)),
    enum_case: ($) =>
      seq(
        field("name", $._identifier),
        optional(
          choice(
            alias($.associated_values, $.tuple_type),
            seq("=", $._raw_value),
          ),
        ),
      ),
    associated_values: ($) =>
      seq("(", commaList(alias($.associated_value, $.tuple_type_element)), ")"),
    associated_value: ($) =>
      seq(
        optional(seq(optional("_"), choice("_", $._element_label), ":")),
        field("type", $._type),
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
    negative_number: ($) => negativeNumber($, $._attached_minus, $._number),
    associatedtype_declaration: ($) =>
      seq(
        optional($._declaration_prefix),
        "associatedtype",
        field("name", $._identifier),
        optional($.inheritance_clause),
        optional(seq("=", $._type)),
        optional($.generic_where_clause),
      ),
    _init_head: ($) =>
      seq(
        optional($._declaration_prefix),
        "init",
        optional(choice("!", "?")),
        optional($.generic_parameter_clause),
        field("parameters", $.parameter_clause),
      ),
    initializer_declaration: ($) =>
      prec.right(
        seq(
          $._init_head,
          declarationEffects($),
          optional($.generic_where_clause),
          optionalBody($),
        ),
      ),
    deinitializer_declaration: ($) =>
      seq(
        optional($._declaration_prefix),
        "deinit",
        field("body", $.code_block),
      ),
    getter_block: ($) =>
      block($, optional($._result_items), alias($._getter_open, "{")),
    protocol_initializer: ($) =>
      seq(
        $._init_head,
        declarationEffects($),
        optional($.generic_where_clause),
      ),
    protocol_subscript: ($) =>
      subscript($, alias($.requirement_block, $.accessor_block)),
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
      choice(
        $._attributes,
        seq(
          optional($._attributes),
          choice(
            "mutating",
            "nonmutating",
            "borrowing",
            "consuming",
            "__consuming",
          ),
        ),
      ),
    _getter: ($) =>
      choice(
        "get",
        seq(
          "yielding",
          choice(
            "get",
            names($, reserved("getter", $._word)),
            $._projection,
            $._unnamed_token,
            choice("(", ")", "[", "]", ":", "::"),
          ),
        ),
      ),
    coroutine_accessor: ($) => coroutineAccessor($, "_read"),
    read_accessor: ($) =>
      choice(
        coroutineAccessor($, "_read"),
        accessor($, choice($._getter, "unsafeAddress"), resultBlock($)),
      ),
    set_accessor: ($) => namedAccessor($, "set"),
    init_accessor: ($) => namedAccessor($, "init"),
    will_accessor: ($) => namedAccessor($, "willSet"),
    did_accessor: ($) => namedAccessor($, "didSet"),
    modify_accessor: ($) => coroutineAccessor($, "_modify"),
    address_accessor: ($) =>
      accessor($, "unsafeMutableAddress", resultBlock($)),
    borrow_accessor: ($) => accessor($, "borrow", resultBlock($)),
    mutate_accessor: ($) => accessor($, "mutate", $.code_block),
    effectful_accessor: ($) =>
      seq($._effectful_getter, field("body", resultBlock($))),
    _effectful_getter: ($) =>
      accessor($, seq($._getter, alias($.plain_effects, $.function_effects))),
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
    get_requirement: ($) => accessor($, $._getter),
    set_requirement: ($) => accessor($, "set"),
    borrow_requirement: ($) => accessor($, "borrow"),
    mutate_requirement: ($) => accessor($, "mutate"),
    operator_declaration: ($) => {
      const declaration = (fixity, name) =>
        seq(
          optional($._operator_attributes),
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
        optional($._declaration_prefix),
        "precedencegroup",
        field("name", choice($._identifier, $._self_name)),
        "{",
        optional($._precedencegroup_attributes),
        "}",
      ),
    _precedencegroup_attributes: ($) =>
      repeat1(
        choice(
          alias($.higher_than, $.precedencegroup_attribute),
          alias($.lower_than, $.precedencegroup_attribute),
          alias($.assignment_flag, $.precedencegroup_attribute),
          alias($.associativity, $.precedencegroup_attribute),
        ),
      ),
    higher_than: ($) =>
      seq(quotable($, "higherThan"), ":", separated($._referenced_name)),
    lower_than: ($) =>
      seq(quotable($, "lowerThan"), ":", separated($._referenced_name)),
    assignment_flag: ($) =>
      seq(quotable($, "assignment"), ":", $.boolean_literal),
    associativity: ($) =>
      seq(
        quotable($, "associativity"),
        ":",
        quotable($, "left", "right", "none"),
      ),

    ...bodyRules,
    ...variants("yield", yieldRules),
    observed_property: ($) =>
      seq(
        field("pattern", $._identifier),
        choice(
          annotationField($, $.observed_annotation),
          $._variadic_annotation,
        ),
      ),
    observed_annotation: ($) =>
      typeAnnotation(
        choice(
          $.optional_type,
          alias($.optional_box, $.optional_type),
          $.implicitly_unwrapped_type,
          alias($.unwrapped_box, $.implicitly_unwrapped_type),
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
          $.existential_type,
          alias($.optional_existential, $.optional_type),
          alias($.unwrapped_existential, $.implicitly_unwrapped_type),
        ),
      ),
    _existential_box: ($) =>
      choice(
        alias($.single_existential, $.existential_type),
        alias($.optional_existential, $.optional_type),
        alias($.unwrapped_existential, $.implicitly_unwrapped_type),
      ),
    optional_existential: ($) =>
      prec.dynamic(-1, seq($._existential_box, alias($._type_question, "?"))),
    unwrapped_existential: ($) =>
      prec.dynamic(
        -1,
        seq($._existential_box, alias($._type_exclamation, "!")),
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
      const argument = alias($._platform, $.availability_argument);
      const clause = (keyword, args) =>
        seq(keyword, $._same_line, $._before_platforms, "(", args, ")");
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
        field("arguments", alias($.symbol_arguments, $.argument_clause)),
      ),
    symbol_arguments: ($) =>
      seq("(", alias($.symbol_argument, $.argument), ")"),
    symbol_argument: ($) => field("value", $._expression),
    _platform: ($) =>
      seq(
        choice($._identifier, $._projection, $._self_name),
        optional($._availability_version),
      ),
    availability_argument: ($) =>
      seq(choice($._identifier, $._projection), $._availability_version),
    operator_platform: ($) =>
      seq(
        alias($._platform_operator, $.operator_name),
        $._availability_version,
      ),
    _availability_version: ($) => alias($._platform_version, $.version),
    _platform_version: ($) => {
      const digits = alias(/[0-9]+/, $.decimal_digits);
      const patch = seq(alias($._path_dot, "."), digits);
      return seq(digits, optional(seq($._version_part, optional(patch))));
    },
    _if: ($) => conditionalDirective($, "#if"),
    _case_if: ($) => conditionalDirective($, alias($._case_if_keyword, "#if")),
    _attribute_if: ($) =>
      conditionalDirective($, alias($._attribute_if_keyword, "#if")),
    _elseif: ($) => conditionalDirective($, "#elseif", $._elseif_condition),
    _else: ($) => seq("#else", $._else_end, $._line_end),
    _endif: ($) => seq("#endif", optional($._endif_end)),
    _directive_condition: ($) =>
      choice(
        $._directive_term,
        alias($.directive_sequence, $.infix_expression),
      ),
    _directive_term: ($) =>
      choice(
        $._directive_operand,
        alias($.directive_negation, $.prefix_expression),
        seq($._before_unevaluated, $._expression, $._before_control_body),
      ),
    _directive_operand: ($) =>
      choice(
        $.boolean_literal,
        $._directive_reference,
        alias($.directive_group, $.parenthesized_expression),
        alias($.directive_call, $.call_expression),
      ),
    directive_sequence: ($) =>
      seq(
        field("operand", $._directive_term),
        repeat1(
          seq(
            field("operator", alias($._condition_infix, $.infix_operator)),
            field("operand", $._directive_term),
          ),
        ),
      ),
    directive_negation: ($) =>
      seq(
        field("operator", alias($._condition_prefix, $.prefix_operator)),
        field(
          "operand",
          choice(
            $._directive_operand,
            alias("await", $.identifier),
            alias($.negated_directive_name, $.module_qualified_name),
            alias($.negated_directive_call, $.call_expression),
          ),
        ),
      ),
    directive_group: ($) =>
      seq("(", $._directive_condition, optional(","), ")"),
    ...directiveQueryRules("_platform_query", [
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
    ...directiveQueryRules("_bit_width_query", [
      "_pointerBitWidth",
      "_hasAtomicBitWidth",
    ]),
    ...directiveQueryRules("_version_query", ["swift", "compiler"]),
    ...directiveQueryRules("_import_query", ["canImport"]),
    ...directiveQueryRules("_compiler_query", ["_compiler_version"]),
    _directive_query: ($) =>
      choice(
        $._platform_query,
        $._bit_width_query,
        $._version_query,
        $._import_query,
        $._compiler_query,
      ),
    _directive_reference: ($) =>
      choice(
        $._directive_name,
        alias($.selected_directive_name, $.module_qualified_name),
      ),
    selected_directive_name: ($) =>
      seq($._directive_selector, field("name", $._selected_name)),
    _directive_selector: ($) =>
      alias($.directive_module_selector, $.module_selector),
    directive_module_selector: ($) =>
      seq(
        field("name", choice($._module_name, $._directive_query)),
        alias($._module_separator, "::"),
      ),
    negated_directive_name: ($) =>
      seq($._negated_selector, field("name", $._selected_name)),
    _negated_selector: ($) =>
      alias($.negated_module_selector, $.module_selector),
    negated_module_selector: ($) =>
      seq(
        field("name", alias(choice("await", "unsafe"), $.identifier)),
        alias($._module_separator, "::"),
      ),
    _selected_name: ($) => choice(memberWords($, "init"), $._directive_query),
    directive_call: ($) =>
      directiveCalls(
        $,
        (query) => $[query],
        (query) => alias($[`selected${query}`], $.module_qualified_name),
      ),
    negated_directive_call: ($) =>
      directiveCalls($, (query) =>
        alias($[`negated${query}`], $.module_qualified_name),
      ),
    platform_arguments: ($) => predicateArguments($, $.platform_argument),
    platform_argument: ($) => field("value", $._directive_reference),
    bit_width_arguments: ($) => predicateArguments($, $.bit_width_argument),
    bit_width_argument: ($) =>
      choice(
        seq($._before_bit_width, field("value", $._directive_name)),
        field("value", alias($.selected_bit_width, $.module_qualified_name)),
      ),
    selected_bit_width: ($) =>
      seq(
        $._directive_selector,
        $._before_bit_width,
        field("name", $._directive_name),
      ),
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
    _version_argument: ($) =>
      choice(
        seq($._before_version_label, alias($.import_version, $.argument)),
        alias($.unevaluated_version, $.argument),
      ),
    unevaluated_version: ($) =>
      seq(
        argumentLabel($),
        choice(
          seq($._before_version, field("value", $.version)),
          field("value", alias($.version_comparison, $.prefix_expression)),
        ),
      ),
    import_argument: ($) => field("value", $._module_path),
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
    _module_path: ($) =>
      choice(
        $._directive_reference,
        alias($.module_path_member, $.member_expression),
      ),
    module_path_member: ($) =>
      member(
        $,
        $._module_path,
        choice(
          field("member", memberWords($, "self", "Self", "init")),
          seq($.module_selector, field("member", $._selected_name)),
        ),
      ),
    version_comparison: ($) =>
      seq(
        field("operator", alias($._condition_prefix, $.prefix_operator)),
        field("operand", $.version),
      ),
    version: ($) =>
      seq(alias(/[0-9]+/, $.decimal_digits), repeat($._version_part)),
    _version_part: ($) => seq(alias($._decimal_point, "."), $.decimal_digits),
    yield_statement: ($) =>
      seq(
        $._before_yield,
        "yield",
        choice(
          seq(
            "(",
            field("value", choice($._expression, $._operator_reference)),
            optional(","),
            ")",
          ),
          seq($._yield_value_start, field("value", $._expression)),
        ),
      ),
    fallthrough_statement: () => "fallthrough",
    defer_statement: ($) => seq("defer", field("body", $.code_block)),
    _switch_diagnostics: ($) => repeat1($._diagnostic),
    _line_directive: ($) =>
      choice(locationDirective($, $._after_location), $._diagnostic),
    _diagnostic: ($) => alias($.diagnostic_expansion, $.macro_expansion),
    diagnostic_expansion: ($) =>
      seq(
        alias($._diagnostic_pound, "#"),
        field("name", $._identifier),
        $._same_line,
        field("arguments", alias($.diagnostic_arguments, $.argument_clause)),
        $._directive_end,
        $._line_end,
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
    bare_location: () => "#sourceLocation",
    source_location_directive: ($) =>
      seq(
        "#sourceLocation",
        $._same_line,
        "(",
        optional($._location_settings),
        ")",
      ),
    _location_settings: ($) =>
      seq(
        quotable($, "file"),
        ":",
        alias($.uninterpolated_string, $.string_literal),
        ",",
        quotable($, "line"),
        ":",
        $._integer,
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
      choice(
        $._identifier,
        seq(
          optional($._before_unevaluated),
          alias($._keyword_label, $.identifier),
        ),
      ),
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
      seq(
        choice(
          $.module_selector,
          alias($.await_module_selector, $.module_selector),
        ),
        field("name", $.operator_reference),
      ),
    await_module_selector: ($) =>
      seq(
        field("name", alias("await", $.identifier)),
        $._after_keyword,
        alias($._module_separator, "::"),
      ),
    selected_operator_name: ($) =>
      seq($.module_selector, field("name", $.operator_name)),
    _member_name: ($) => choice($._named_member, alias("self", $.identifier)),
    _named_member: ($) => memberWords($, "self"),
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
        builtinAttribute($, "attached"),
        builtinAttribute($, "freestanding"),
        builtinAttribute($, "available"),
        builtinAttribute($, "back_deployed"),
        builtinAttribute($, "abi"),
        builtinAttribute($, "documentation"),
        builtinAttribute($, "originally_defined_in"),
        builtinAttribute($, "specialized"),
        builtinAttribute($, "differentiable", true),
      ),
    _attribute: ($) =>
      choice(
        $._declaration_attribute,
        $._obsolete_attribute,
        $._attribute_block,
      ),
    _attributes: ($) =>
      choice(
        $._operator_attributes,
        seq(
          optional($._operator_attributes),
          $._declaration_attribute,
          repeat($._attribute),
        ),
      ),
    _attribute_block: ($) =>
      alias($.conditional_attributes, $.conditional_compilation_block),
    _obsolete_attribute: ($) =>
      seq(alias($.obsolete_attribute, $.attribute), $._attribute_end),
    obsolete_attribute: ($) =>
      attribute($, $._obsolete_at, optional($.attribute_arguments)),
    _operator_attributes: ($) =>
      repeat1(choice($._attribute_block, $._obsolete_attribute)),
    _branch_attributes: ($) => {
      const last = choice(
        $.attribute,
        alias($.obsolete_attribute, $.attribute),
      );
      return choice(last, seq(repeat1($._attribute), optional(last)));
    },
    conditional_attributes: ($) =>
      conditionalBlock($, (name) => alias($[`attribute_${name}`], $[name])),
    attribute_if_directive: ($) => attributeBranch($, $._attribute_if),
    attribute_elseif_directive: ($) => attributeBranch($, $._elseif),
    attribute_else_directive: ($) => attributeBranch($, $._else),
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
        custom($._prefixed_type_at, choice($.pack_type, $._boxed_type)),
        attribute($, $._bare_attribute_at),
        builtinAttribute($, "tokens"),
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
    attribute_composition: ($) =>
      prec.left(
        2,
        seq($._attribute_name, alias($._type_ampersand, "&"), $._simple_type),
      ),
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
    ...keywordNameRules("_availability_status", [
      "unavailable",
      "deprecated",
      "noasync",
    ]),
    ...keywordNameRules("_availability_version_label", [
      "introduced",
      "deprecated",
      "obsoleted",
    ]),
    ...keywordNameRules("_availability_string_label", ["message", "renamed"]),
    inline_arguments: ($) => attributeArguments($, $._inline_kind),
    export_arguments: ($) => attributeArguments($, $._export_kind),
    tokens_arguments: ($) =>
      attributeArguments(
        $,
        choice(
          repeat1($._attribute_token),
          seq(
            repeat($._attribute_token),
            alias($.layout_where_clause, $.generic_where_clause),
          ),
        ),
      ),
    layout_where_clause: ($) =>
      prec(
        1,
        seq(
          "where",
          separated(
            choice(
              $.generic_requirement,
              alias($.layout_requirement, $.generic_requirement),
            ),
          ),
        ),
      ),
    layout_requirement: ($) =>
      seq(
        field("left", $._expandable_type),
        ":",
        field("right", alias($.layout_name, $.type_identifier)),
        $.attribute_group,
      ),
    layout_name: ($) => field("name", alias($._word, $.identifier)),
    attached_arguments: ($) => attributeArguments($, $._attached_macro),
    _attached_macro: ($) => macroRole($, $._attached_role),
    freestanding_arguments: ($) => attributeArguments($, $._freestanding_macro),
    _freestanding_macro: ($) => macroRole($, $._freestanding_role),
    available_arguments: ($) =>
      choice(
        attributeArguments($, $._availability),
        attributeArguments($, $._platform_versions, $._before_platforms),
      ),
    _platform_versions: ($) =>
      seq(
        choice($._identifier, $._projection),
        $._availability_version,
        repeat(seq(",", choice($._platform, alias("*", $.operator_name)))),
      ),
    _availability: ($) =>
      seq(
        choice($._identifier, $._projection, alias("*", $.operator_name)),
        ",",
        repeat(seq($._availability_option, ",")),
        choice(
          $._availability_option,
          seq($._availability_status, repeat(seq(",", $._availability_option))),
        ),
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
    abi_arguments: ($) =>
      attributeArguments(
        $,
        choice(
          alias($.function_requirement, $.function_declaration),
          alias($.abi_constant, $.constant_declaration),
          alias($.abi_variable, $.variable_declaration),
          alias($.abi_subscript, $.subscript_declaration),
          alias($.protocol_initializer, $.initializer_declaration),
        ),
      ),
    function_requirement: ($) =>
      seq(
        $._func_head,
        declarationEffects($),
        optional(field("result", alias($.function_result, $.return_clause))),
        optional($.generic_where_clause),
      ),
    abi_constant: ($) =>
      seq(
        optional($._declaration_prefix),
        "let",
        alias($.typed_property, $.pattern_binding),
      ),
    abi_variable: ($) =>
      seq(
        optional($._declaration_prefix),
        "var",
        alias($.typed_property, $.pattern_binding),
      ),
    abi_subscript: ($) => subscriptHead($),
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
    specialized_arguments: ($) => attributeArguments($, $.generic_where_clause),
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
        alias($.selected_operator_name, $.module_qualified_name),
        $._unnamed_token,
        $.regex_literal,
        prec.right(seq(":", optional(alias("where", $.identifier)))),
        $.attribute_group,
      ),
    _unnamed_token: ($) =>
      choice(
        $._number,
        $.string_literal,
        $.operator_name,
        $._shorthand_argument,
        alias($._arrow, "->"),
        "\\",
        ".",
        ",",
        "@",
        alias($._pound, "#"),
        ";",
      ),
    attribute_group: ($) =>
      choice(
        seq("(", repeat($._attribute_token), ")"),
        seq("[", repeat($._attribute_token), "]"),
        seq("{", repeat($._attribute_token), "}"),
      ),
    _default_value: ($) => seq("=", field("default_value", $._expression)),
    parameter_clause: ($) =>
      parameterClause($, $.labeled_parameter, $.labeled_variadic),
    subscript_parameters: ($) =>
      parameterClause(
        $,
        $.labeled_subscript_parameter,
        $.labeled_subscript_variadic,
      ),
    parameter: ($) => regularParameter($),
    labeled_parameter: ($) => regularParameter($, true),
    labeled_subscript_parameter: ($) => regularParameter($, true, true),
    variadic_parameter: ($) => variadicParameter($),
    labeled_variadic: ($) => variadicParameter($, true),
    labeled_subscript_variadic: ($) => variadicParameter($, true, true),
    macro_parameters: ($) =>
      seq(
        "(",
        optional(
          commaList(
            choice(
              $.parameter,
              alias($.variadic_parameter, $.parameter),
              alias($.defaulted_variadic, $.parameter),
            ),
          ),
        ),
        ")",
      ),
    defaulted_variadic: ($) =>
      seq(
        parameterHead($),
        variadicAnnotation($, $.parameter_annotation, $.variadic_annotation),
        $._default_value,
      ),
    closure_parameter_clause: ($) =>
      seq("(", optional(commaList($.closure_parameter)), ")"),
    closure_parameter: ($) =>
      seq(
        optional($._attributes),
        choice(
          field("name", choice($._label, $._projection)),
          seq(field("name", "_"), field("local_name", $._label)),
        ),
        optional(
          choice(
            annotationField($, $.parameter_annotation),
            variadicAnnotation(
              $,
              $.parameter_annotation,
              $.variadic_annotation,
            ),
            annotationField($, $.pack_annotation),
          ),
        ),
      ),
    return_clause: ($) =>
      seq(alias($._arrow, "->"), field("type", $._result_type)),
    function_result: ($) =>
      seq(alias($._function_arrow, "->"), field("type", $._result_type)),
    _type_specifier: ($) =>
      choice(
        seq($._before_const_type, "_const"),
        seq($._before_type_modifier, "nonisolated", "(", "nonsending", ")"),
        seq($._before_unevaluated, choice(...parameterSpecifiers)),
      ),
    _type_specifiers: ($) => prec.right(repeat1($._type_specifier)),
    _sending_specifiers: ($) =>
      prec.right(
        seq(
          $._result_specifiers,
          repeat($._type_specifier),
          "sending",
          repeat($._type_specifier),
        ),
      ),
    _modified_specifiers: ($) =>
      seq(
        $._parameter_specifiers,
        repeat1(choice($._type_specifier, ...parameterSpecifiers)),
      ),
    type_annotation: ($) => typeAnnotation($._type),
    parameter_annotation: ($) =>
      typeAnnotation(choice($._result_type, $._modified_type)),
    variadic_annotation: ($) => typeAnnotation($._grouped_variadic),
    pack_annotation: ($) =>
      typeAnnotation(
        choice(
          rename($.pack_expansion_type, $.pack_type),
          rename($.parameter_pack, $.pack_type),
        ),
      ),
    _variadic_annotation: ($) =>
      seq(
        $._before_variadic,
        annotationField($, $.parameter_annotation),
        "...",
      ),
    typed_property: ($) =>
      seq(
        field("pattern", $._identifier),
        choice(annotationField($), $._variadic_annotation),
      ),
    ...typeRules,
    _type_name: ($) => choice($._type_word, $._projection, "Self"),
    _type_word: ($) => names($, $._word),
    type_module_selector: ($) =>
      seq(field("name", $._type_word), alias($._module_separator, "::")),
    any_type: () => field("name", "Any"),
    _member_type: ($) =>
      choice(
        $.type_identifier,
        rename($.self_type_identifier, $.type_identifier),
      ),
    self_type_identifier: ($) =>
      prec.right(
        3,
        seq(
          field("name", alias("self", $.identifier)),
          optional($.generic_argument_clause),
        ),
      ),
    _key_path_mark: ($) =>
      choice(
        alias($._attached_question, "?"),
        alias($._attached_exclamation, "!"),
      ),
    inferred_type: () => "_",
    inline_array_expression: ($) => $._operand_inline_array,
    _operand_inline_array: ($) =>
      seq($._before_inline_array, $._inline_array_head, "]"),
    ...variants("operand", {
      ...baseTypeRules(($) => choice($._simple_type, $.pack_type)),
      _type_name: ($) =>
        choice(
          $._operand_name,
          $._projection,
          "Self",
          alias("self", $.identifier),
        ),
      inline_array_type: ($) => $._operand_inline_array,
      array_type: ($) => seq($._array_head, optional(","), "]"),
      dictionary_type: ($) => seq($._dictionary_head, optional(","), "]"),
      labeled_type_element: ($) =>
        seq($._named_argument, ":", field("type", $._type)),
      _type: ($) => choice($._constraint_type, $._type_operand),
      ...functionTypeRules("operand_parameters", ($) =>
        choice(
          field("result", $._type),
          seq($._before_type_operand, field("result", $._sending_type)),
        ),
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
        field(
          "type",
          choice(
            $._operand_expandable_type,
            $._modified_operand,
            rename($.operand_pack, $.pack_type),
          ),
        ),
      ),
    _modified_operand: ($) =>
      choice(
        seq($._before_type_operand, choice($._sending_type, $._modified_type)),
        rename($.grouped_operand, $.tuple_type),
      ),
    grouped_operand: ($) => groupedType($, $.operand_element),
    operand_element: ($) => field("type", $._modified_operand),
    operand_pack: ($) => packExpansion($._modified_operand),
    function_effects: ($) => effects($.throws_clause),
    throws_clause: ($) => choice("rethrows", $._plain_throws),
    _integer_argument: ($) =>
      choice(
        $._integer,
        alias($.negative_integer_argument, $.prefix_expression),
      ),
    // Keep the sign alias separate from "-" in regex and exponent queries.
    negative_integer_argument: ($) => negativeNumber($, /-/, $._integer),
    _integer_count: ($) =>
      choice($._integer, alias($.negative_integer_count, $.prefix_expression)),
    negative_integer_count: ($) =>
      negativeNumber($, $._attached_minus, $._integer),
    generic_parameter_clause: ($) =>
      seq("<", commaList($.generic_parameter), ">"),
    generic_parameter: ($) =>
      seq(
        optional($._attributes),
        optional(choice("each", "let")),
        field("name", choice($._type_word, $._self_name)),
        optional(annotationField($, $.generic_constraint)),
      ),
    generic_constraint: ($) =>
      seq(":", $._before_constraint, field("type", $._type)),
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

    _number: ($) =>
      seq(choice($.integer_literal, $.floating_point_literal), $._digits_end),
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
          seq(field("count", $._regex_decimal_digits), space),
          seq(
            field("minimum", $._regex_decimal_digits),
            space,
            joined(","),
            space,
            optional(seq(field("maximum", $._regex_decimal_digits), space)),
          ),
          seq(
            joined(","),
            space,
            field("maximum", $._regex_decimal_digits),
            space,
          ),
        ),
      );
    },
    _regex_decimal_digits: ($) =>
      alias($.decimal_digits, $.regex_decimal_digits),
    _regex_atom: ($) =>
      choice(
        regexCharacter($, $.regex_literal_character),
        alias(joined("."), $.regex_wildcard),
        $._regex_escape,
        $.regex_character_class_escape,
        alias($._regex_byte_class, $.regex_character_class_escape),
        alias($._regex_non_newline, $.regex_character_class_escape),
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
        alias($._regex_escaped_space, $.regex_literal_escape),
        $.regex_control_escape,
        $.regex_control_sequence,
        $.regex_octal_escape,
        $.regex_hex_escape,
        $.regex_unicode_escape,
        $.regex_named_unicode_escape,
      ),
    regex_literal_escape: () =>
      token.immediate(/\\[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/),
    regex_control_escape: () => token.immediate(/\\[aefnrt]/),
    regex_backspace_escape: () => token.immediate("\\b"),
    regex_character_class_escape: () => token.immediate(/\\[DHORSVWXdhsvw]/),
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
        choice(
          $.regex_control_character,
          alias($._regex_special_control, $.regex_control_character),
        ),
      ),
    regex_control_character: () =>
      token.immediate(/[\x20-\x2e\x30-\x5b\x5d-\x7e]/),
    regex_octal_escape: ($) =>
      choice(
        alias($._regex_empty_octal, "\\0"),
        seq(
          alias($._regex_octal, "\\0"),
          regexDigits(/[0-7]{1,3}/, $.regex_octal_digits),
        ),
        seq(
          token.immediate("\\o"),
          regexBraces(
            field("digits", alias($.octal_digits, $.regex_octal_digits)),
          ),
        ),
      ),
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
        alias($._pound, "#"),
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
    regex_recursion_level: ($) => seq($._regex_sign, $._regex_decimal_digits),
    _regex_number: ($) =>
      seq(optional($._regex_sign), field("group", $._regex_decimal_digits)),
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
    _regex_group_end: ($) =>
      seq(
        optional($._regex_body),
        field("closing", alias($._regex_group_close, ")")),
      ),
    regex_capturing_group: ($) => regexBodyGroup($, $._regex_group_open),
    regex_non_capturing_group: ($) =>
      choice(
        regexBodyGroup($, $._regex_implicit_open),
        regexBodyGroup($, $._regex_group_open, "?", joined(":")),
      ),
    regex_branch_reset_group: ($) =>
      regexBodyGroup($, $._regex_group_open, "?", joined("|")),
    regex_named_capturing_group: ($) => regexCapture($, false),
    regex_balancing_group: ($) => regexCapture($, true),
    regex_scoped_flags_group: ($) =>
      regexBodyGroup(
        $,
        $._regex_group_open,
        "?",
        $._regex_options,
        joined(":"),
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
            field("group", $._regex_decimal_digits),
            seq(joined("&"), field("name", $.regex_group_name)),
          ),
        ),
      ),
    regex_version_condition: ($) =>
      regexCondition(
        $,
        joined("VERSION"),
        field("operator", choice(joined("="), token.immediate(">="))),
        field("major", $._regex_decimal_digits),
        joined("."),
        field("minor", $._regex_decimal_digits),
      ),
    regex_absent_function: ($) =>
      regexGroup(
        $,
        "?",
        joined("~"),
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
          regexDirectiveArgument($),
        ),
        regexDirective($, $._regex_directive),
      ),
    regex_accept_directive: ($) => regexDirective($, $._regex_accept),
    regex_global_option: ($) =>
      regexGroup(
        $,
        "*",
        choice(
          field("name", $.regex_option_name),
          seq(
            field("name", alias($._regex_limit_name, $.regex_option_name)),
            joined("="),
            field("value", $._regex_decimal_digits),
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
                field("number", $._regex_decimal_digits),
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
        ...regexCalloutQuotes.map(([open, name]) => {
          const mark = (text) =>
            text === "#" ? alias($._pound, text) : joined(text);
          return regexPair(
            mark(open),
            mark(open === "{" ? "}" : open),
            alias($[`_regex_${name}_text`], $.regex_callout_text),
          );
        }),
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
    _operand_name: ($) =>
      choice(
        names($, reserved("operand", $._word)),
        alias("each", $.identifier),
      ),
    _module_name: ($) => {
      const contextual = contextualNames.filter((word) => word !== "unsafe");
      return names(
        $,
        reserved("operand", $._word),
        alias(choice($._ambiguous_unsafe, "each", ...contextual), $.identifier),
      );
    },
    raw_identifier: ($) =>
      seq(alias($._raw_identifier_open, "`"), $._quoted_name),
    raw_projection: ($) =>
      seq(alias($._raw_projection_open, "`"), $._quoted_name),
    _quoted_name: ($) => seq(field("text", $.identifier_text), joined("`")),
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
      choice(
        $._operand_name,
        $._projection,
        $._shorthand_argument,
        $._directive_query,
      ),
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
      digitRuns($, $.decimal_digits, alias(/[0-9]+/, $.decimal_digits)),
    _tuple_index: ($) =>
      seq(alias($._index_digits, $.integer_literal), $._digits_end),
    _index_digits: ($) => alias(/[0-9]+/, $.decimal_digits),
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
              digitRuns($, $.decimal_digits),
              optional($.exponent_part),
            ),
            $.exponent_part,
          ),
        ),
        seq(
          $._hex_integer,
          optional(seq($._hex_point, joined("."), digitRuns($, $.hex_digits))),
          alias($.hex_exponent_part, $.exponent_part),
        ),
      ),
    exponent_part: ($) =>
      exponent($, choice(alias($._lower_e, "e"), alias($._upper_e, "E"))),
    hex_exponent_part: ($) =>
      exponent($, choice(alias($._lower_p, "p"), alias($._upper_p, "P"))),
  },
});
