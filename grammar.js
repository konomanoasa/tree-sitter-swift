import { identifierExtras, identifierHeads } from "./unicode/characters.js";
import { characterRanges } from "./unicode/ranges.js";

function separated(item, separator) {
  return seq(item, repeat(seq(separator ?? ",", item)));
}

function commaList(item) {
  return seq(separated(item), optional(","));
}

function rename(rule, node) {
  return alias(rule.content ?? rule, node.content ? sym(node.value) : node);
}

function declarationHead($, head) {
  return choice(
    head,
    prec.dynamic(2, seq(head, choice($._before_declaration, $._line_break))),
  );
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
    optional(field("result", $.return_clause)),
    optional($.generic_where_clause),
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

function itemList($, item) {
  return seq(item, repeat(seq($._separator, item)), optional($._separator));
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
    member($, $._non_numeric_postfix, name),
  );
}

function memberReference($, name) {
  return seq(
    optional($.module_selector),
    name,
    optional(
      choice(
        $.generic_argument_clause,
        rename($.argument_names, $.argument_clause),
      ),
    ),
  );
}

function typeName($) {
  return choice(
    $._type_reference,
    rename($.qualified_type_name, $.qualified_type),
  );
}

function qualifiedName($, base, dot = $._member_dot) {
  return seq(
    field("base", base),
    alias(dot, "."),
    field("member", $.type_identifier),
  );
}

function keyPathRoot($) {
  return choice(
    $._key_path_base,
    rename($.qualified_key_path_root, $.qualified_type),
  );
}

function inlineArray($, count) {
  return seq(
    $._array_type_open,
    choice(
      seq(field("count", count), alias($._inline_of, "of")),
      seq(field("count", $._integer_argument), alias($._integer_of, "of")),
    ),
    field("element", $._generic_argument),
    "]",
  );
}

function typeSuffixRules(prefix, base) {
  return {
    [`${prefix}qualified_type`]: ($) => prec.left(4, qualifiedName($, $[base])),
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

function optionalBody($) {
  return optional(seq(optional($._before_body), field("body", $.code_block)));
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
          alias($.subscript_getter, $.code_block),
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

function namedAccessor($, kind, first = false) {
  return seq(
    optional(first ? $._attributes : $._accessor_prefix),
    seq(kind, optional(seq("(", $._identifier, ")"))),
    $.code_block,
  );
}

function coroutineAccessor($) {
  return accessor($, "_read", alias($.yield_code_block, $.code_block));
}

function nonmemberOpen($) {
  return alias($._nonmember_open, "{");
}

function initializedOpen($) {
  return alias($._initialized_open, "{");
}

function subscriptOpen($) {
  return alias($._subscript_open, "{");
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
  function block(sets, open) {
    const names = sets.map(list);
    return ($) =>
      seq(open?.($) ?? "{", choice(...names.map((name) => $[name])), "}");
  }
  const observers = [["will"], ["did"], ["will", "did"]];
  const borrowing = [["borrow"], ["borrow", "mutate"]];
  const reads = [
    ["read"],
    ["read", "set"],
    ["read", "modify"],
    ["read", "set", "modify"],
    ["read", "address"],
  ];
  const accessors = [...reads, ...borrowing];
  const initialized = accessors.map((kinds) => [...kinds, "init"]);
  const nonmember = block([["effectful"], ...reads], nonmemberOpen);
  const property = block([
    ["effectful"],
    ...observers,
    ...accessors,
    ...initialized,
  ]);
  const initializedProperty = block(initialized, initializedOpen);
  const subscript = block([["effectful"], ...accessors], subscriptOpen);
  return {
    ...rules,
    nonmember_accessors: ($) => prec.dynamic(4, nonmember($)),
    accessor_block: ($) => prec.dynamic(4, property($)),
    initialized_accessors: ($) => prec.dynamic(4, initializedProperty($)),
    subscript_block: subscript,
  };
}

const contextualModifiers = [
  "final",
  "override",
  "required",
  "convenience",
  "dynamic",
  "optional",
  "mutating",
  "nonmutating",
  "lazy",
  "weak",
  "indirect",
  "prefix",
  "infix",
  "postfix",
  "distributed",
  "isolated",
  "borrowing",
  "consuming",
  "__consuming",
];

const accessModifiers = [
  "private",
  "fileprivate",
  "internal",
  "package",
  "public",
  "open",
];

function boundName($) {
  return choice($._identifier, alias("self", $.identifier));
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

function conditionPattern($) {
  return choice(
    boundName($),
    $.wildcard_pattern,
    alias($.condition_tuple, $.tuple_pattern),
  );
}

function optionalPattern($, operand) {
  return prec.dynamic(2, seq(operand, alias($._attached_question, "?")));
}

function ifBranch($, expression) {
  const block = expression ? rename($.value_block, $.code_block) : $.code_block;
  const next = expression ? $.if_expression : $.if_statement;
  const alternative = seq("else", field("alternative", choice(next, block)));
  return prec.right(
    seq(
      "if",
      $._after_keyword,
      field("conditions", $.condition_list),
      optional($._before_body),
      field("consequence", block),
      expression ? alternative : optional(alternative),
    ),
  );
}

function switchRules(prefix, items) {
  const cases = `_${prefix}switch_cases`;
  const clause = `${prefix}switch_case`;
  const fallback = `${prefix}default_case`;
  const preceding = `_${prefix}preceding_cases`;
  const branchCases = `_${prefix}branch_cases`;
  const directives = `${prefix}conditional_switch_cases`;
  const node = ($, rule, name) => (prefix ? rename($[rule], $[name]) : $[rule]);
  const directive = ($) =>
    seq(
      node($, directives, "conditional_switch_cases"),
      optional($._switch_diagnostics),
    );
  return {
    [`${prefix}switch_expression`]: ($) =>
      seq(
        "switch",
        $._after_switch,
        field("value", $._basic_expression),
        $._before_switch_body,
        "{",
        optional($._switch_diagnostics),
        optional($[cases]),
        "}",
      ),
    [clause]: ($) => seq($._case_label, $[items]),
    [fallback]: ($) => seq($._default_label, $[items]),
    [preceding]: ($) =>
      repeat1(
        choice(
          node($, clause, "switch_case"),
          seq(optional(rename($._case_label, $.switch_case)), directive($)),
        ),
      ),
    [cases]: ($) =>
      choice(
        $[preceding],
        seq(
          optional($[preceding]),
          choice(
            seq(rename($[fallback], $.switch_case), repeat(directive($))),
            seq(rename($._default_label, $.switch_case), repeat1(directive($))),
          ),
        ),
      ),
    [branchCases]: ($) => {
      const labels = choice(
        $[cases],
        seq(
          optional($[preceding]),
          choice(
            rename($._case_label, $.switch_case),
            rename($._default_label, $.switch_case),
          ),
        ),
      );
      return choice(
        $.inactive_code,
        labels,
        seq($._switch_diagnostics, optional(labels)),
      );
    },
    [directives]: ($) => {
      const branch = optional($[branchCases]);
      return prec.dynamic(
        -1,
        seq(
          $._switch_if,
          branch,
          repeat(seq($._elseif, branch)),
          optional(seq($._else, branch)),
          $._endif,
        ),
      );
    },
  };
}

function keywordNameRules(name, words, open = "_quoted_keyword_open") {
  const quoted = `_quoted${name}`;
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

function conditionalDirective($, keyword) {
  return seq(
    keyword,
    keyword === "#if" ? $._if_condition : $._elseif_condition,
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
        prefix ? alias($[prefix + name], $[name]) : $[name],
      ),
    [`${prefix}if_directive`]: ($) => seq($._if, body($)),
    [`${prefix}elseif_directive`]: ($) => seq($._elseif, body($)),
    [`${prefix}else_directive`]: ($) => seq($._else, body($)),
  };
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
        choice($._attributes, alias($._inactive_attribute, $.inactive_code)),
      );
  }
  return {
    ...rules,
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

function argument($, allowAddress = false) {
  return seq(
    optional(seq(field("label", $._argument_name), ":")),
    field(
      "value",
      choice(
        $._expression,
        $._operator_reference,
        ...(allowAddress
          ? [rename($.address_expression, $.prefix_expression)]
          : []),
      ),
    ),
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
    const annotation = alias(
      subscript
        ? $.signature_subscript_annotation
        : $.signature_parameter_annotation,
      $.type_annotation,
    );
    const value = defaults
      ? seq(annotation, optional(seq(alias($._equal, "="), $._expression)))
      : annotation;
    return seq(
      parameterHead($, label, subscript),
      subscript
        ? value
        : choice(value, alias($.signature_inout_annotation, $.type_annotation)),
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
    repeat($.attribute),
    choice(
      field("name", choice($._label, $._projection)),
      seq(field("name", "_"), field("local_name", $._label)),
    ),
  );
}

function functionType($, parameters, result) {
  return prec.dynamic(
    1,
    prec.right(
      1,
      seq(
        field("parameters", rename(parameters, $.tuple_type)),
        optional(alias($.plain_effects, $.function_effects)),
        alias($._arrow, "->"),
        field("result", result),
      ),
    ),
  );
}

function functionParameterLabel($) {
  return seq("_", optional($._argument_name), ":");
}

function modifiedParameter($, guard, qualified) {
  return seq(guard, field("type", rename(qualified, $.attributed_type)));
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
    // Use a named rule so the tuple does not inherit its element's type field.
    [element]: ($) =>
      name === "operand"
        ? seq(optional(seq("_", ":")), $[`_${element}`])
        : $[`_${element}`],
    [`_${element}`]: ($) => choice(field("type", $[group]), content($)),
  };
}

const functionParameterElements = [
  "parameter_element",
  "inout_element",
  "subscript_element",
  "result_element",
];

function qualifiedType($, specifier, type, rest) {
  return prec.right(
    1,
    seq(
      optional($._const_specifier),
      specifier,
      choice(type, rename(rest, $.attributed_type)),
    ),
  );
}

function parameterTypes(prefix, type, defaults = false) {
  const result = `_${prefix}result_type`;
  const qualifiedResult = `${prefix}qualified_result`;
  const subscript = `${prefix}qualified_subscript`;
  const qualified = `${prefix}qualified_parameter`;
  const inout = `${prefix}qualified_inout`;
  const specifier = ($) =>
    choice($._ownership, "sending", $._nonsending_specifier);
  return {
    [result]: ($) =>
      choice(
        $[type],
        $._grouped_result,
        seq(
          $._result_specifiers,
          rename($[qualifiedResult], $.attributed_type),
        ),
      ),
    [qualifiedResult]: ($) =>
      qualifiedType(
        $,
        choice("sending", $._nonsending_specifier),
        choice($[type], $._grouped_result),
        $[qualifiedResult],
      ),
    [subscript]: ($) =>
      qualifiedType(
        $,
        choice("isolated", "sending", $._nonsending_specifier),
        choice(
          $[type],
          $._parameter_attributes_type,
          $._grouped_subscript_type,
        ),
        $[subscript],
      ),
    [inout]: ($) =>
      qualifiedType(
        $,
        choice(
          specifier($),
          ...(defaults ? [prec(2, seq("inout", $._const_specifier))] : []),
        ),
        $[type],
        $[inout],
      ),
    [qualified]: ($) =>
      qualifiedType(
        $,
        specifier($),
        choice(
          $[type],
          $._parameter_attributes_type,
          $._grouped_parameter_type,
        ),
        $[qualified],
      ),
  };
}

function trailingClosures($, callee, bareMacro = false) {
  return seq(
    field("function", callee),
    bareMacro ? $._before_macro_closure : optional($._before_trailing_closure),
    field("closure", $.closure_expression),
    repeat(
      bareMacro
        ? seq($._before_macro_label, $.labeled_closure)
        : $.labeled_closure,
    ),
  );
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
    [members]: ($) => itemList($, $[item]),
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

function regexGroup($, ...header) {
  return regexPair(
    alias($._regex_group_open, "("),
    alias($._regex_group_close, ")"),
    ...header,
  );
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
          choice(...words.map((word) => token.immediate(word))),
          token.immediate(":"),
        );
        return regexGroup(
          $,
          symbol
            ? choice(
                seq("?", field("operator", token.immediate(symbol))),
                spelled,
              )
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

function regexClassRange($, start) {
  return seq(
    field("start", start),
    repeat($._regex_trivia),
    field("operator", alias($._regex_range_dash, "-")),
    repeat($._regex_trivia),
    field("end", $._regex_endpoint),
  );
}

function regexDirective($, name) {
  return regexGroup(
    $,
    "*",
    field("name", alias(name, $.regex_directive_name)),
    optional(
      seq(token.immediate(":"), field("argument", $.regex_directive_argument)),
    ),
  );
}

function regexCapture($, balancing) {
  const name = field("name", alias($._regex_capture_name, $.regex_group_name));
  const contents = balancing
    ? seq(
        optional(name),
        token.immediate("-"),
        field("subtract", $.regex_group_name),
      )
    : name;
  return regexGroup(
    $,
    choice(
      seq(
        choice("?", alias($._regex_python_prefix, "?P")),
        token.immediate("<"),
        contents,
        token.immediate(">"),
      ),
      seq("?", token.immediate("'"), contents, token.immediate("'")),
    ),
    optional($._regex_body),
  );
}

function regexCondition($, ...contents) {
  return regexPair(
    alias($._regex_condition_open, "("),
    alias($._regex_group_close, ")"),
    ...contents,
  );
}

const identifierHead = characterRanges(identifierHeads);
const identifierNonDigit = identifierHead + characterRanges(identifierExtras);
const identifierCharacters = `${identifierNonDigit}0-9`;

function controlTransfer($, base, keyword, operand) {
  return prec.right(
    seq(
      keyword,
      optional($ === base ? operand : choice($._before_yield, operand)),
    ),
  );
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

function attributeArguments($, content) {
  return seq($._attached, "(", content, ")");
}

function builtinAttribute($, name, optionalArguments = false) {
  const args = alias($[`${name}_arguments`], $.attribute_arguments);
  return attribute(
    $,
    $[`_${name}_at`],
    optionalArguments ? optional(args) : args,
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
          alias($[`${name}_function`], $.function_declaration),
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
    [`${name}_function`]: ($) =>
      seq(
        optional($[prefix]),
        functionHead($, alias($.protocol_parameters, $.parameter_clause)),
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
    prec.right(seq(functionHead($), optionalBody($))),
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
      alias($.primary_associated_types, $.generic_parameter_clause),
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
  return prec.right(
    seq(
      "var",
      choice(
        separated($._binding_group),
        seq(
          rename($.observed_property, $.pattern_binding),
          field(
            "body",
            choice(
              alias($.initializer_observers, $.accessor_block),
              ...(member
                ? [alias($.initialized_accessors, $.accessor_block)]
                : []),
            ),
          ),
        ),
        seq(
          rename($.typed_property, $.pattern_binding),
          optional($._before_body),
          field("body", member ? $._member_property_body : $._property_body),
        ),
      ),
    ),
  );
}

function binding($, pattern, initialized = false) {
  const annotation = field("type_annotation", $.type_annotation);
  const initializer = seq(alias($._equal, "="), field("value", $._value));
  const value = seq(optional(annotation), initializer);
  return seq(
    field("pattern", pattern),
    initialized ? value : choice(annotation, value),
  );
}

const bindingBodies = {
  constant_declaration: ($) =>
    seq(
      optional(declarationHead($, "async")),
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
      const variable = choice(
        seq(optional($[`${start}modifiers_prefix`]), $[body]),
        seq(
          $[`${start}attributes_prefix`],
          choice(
            $[body],
            seq("var", rename($.shared_binding, $.pattern_binding)),
          ),
        ),
      );
      if (member) return variable;
      const discard = rename($.discard_binding, $.pattern_binding);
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
  _items: ($) => itemList($, $._item),
  _item: ($) => choice($._statement, $._declaration, $._expression),
  code_block: ($, base = $) =>
    seq($ === base ? "{" : $._context_open, optional($._items), "}"),
  _statement: ($) =>
    choice($._plain_statement, $.conditional_compilation_block),
  _plain_statement: ($, base = $) =>
    choice(
      ...($ === base ? [] : [$.yield_statement]),
      $.if_statement,
      $.switch_expression,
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
      $.source_location_directive,
    ),
  if_statement: ($) => ifBranch($, false),
  guard_statement: ($) =>
    seq(
      "guard",
      $._after_keyword,
      field("conditions", $.condition_list),
      $._before_body,
      "else",
      field("body", $.code_block),
    ),
  while_statement: ($) =>
    seq(
      "while",
      $._after_keyword,
      field("conditions", $.condition_list),
      optional($._before_body),
      field("body", $.code_block),
    ),
  repeat_while_statement: ($) =>
    seq(
      "repeat",
      $._after_keyword,
      optional($._before_body),
      field("body", $.code_block),
      optional($._before_while),
      "while",
      $._after_keyword,
      field("condition", $._expression),
    ),
  for_statement: ($) =>
    seq(
      "for",
      optional("try"),
      optional("await"),
      optional("unsafe"),
      choice(seq("case", $._after_keyword, $._case_pattern), $._loop_pattern),
      optional($.type_annotation),
      "in",
      $._after_keyword,
      field("sequence", $._basic_expression),
      optional(
        seq("where", $._after_keyword, field("condition", $._basic_expression)),
      ),
      optional($._before_body),
      field("body", $.code_block),
    ),
  ...switchRules("", "_items"),
  labeled_statement: ($) =>
    seq(
      field("label", choice($._identifier, alias("await", $.identifier))),
      ":",
      choice(
        $.for_statement,
        $.while_statement,
        $.repeat_while_statement,
        $.if_statement,
        $.switch_expression,
        $.do_statement,
      ),
    ),
  return_statement: ($, base = $) =>
    controlTransfer($, base, seq("return", $._after_keyword), $._value),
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
  catch_clause: ($) =>
    seq(
      "catch",
      $._after_keyword,
      optional(
        commaList(
          choice(
            $.case_item,
            seq("where", $._after_keyword, field("guard", $._expression)),
          ),
        ),
      ),
      optional($._before_body),
      field("body", $.code_block),
    ),
  ...compilationRules("", "_items"),
};

const patternRules = {
  ...statementRules,
  _declaration: ($) =>
    choice(...Object.keys(declarations).map((name) => $[name]), $._local_macro),
  ...scopedDeclarations("", bindingBodies),
  _const_bindings: ($) =>
    separated(
      choice(
        rename($.initialized_binding, $.pattern_binding),
        rename($.discard_binding, $.pattern_binding),
      ),
    ),
  initialized_binding: ($) => binding($, $._named_pattern, true),
  discard_binding: ($) => binding($, $._discard_pattern),
  _binding_group: ($) =>
    choice(
      $.pattern_binding,
      seq(
        repeat1(seq(rename($.shared_binding, $.pattern_binding), ",")),
        rename($.typed_property, $.pattern_binding),
      ),
    ),
  shared_binding: ($) => field("pattern", $._identifier),
  pattern_binding: ($) => binding($, $._binding_pattern),
  observed_property: ($) => binding($, $._identifier, true),
  typed_property: ($) =>
    seq(
      field("pattern", $._identifier),
      field("type_annotation", $.type_annotation),
    ),
  _basic_expression: ($) =>
    choice(prec.dynamic(2, prec(1, $._unary)), $._expression),
  condition_list: ($) => {
    const binding = choice($.optional_binding_condition, $.case_condition);
    const condition = choice($._basic_expression, $.availability_condition);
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
        alias($._equal, "="),
        field("value", choice($._basic_expression, $._conditional_value)),
      ),
      seq(
        choice("let", "var"),
        field("pattern", boundName($)),
        optional($.type_annotation),
      ),
    ),
  case_condition: ($) => {
    const initializer = seq(
      alias($._equal, "="),
      choice($._basic_expression, $._conditional_value),
    );
    return seq(
      "case",
      $._after_keyword,
      choice(
        seq(
          rename($.case_variable, $.value_binding_pattern),
          optional($.type_annotation),
          optional(initializer),
        ),
        seq($._matching_pattern, optional($.type_annotation), initializer),
      ),
    );
  },
  if_expression: ($) => ifBranch($, true),
  value_block: ($) => seq("{", $._branch_value, "}"),
  _branch_value: ($, base = $) =>
    seq(
      ...($ === base ? [] : [$._yield_branch_start]),
      choice($._value, $.throw_statement),
      optional($._separator),
    ),
  ...switchRules("value_", "_branch_value"),
  _case_label: ($) =>
    seq(
      optional(seq("@", "unknown")),
      "case",
      $._after_keyword,
      separated($.case_item),
      ":",
    ),
  _default_label: () => seq(optional(seq("@", "unknown")), "default", ":"),
  case_item: ($) =>
    seq(
      field("pattern", $._case_pattern),
      optional(seq("where", $._after_keyword, field("guard", $._expression))),
    ),
  discard_statement: ($) =>
    seq("discard", $._discard_operand, field("value", $._expression)),
  throw_statement: ($) => seq("throw", $._after_keyword, $._value),
  break_statement: ($, base = $) =>
    controlTransfer($, base, "break", field("label", $._identifier)),
  continue_statement: ($, base = $) =>
    controlTransfer($, base, "continue", field("label", $._identifier)),
  _value: ($) => choice($._expression, $._conditional_value),
  _conditional_value: ($) =>
    choice(
      $._branch_expression,
      rename($.conditional_cast_expression, $.infix_expression),
      rename($.conditional_try, $.try_expression),
      rename($.conditional_await, $.await_expression),
      rename($.conditional_unsafe, $.unsafe_expression),
    ),
  _branch_expression: ($) =>
    choice(
      $.if_expression,
      rename($.value_switch_expression, $.switch_expression),
    ),
  conditional_cast_expression: ($) =>
    prec.right(
      1,
      seq(
        field("operand", $._branch_expression),
        repeat1(seq(field("operator", "as"), field("operand", $._type))),
      ),
    ),
  conditional_try: ($) =>
    seq(choice("try", "try?", "try!"), $._after_keyword, $._conditional_value),
  conditional_await: ($) =>
    seq("await", $._after_keyword, $._conditional_value),
  conditional_unsafe: ($) =>
    seq($._unsafe_keyword, field("operand", $._conditional_value)),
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
          seq(
            repeat($._infix_part),
            field("operator", alias($._assignment, $.infix_operator)),
            field("operand", $._conditional_value),
          ),
        ),
      ),
    ),
  _infix_part: ($) =>
    choice(
      seq(
        field(
          "operator",
          choice($.infix_operator, alias($._assignment, $.infix_operator)),
        ),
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
  _base_expression: ($) => $._postfix,
  _type_operand: ($) =>
    seq(
      $._before_type_operand,
      choice(
        $.attributed_type,
        alias($.operand_function_type, $.function_type),
        $._boxed_type,
      ),
    ),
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
        field("operator", $.prefix_operator),
        field("operand", $._base_expression),
      ),
    ),
  address_expression: ($) =>
    prec.right(
      2,
      seq(
        field("operator", alias($._address_of, $.prefix_operator)),
        field("operand", $._postfix),
      ),
    ),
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
  _postfix: ($) => choice($._number, $._non_numeric_postfix),
  _non_numeric_postfix: ($) => choice($._primary, $._postfix_operation),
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
      rename($.compound_name, $.call_expression),
      $.specialized_expression,
      $.postfix_compilation_expression,
    ),
  _application: ($) =>
    choice($.call_expression, $.subscript_expression, $.macro_expansion),
  postfix_expression: ($) =>
    prec.left(
      5,
      seq(field("operand", $._postfix), field("operator", $.postfix_operator)),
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
          field(
            "member",
            choice(alias("self", $.identifier), $.integer_literal),
          ),
        ),
      ),
    ),
  specialized_expression: ($) =>
    seq(
      field(
        "base",
        choice(
          $._reference_name,
          $._projection,
          $.self_expression,
          rename($.named_member, $.member_expression),
          rename($.compound_name, $.call_expression),
        ),
      ),
      $.generic_argument_clause,
    ),
  named_member: ($) => prec.left(5, namedMember($)),
  compound_name: ($) =>
    seq(
      field(
        "function",
        choice(
          $._reference_name,
          $._projection,
          $.self_expression,
          $.implicit_member_expression,
          rename($.named_member, $.member_expression),
        ),
      ),
      field("arguments", rename($.argument_names, $.argument_clause)),
    ),
  call_expression: ($) =>
    prec.left(
      5,
      seq(field("function", $._postfix), field("arguments", $.argument_clause)),
    ),
  application_closure_call: ($) =>
    prec.dynamic(
      1,
      choice(
        trailingClosures($, $._application),
        trailingClosures($, rename($._macro_head, $.macro_expansion), true),
      ),
    ),
  key_path_closure_call: ($) =>
    seq(
      field("function", $.key_path_expression),
      $._before_trailing_closure,
      field("closure", $.closure_expression),
    ),
  trailing_closure_call: ($) =>
    prec.dynamic(
      1,
      trailingClosures(
        $,
        choice(
          $._callable_primary,
          $._callable_operation,
          rename($.application_closure_call, $.trailing_closure_call),
        ),
      ),
    ),
  subscript_expression: ($) =>
    prec.left(
      5,
      seq(field("base", $._postfix), "[", optional(commaList($.argument)), "]"),
    ),
  argument_clause: ($) => seq("(", optional(commaList($.argument)), ")"),
  argument: ($) => argument($, true),
  tuple_element: ($) => argument($),
  _primary: ($) => choice($._callable_primary, $._non_callable_primary),
  _non_callable_primary: ($) =>
    choice(
      $.string_literal,
      $.regex_literal,
      $.boolean_literal,
      $.nil_literal,
      $.tuple_expression,
      $.key_path_expression,
    ),
  _callable_primary: ($) =>
    choice(
      $._reference_name,
      $.wildcard_expression,
      $.self_expression,
      $._callable_value,
    ),
  _callable_value: ($) =>
    choice(
      $._projection,
      $._shorthand_argument,
      $.super_expression,
      alias($.any_type, $.type_identifier),
      $.parenthesized_expression,
      $.array_literal,
      $.inline_array_expression,
      $.dictionary_literal,
      $.closure_expression,
      $.implicit_member_expression,
    ),
  parenthesized_expression: ($) =>
    seq(
      "(",
      optional(seq("_", ":")),
      choice($._expression, $._operator_reference),
      optional(","),
      ")",
    ),
  tuple_expression: ($) => {
    const element = rename($.tuple_element, $.argument);
    return seq("(", optional(seq(element, ",", commaList(element))), ")");
  },
  array_literal: ($) => seq("[", optional(commaList($._expression)), "]"),
  dictionary_literal: ($) =>
    seq("[", choice(":", commaList($.dictionary_item)), "]"),
  dictionary_item: ($) =>
    seq(field("key", $._expression), ":", field("value", $._expression)),
  macro_expansion: ($) => $._macro_body,
  _macro_body: ($) =>
    prec.right(5, seq($._macro_head, optional($.argument_clause))),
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
  key_path_expression: ($) => {
    const unnamed = rename($.unnamed_component, $.key_path_component);
    const element = rename($.element_component, $.key_path_component);
    return prec.right(
      seq(
        "\\",
        choice(
          seq(
            optional($._key_path_base),
            choice($.key_path_component, unnamed),
          ),
          seq($._key_path_base, $._before_root_subscript, element),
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
        choice($.integer_literal, memberReference($, $._member_name)),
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
  key_path_subscript: ($) => seq("[", optional(commaList($.argument)), "]"),
  postfix_compilation_expression: ($) =>
    seq(field("base", $._postfix), $._before_if, $.conditional_postfix_block),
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
        choice($.postfix_member_suffix, $.conditional_postfix_block),
        repeat(
          choice(
            $.postfix_member_suffix,
            seq($._before_if, $.conditional_postfix_block),
          ),
        ),
        optional($._line_break),
      ),
    ),
  postfix_member_suffix: ($) =>
    prec.right(
      seq(
        alias($._member_dot, "."),
        choice(
          field("member", $.integer_literal),
          memberReference($, field("member", $._member_name)),
        ),
        repeat(
          choice(
            $.postfix_operator,
            $.argument_clause,
            seq("[", optional(commaList($.argument)), "]"),
            seq($.closure_expression, repeat($.labeled_closure)),
          ),
        ),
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
  _expression_pattern: ($) => $._expression,
  _structured_pattern: ($) =>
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
  associated_pattern: ($) =>
    seq("(", optional(commaList($.case_pattern_element)), ")"),
  case_pattern_element: ($) =>
    seq(
      optional(seq(field("label", $._argument_name), ":")),
      field("pattern", $._case_pattern),
    ),
  optional_pattern: ($) =>
    optionalPattern(
      $,
      choice(
        $._identifier,
        alias($.instance_self, $.self_expression),
        $._structured_pattern,
      ),
    ),
  type_casting_pattern: ($) =>
    seq(choice("is", seq($._structured_pattern, "as")), $._type),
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
          $._expression,
          repeat(seq(",", rename($.interpolation_argument, $.argument))),
          optional(","),
        ),
      ),
      $.interpolation_close,
    ),
  interpolation_argument: ($) =>
    seq(
      optional(seq(field("label", $._argument_name), ":")),
      field("value", $._expression),
    ),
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
  qualified_key_path_root: ($) =>
    qualifiedName($, keyPathRoot($), $._key_path_root_dot),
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
    result[variantName(context, name)] = ($, base) =>
      rule(
        variantSymbols($, context, rules, true),
        context === "yield" ? $ : base,
      );
  }
  return result;
}

const boundRules = {
  ...patternRules,
  ...rootRules,
  code_block: ($) => seq($._context_open, optional($._items), "}"),
  _structured_pattern: ($) =>
    choice(boundName($), patternRules._structured_pattern($)),
  optional_pattern: ($) => optionalPattern($, $._structured_pattern),
  // A bare name binds here, but a postfix base such as self in self.x is a reference.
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
  ...patternRules,
  labeled_closure: ($) =>
    seq(
      field("label", alias($._closure_label, $.identifier)),
      ":",
      $.closure_expression,
    ),
  closure_expression: ($, base = $) =>
    seq(
      choice("{", seq(alias($._signature_open, "{"), $.closure_signature)),
      optional(base._items),
      "}",
    ),
  closure_signature: ($) =>
    seq(
      repeat($.attribute),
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
  capture_item: ($) =>
    seq(
      optional(
        choice(
          "weak",
          seq(
            "unowned",
            optional(
              seq(optional($._attached), "(", choice("safe", "unsafe"), ")"),
            ),
          ),
        ),
      ),
      choice(
        seq(
          choice($._identifier, "self"),
          optional(seq(alias($._equal, "="), $._value)),
        ),
        $._projection,
      ),
    ),
  case_variable: ($) => prec(2, seq(choice("let", "var"), boundName($))),
  value_binding_pattern: ($) =>
    prec(2, seq(choice("let", "var"), $._bound_pattern_body)),
  ...variants("bound", boundRules),
};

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
      seq(alias($.type_attribute, $.attribute), rest),
    ),
  );
}

function baseTypeRules(context) {
  const concrete = context === "concrete";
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
    _type_name: ($) => choice($._type_word, $._projection, "Self"),
    _type_word: ($) =>
      choice(
        $._contextual_name,
        alias(concrete ? reserved("concrete", $._word) : $._word, $.identifier),
        ...(concrete ? [alias($._some_name, $.identifier)] : []),
        alias($._raw_identifier, $.identifier),
        alias($._supplementary_word, $.identifier),
      ),
    type_module_selector: ($) =>
      seq(field("name", $._type_word), alias($._module_separator, "::")),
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
    array_type: ($) => seq($._array_type_open, field("element", $._type), "]"),
    inline_array_type: ($) => inlineArray($, $._type),
    dictionary_type: ($) =>
      seq(
        $._array_type_open,
        field("key", $._type),
        ":",
        field("value", $._type),
        "]",
      ),
    tuple_type: ($) => seq("(", optional($._tuple_type_elements), ")"),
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
      seq(optional(seq("_", ":")), field("type", $._type)),
    labeled_type_element: ($) =>
      seq($._named_argument, ":", field("type", $._type)),
    composition_type: ($) =>
      prec.left(
        2,
        seq($._constraint_type, alias($._type_ampersand, "&"), $._simple_type),
      ),
    suppressed_type: ($) => seq("~", $._postfix_type),
    generic_argument_clause: ($) =>
      seq(
        alias($._specialize, "<"),
        optional(commaList($._generic_argument)),
        alias($._specialize_end, ">"),
      ),
    _generic_argument: ($) => choice($._type, $._integer_argument),
  };
}

function attributedType($, operand = false) {
  return prec.right(
    1,
    choice(
      seq($._nonsending_specifier, $._pattern_type),
      ...(operand ? [] : [seq($._const_specifier, $._pattern_type)]),
      $._type_with_attributes,
    ),
  );
}

function opaqueType($) {
  return seq("some", $._box_operand);
}

// Classify an element by where its modifiers are allowed, even when the
// closing parenthesis has not yet distinguished a group from a function type.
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
  qualified_grouped_subscript: ($) =>
    qualifiedType(
      $,
      choice("sending", $._nonsending_specifier),
      choice($._parameter_attributes_type, groupedType($, "subscript")),
      $.qualified_grouped_subscript,
    ),
  qualified_grouped_parameter: ($) =>
    qualifiedType(
      $,
      choice("isolated", "sending", $._nonsending_specifier),
      choice(groupedType($, "parameter"), groupedType($, "inout")),
      $.qualified_grouped_parameter,
    ),
};

function typeRules(context) {
  const concrete = context === "concrete";
  return {
    ...parameterTypes("function_", "_type"),
    ...groupedParameterRules,
    _declared_type: ($) =>
      choice(
        $._type,
        $._unwrapped_type,
        rename($.const_unwrapped_type, $.attributed_type),
      ),
    const_unwrapped_type: ($) => seq($._const_specifier, $._unwrapped_type),
    _unwrapped_type: ($) =>
      choice(
        $.implicitly_unwrapped_type,
        rename($.unwrapped_box, $.implicitly_unwrapped_type),
      ),
    _type: ($) =>
      choice($._pattern_type, rename($.pack_expansion_type, $.pack_type)),
    _pattern_type: ($) => choice($._plain_type, $.attributed_type),
    pack_expansion_type: ($) => prec.right(1, seq("repeat", $._pattern_type)),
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
      return seq(
        "(",
        optional(
          choice(
            commaList(parameter),
            seq(
              optional(seq(separated(parameter), ",")),
              variadic,
              repeat(seq(",", parameter)),
              optional(","),
            ),
          ),
        ),
        ")",
      );
    },
    function_type_parameter: ($) =>
      choice(
        field("type", $._type),
        seq(
          functionParameterLabel($),
          choice(
            field("type", $._type),
            ...functionParameterElements.map((name) => $[`_${name}`]),
          ),
        ),
      ),
    variadic_type_parameter: ($) =>
      seq(optional(functionParameterLabel($)), field("type", $._type), "..."),
    function_type: ($) =>
      functionType($, $.function_parameters, $._function_result_type),
    _boxed_type: ($) =>
      choice(
        ...(concrete ? [] : [$.opaque_type]),
        $.existential_type,
        rename($.optional_box, $.optional_type),
      ),
    optional_box: ($) =>
      prec.dynamic(-1, seq($._boxed_type, alias($._type_question, "?"))),
    unwrapped_box: ($) =>
      prec.dynamic(-1, seq($._boxed_type, alias($._type_exclamation, "!"))),
    existential_type: ($) => seq("any", $._box_operand),
    _box_operand: ($) =>
      choice($._box_constraint, rename($.box_composition, $.composition_type)),
    _box_constraint: ($) =>
      choice($._nonoptional_type, rename($.box_suppression, $.suppressed_type)),
    box_suppression: ($) => seq("~", $._nonoptional_type),
    box_composition: ($) =>
      seq($._constraint_type, alias($._type_ampersand, "&"), $._box_constraint),
    attributed_type: ($) => attributedType($),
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
          alias($.type_attribute, $.attribute),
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

function digitRuns($, run, first = run) {
  return seq(
    first,
    repeat(seq(alias($._digit_separator, "_"), optional(run))),
    $._digits_end,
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
    optional(choice(token.immediate("+"), token.immediate("-"))),
    digitRuns($, $.decimal_digits),
  );
}

export default grammar({
  name: "swift",
  word: ($) => $._word,
  inline: ($) => [$._standalone_version],
  reserved: {
    global: () => reservedWords,
    label: () => ["inout", "_"],
    concrete: () => [...reservedWords, "some"],
    availability: () => [...standaloneVersions, ...availabilityOptions],
  },
  extras: ($) => [
    /[ \t\v\f\u00a0]/,
    String.fromCharCode(0),
    $.line_comment,
    $.block_comment,
    $._continuation,
  ],
  conflicts: ($) => {
    function inContext($) {
      return [
        [$._array_type_open, $.array_literal, $.dictionary_literal],
        [$.parenthesized_expression, $._argument_name],
        [$.parenthesized_expression, $.tuple_element],
        [$._postfix_operation, $.trailing_closure_call],
        [$._postfix_operation, $.application_closure_call],
        [$._type_name, $._callable_value],
        [$._type_reference, $._callable_value],
        [$._type_name, $.specialized_expression],
        [$.tuple_element, $._expression_pattern],
        [$.tuple_element, $.parenthesized_expression, $._expression_pattern],
        [$.parenthesized_expression, $._expression_pattern],
        [$.tuple_expression, $.case_tuple],
        [$.implicit_member_expression, $.enum_case_pattern],
        [$._constant_declaration_body, $._contextual_name],
        [$.observed_property, $.typed_property, $._binding_pattern],
        [$.observed_property, $._binding_pattern],
        [$._items],
        [$.if_directive, $.empty_if_directive],
      ];
    }
    function inBody($) {
      return [
        ...inContext($),
        ...inContext(variantSymbols($, "bound", boundRules, false)),
        [$.trailing_closure_call, $._primary],
        [$._bound_base_expression, $._bound_callable_primary],
        [$._bound_base_expression, $.self_expression],
      ];
    }
    return [
      ...inBody($),
      ...inBody(variantSymbols($, "yield", bodyRules, false)),
      ...["file", "struct", "class", "extension", "protocol", "enum"].map(
        (scope) => [$[`${scope}_if_directive`], $.empty_if_directive],
      ),
      [$._if, $._switch_if],
      [$.following_conditional_compilation_block, $._attribute_branches],
      [$._attributes, $._statement_attributes],
      [$._mutate_items],
      [$.mutate_if_directive, $.empty_if_directive],
      [$._contextual_name],
      [$._ownership],
      [$._postfix_type, $.box_suppression],
      [$._postfix_type, $._box_constraint],
      [$._type_name, $._identifier],
      [$.type_module_selector, $._identifier],
      [$._contextual_name, $._unsafe_keyword],
      ...["", "file_", "member_", "class_"].flatMap((scope) => [
        [$[`_${scope}modifiers_prefix`]],
        [$[`_${scope}attributes_prefix`]],
      ]),
      [$.wildcard_expression, $.wildcard_pattern],
      [$._type_name, $.self_expression],
      [$.regex_quantifier],
      [$.regex_concatenation, $._regex_terms],
      [$.regex_alternation],
      [$.regex_class_union],
      [$.regex_class_union, $._regex_class_item],
      [$._regex_class_item, $.regex_class_range],
      [$._regex_class_operand, $.regex_class_union],
      [$._context_open, $.yield_closure_expression],
      [$._context_open, $.closure_expression],
      [$.function_type_parameter, $.tuple_type_element],
      ...["concrete", "signature"].flatMap((context) => [
        [
          $[`${context}_function_type_parameter`],
          $[`${context}_tuple_type_element`],
        ],
        [$[`_${context}_postfix_type`], $[`_${context}_box_constraint`]],
        [$[`_${context}_postfix_type`], $[`${context}_box_suppression`]],
      ]),
      [$.operand_tuple_type_element, $.operand_parameter],
      [$._regex_terms, $.regex_repetition],
    ];
  },
  externals: ($) => [
    $._unexpected,
    $._source_start,
    $._shebang_start,
    $._endif_end,
    $._top_item_start,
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
    $.interpolation_close,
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
    $._regex_control_slash,
    $._regex_escaped_space,
    $._regex_escape_space,
    $.regex_unicode_character_name,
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
    $._regex_property_text,
    $._regex_range_dash,
    $._regex_leading_dash,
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
    $._regex_paren_text,
    $.regex_option_name,
    $._regex_limit_name,
    $._regex_accept,
    $._regex_directive,
    $._regex_mark,
    $.regex_callout_name,
    $.regex_callout_argument,
    $._regex_block_text,
    ...regexCalloutQuotes.map(([, name]) => $[`_regex_${name}_text`]),
    $._specialize,
    $._specialize_end,
    $._keyword_label,
    $._closure_label,
    $._before_macro_label,
    $._conditional_cast,
    $._forced_cast,
    $._try_member,
    $._signature_open,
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
    $._location_close,
    $._static_string_open,
    $._after_keyword,
    $._after_switch,
    $._after_binding_comma,
    $._payload_start,
    $._condition_prefix,
    $._condition_infix,
    $._unchecked_call,
    $._unchecked_infix,
    $._before_version,
    $._before_platform,
    $._before_bit_width,
    $._before_compiler_build,
    $.operator_reference,
    $.operator_name,
    $._prefix_name,
    $._postfix_name,
    $.prefix_operator,
    $._equal,
    $._arrow,
    $._member_dot,
    $._key_path_dot,
    $._key_path_root_dot,
    $._before_root_subscript,
    $._import_dot,
    $._module_separator,
    $._macro_pound,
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
    $._isolated_at,
    $._convention_at,
    $._attached,
    $._subscript_open,
    $._nonmember_open,
    $._initialized_open,
    $._before_switch_body,
    $._before_trailing_closure,
    $._before_macro_closure,
    $._before_yield,
    $._yield_value_start,
    $._yield_branch_start,
    $._address_of,
    $._before_type_operand,
    $._unsafe_prefix,
    $._ambiguous_unsafe,
    $._ownership_operand,
    $._discard_operand,
    $._assignment,
    $.infix_operator,
    $.postfix_operator,
  ],
  rules: {
    source_file: ($) =>
      seq(
        choice($._source_start, $.shebang),
        optional(itemList($, $._top_item)),
      ),
    _top_item: ($) => seq($._top_item_start, $._file_item),
    _file_items: ($) => itemList($, $._file_item),
    _file_item: ($) =>
      choice(
        $._file_declaration,
        $._plain_statement,
        $._expression,
        alias(
          $.file_conditional_compilation_block,
          $.conditional_compilation_block,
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
    _modifier_list: ($) => repeat1(declarationHead($, $.declaration_modifier)),
    declaration_modifier: ($) =>
      choice(
        seq(
          choice(...accessModifiers),
          optional(seq($._attached, "(", "set", ")")),
        ),
        ...contextualModifiers,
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
    import_path: ($) => separated($._identifier, alias($._import_dot, ".")),
    member_import_path: ($) =>
      choice(
        seq(
          $._identifier,
          repeat1(seq(alias($._import_dot, "."), $._identifier)),
        ),
        seq($.module_selector, choice($._identifier, $.operator_name)),
      ),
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
        alias($.pack_expansion_type, $.pack_type),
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
              alias($.type_attribute, $.attribute),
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
    _member_only: ($) =>
      choice($.initializer_declaration, $.source_location_directive),
    _class_member: ($) =>
      choice(
        $._class_declaration,
        $._class_macro,
        $._member_only,
        alias($.class_subscript, $.subscript_declaration),
      ),
    member_block: ($) => seq("{", optional($._struct_members), "}"),
    ...memberRules("struct", ($) => [$._member]),
    class_block: ($) => seq("{", optional($._class_members), "}"),
    ...memberRules("class", ($) => [
      $._class_member,
      $.deinitializer_declaration,
    ]),
    extension_block: ($) => seq("{", optional($._extension_members), "}"),
    ...memberRules("extension", ($) => [$._class_member]),
    subscript_declaration: ($) => subscript($, $._member_declaration_prefix),
    class_subscript: ($) => subscript($, $._class_declaration_prefix),
    protocol_block: ($) => seq("{", optional($._protocol_members), "}"),
    ...memberRules("protocol", ($) => [
      alias($.member_constant_declaration, $.constant_declaration),
      ...Object.keys(declarationBodies)
        .filter((name) => name !== "function_declaration")
        .map((name) => alias($[`member_${name}`], $[name])),
      alias($.protocol_function, $.function_declaration),
      alias($.protocol_initializer, $.initializer_declaration),
      $.associatedtype_declaration,
      $._member_macro,
      $.source_location_directive,
      alias($.protocol_variable, $.variable_declaration),
      alias($.protocol_subscript, $.subscript_declaration),
    ]),
    enum_member_block: ($) => seq("{", optional($._enum_members), "}"),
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
        optional(seq(optional("_"), $._argument_name, ":")),
        field(
          "type",
          choice(
            $._concrete_declared_type,
            alias($.payload_attributes, $.attributed_type),
            alias($.const_payload_attributes, $.attributed_type),
          ),
        ),
        optional(seq(alias($._equal, "="), $._expression)),
      ),
    _raw_value: ($) =>
      choice(
        $._number,
        alias($.negative_number, $.prefix_expression),
        $.string_literal,
        $.boolean_literal,
        $.nil_literal,
      ),
    negative_number: ($) =>
      seq(
        field("operator", alias("-", $.prefix_operator)),
        field("operand", $._number),
      ),
    associatedtype_declaration: ($) =>
      seq(
        optional($._member_declaration_prefix),
        "associatedtype",
        field("name", $._identifier),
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
    subscript_getter: ($) => seq(subscriptOpen($), optional($._items), "}"),
    protocol_function: ($) =>
      seq(
        optional($._member_declaration_prefix),
        functionHead($, alias($.protocol_parameters, $.parameter_clause)),
      ),
    protocol_initializer: ($) =>
      initializerHead($, alias($.protocol_parameters, $.parameter_clause)),
    protocol_subscript: ($) =>
      subscript(
        $,
        $._member_declaration_prefix,
        alias($.requirement_block, $.accessor_block),
        alias($.protocol_subscript_parameters, $.parameter_clause),
      ),
    primary_associated_types: ($) =>
      seq(
        "<",
        commaList(alias($.primary_associated_type, $.generic_parameter)),
        ">",
      ),
    primary_associated_type: ($) => field("name", $._identifier),
    _property_body: ($) =>
      choice(
        alias($.nonmember_accessors, $.accessor_block),
        alias($.nonmember_getter, $.code_block),
      ),
    nonmember_getter: ($) => seq(nonmemberOpen($), optional($._items), "}"),
    _member_property_body: ($) => choice($.accessor_block, $.code_block),
    ...accessorBlocks(),
    _accessor_prefix: ($) =>
      accessorPrefix($, "consuming", "borrowing", "__consuming"),
    read_accessor: ($) =>
      choice(
        coroutineAccessor($),
        accessor($, choice("get", "unsafeAddress"), $.code_block),
      ),
    set_accessor: ($) => namedAccessor($, "set"),
    init_accessor: ($) => namedAccessor($, "init"),
    will_accessor: ($) => namedAccessor($, "willSet"),
    did_accessor: ($) => namedAccessor($, "didSet"),
    initializer_observers: ($) =>
      prec.dynamic(
        4,
        seq(
          initializedOpen($),
          choice(
            seq(
              alias($.initial_will, $.accessor_declaration),
              optional(alias($.did_accessor, $.accessor_declaration)),
            ),
            seq(
              alias($.initial_did, $.accessor_declaration),
              optional(alias($.will_accessor, $.accessor_declaration)),
            ),
          ),
          "}",
        ),
      ),
    initial_will: ($) => namedAccessor($, "willSet", true),
    initial_did: ($) => namedAccessor($, "didSet", true),
    modify_accessor: ($) =>
      accessor($, "_modify", alias($.yield_code_block, $.code_block)),
    address_accessor: ($) => accessor($, "unsafeMutableAddress", $.code_block),
    borrow_accessor: ($) => accessor($, "borrow", $.code_block),
    mutate_accessor: ($) =>
      accessor($, "mutate", alias($.mutate_code_block, $.code_block)),
    effectful_accessor: ($) => seq($._effectful_getter, $.code_block),
    _effectful_getter: ($) =>
      accessor($, "get", alias($.plain_effects, $.function_effects)),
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
    get_requirement: ($) => accessor($, "get"),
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
          optional(seq(":", $._identifier)),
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
    higher_than: ($) => seq("higherThan", ":", separated($._identifier)),
    lower_than: ($) => seq("lowerThan", ":", separated($._identifier)),
    assignment_flag: ($) => seq("assignment", ":", $.boolean_literal),
    associativity: () =>
      seq("associativity", ":", choice("left", "right", "none")),

    ...rootRules,
    ...bodyRules,
    ...variants("yield", bodyRules),
    ...variants("mutate", {
      ...statementRules,
      code_block: ($) => seq($._context_open, optional($._items), "}"),
      return_statement: ($) =>
        prec.right(
          seq(
            "return",
            $._after_keyword,
            optional(
              choice(
                $._value,
                rename($.address_expression, $.prefix_expression),
              ),
            ),
          ),
        ),
    }),
    _context_open: () => "{",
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
    condition_platform: ($) =>
      seq(
        $._before_platform,
        choice($._identifier, $._projection, $._self_name),
        optional($._availability_version),
      ),
    availability_argument: ($) => seq($._identifier, $._availability_version),
    _availability_version: ($) => alias($._platform_version, $.version),
    _platform_version: ($) =>
      seq(
        alias(/[0-9]+/, $.decimal_digits),
        optional(seq($._version_part, optional($._version_part))),
      ),
    _if: ($) => conditionalDirective($, "#if"),
    _switch_if: ($) => conditionalDirective($, "#if"),
    _elseif: ($) => conditionalDirective($, "#elseif"),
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
        $._identifier,
        $._platform_query,
        $._bit_width_query,
        $._version_query,
        $._import_query,
        $._compiler_query,
        $._projection,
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
        field("operand", $._directive_operand),
      ),
    directive_group: ($) => seq("(", $._directive_condition, ")"),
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
      seq(
        optional(seq(field("label", $._argument_name), ":")),
        field(
          "value",
          choice(
            $._unchecked_operand,
            alias($.unchecked_sequence, $.infix_expression),
            $._operator_reference,
          ),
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
    _directive_name: ($) =>
      choice($._identifier, $._projection, $._shorthand_argument),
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
        field("value", choice($.version, $.string_literal)),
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
      const value = choice(
        $._yield_expression,
        rename($.yield_address_expression, $.prefix_expression),
      );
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
    _switch_diagnostics: ($) =>
      repeat1(alias($.switch_diagnostic, $.macro_expansion)),
    switch_diagnostic: ($) =>
      seq(
        alias($._diagnostic_pound, "#"),
        field("name", $._identifier),
        $._same_line,
        alias($.diagnostic_arguments, $.argument_clause),
        $._directive_end,
      ),
    diagnostic_arguments: ($) =>
      seq("(", alias($.diagnostic_message, $.argument), ")"),
    diagnostic_message: ($) => field("value", $.string_literal),
    source_location_directive: ($) =>
      seq(
        "#sourceLocation",
        $._same_line,
        "(",
        choice(
          seq(")", $._directive_end),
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
        token.immediate("{"),
        field("digits", $.string_hex_digits),
        token.immediate("}"),
      ),
    string_hex_digits: () => token.immediate(/[a-fA-F0-9]{1,8}/),
    interpolation_open: ($) =>
      seq(
        alias($._interpolation_start, $.interpolation_prefix),
        token.immediate("("),
      ),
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
    _named_label: ($) =>
      choice(
        $._contextual_name,
        alias(reserved("label", $._word), $.identifier),
        alias($._raw_identifier, $.identifier),
        alias($._supplementary_word, $.identifier),
      ),
    _argument_name: ($) => choice("_", $._named_argument),
    _named_argument: ($) =>
      choice(
        $._identifier,
        $._projection,
        alias($._keyword_label, $.identifier),
      ),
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
        builtinAttribute($, "file_abi"),
        builtinAttribute($, "member_abi"),
        builtinAttribute($, "class_abi"),
        builtinAttribute($, "documentation"),
        builtinAttribute($, "originally_defined_in"),
      ),
    _attribute: ($) =>
      choice(
        $.attribute,
        alias($.conditional_attributes, $.conditional_compilation_block),
      ),
    _attributes: ($) => seq($._attribute, repeat($._attribute)),
    _statement_attributes: ($) =>
      seq(
        $._attribute,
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
    attribute_composition: ($) =>
      prec.left(
        2,
        seq($._attribute_name, alias($._type_ampersand, "&"), $._simple_type),
      ),
    attribute_pack: ($) => seq("each", $._simple_type),
    attribute_opaque: ($) => seq("some", $._constraint_type),
    attribute_existential: ($) => seq("any", $._constraint_type),
    objc_arguments: ($) =>
      attributeArguments(
        $,
        choice($._member_name, repeat1(seq(optional($._member_name), ":"))),
      ),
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
    attached_arguments: ($) =>
      attributeArguments(
        $,
        seq($._attached_role, optional(seq(",", repeat1($._attribute_token)))),
      ),
    freestanding_arguments: ($) =>
      attributeArguments(
        $,
        seq(
          $._freestanding_role,
          optional(seq(",", repeat1($._attribute_token))),
        ),
      ),
    available_arguments: ($) => {
      const star = alias("*", $.operator_name);
      const special = $._standalone_version;
      const status = $._availability_status;
      return attributeArguments(
        $,
        choice(
          seq(special, $._availability_version),
          seq(
            choice(
              $._member_name,
              alias($._quoted_standalone_version, $.identifier),
            ),
            $._availability_version,
            repeat(seq(",", $._availability_entry)),
            ",",
            star,
            repeat(seq(",", choice($._availability_entry, star))),
          ),
          seq(
            choice(star, special, $._member_name),
            ",",
            repeat(seq($._availability_option, ",")),
            choice(
              $._availability_option,
              seq(status, repeat(seq(",", $._availability_option))),
            ),
          ),
        ),
      );
    },
    _availability_entry: ($) =>
      choice(
        seq(
          alias(
            choice(reserved("availability", $._word), $._supplementary_word),
            $.identifier,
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
    back_deployed_arguments: ($) =>
      attributeArguments(
        $,
        seq(
          $._before_label,
          ":",
          $._member_name,
          choice($.integer_literal, $.floating_point_literal),
          repeat($._attribute_token),
        ),
      ),
    ...abiDeclarations("file"),
    ...abiDeclarations("member"),
    ...abiDeclarations("class"),
    documentation_arguments: ($) =>
      attributeArguments(
        $,
        optional(
          commaList(
            choice(
              alias($.visibility_argument, $.argument),
              alias($.metadata_argument, $.argument),
            ),
          ),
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
    originally_defined_in_arguments: ($) => {
      const wildcard = seq(
        alias("*", $.operator_name),
        optional($._availability_version),
      );
      return attributeArguments(
        $,
        seq(
          alias($.original_module_argument, $.argument),
          ",",
          repeat(seq(wildcard, ",")),
          $.availability_argument,
          repeat(seq(",", choice(wildcard, $.availability_argument))),
        ),
      );
    },
    original_module_argument: ($) =>
      seq(
        field("label", $._module_label),
        ":",
        field("value", alias($._nonempty_static_string, $.string_literal)),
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
    attribute_arguments: ($) =>
      attributeArguments($, optional(commaList($.argument))),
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
    opaque_type: opaqueType,
    ...variants("concrete", typeRules("concrete")),
    ...variants("signature", {
      ...typeRules("signature"),
      opaque_type: opaqueType,
      ...parameterTypes("", "_declared_type", true),
      parameter_annotation: ($) => parameterAnnotation($, true),
      inout_annotation: ($) =>
        seq(
          ":",
          choice(
            field("type", $._grouped_inout),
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
      variadic_annotation: ($) => typeAnnotation($._type),
    }),
    any_type: () => field("name", "Any"),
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
    _array_type_open: () => "[",
    inline_array_expression: ($) =>
      inlineArray($, choice(typeName($), $.inferred_type, $.tuple_type)),
    ...variants("operand", {
      ...baseTypeRules("inferred"),
      _type: ($) =>
        choice(
          $._constraint_type,
          $.attributed_type,
          $.existential_type,
          rename($.optional_box, $.optional_type),
          $.function_type,
          $.pack_type,
          alias($.pack_expansion_type, $.pack_type),
        ),
      attributed_type: ($) => attributedType($, true),
      function_type: ($) => functionType($, $.operand_parameters, $._type),
    }),
    operand_parameters: ($) =>
      seq(
        "(",
        optional(
          commaList(
            choice(
              alias($.operand_parameter, $.tuple_type_element),
              alias($.operand_element, $.tuple_type_element),
            ),
          ),
        ),
        ")",
      ),
    operand_parameter: ($) =>
      seq(optional(seq("_", ":")), field("type", $._operand_type)),
    ...groupedTypes("operand", ($) =>
      choice(
        field("type", rename($.parameter_attributes, $.attributed_type)),
        modifiedParameter($, $._operand_specifiers, $.function_qualified_inout),
      ),
    ),
    function_effects: ($) => effects($.throws_clause),
    throws_clause: ($) => choice("rethrows", $._plain_throws),
    plain_effects: ($) => effects(alias($._plain_throws, $.throws_clause)),
    _plain_throws: ($) =>
      seq("throws", optional(seq(alias($._throws_open, "("), $._type, ")"))),
    _integer_argument: ($) => seq(optional("-"), $.integer_literal),
    generic_parameter_clause: ($) =>
      seq("<", commaList($.generic_parameter), ">"),
    generic_parameter: ($) =>
      seq(
        optional($._attributes),
        optional(choice("each", "let")),
        field("name", choice($._type_word, $._self_name)),
        optional($.type_annotation),
      ),
    generic_where_clause: ($) => seq("where", separated($.generic_requirement)),
    generic_requirement: ($) =>
      choice(
        seq(field("left", $._type), ":", field("right", $._type)),
        seq(
          field("left", $._generic_argument),
          "==",
          field("right", $._generic_argument),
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
    wildcard_pattern: () => prec.dynamic(1, "_"),
    tuple_pattern: ($) => tuplePattern($.tuple_pattern_element),
    tuple_pattern_element: ($) => tuplePatternElement($, $._binding_pattern),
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
          token.immediate("}"),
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
            token.immediate(","),
            space,
            optional(seq(field("maximum", $.regex_decimal_digits), space)),
          ),
          seq(
            token.immediate(","),
            space,
            field("maximum", $.regex_decimal_digits),
            space,
          ),
        ),
      );
    },
    regex_decimal_digits: () => token.immediate(/[0-9]+/),
    _regex_atom: ($) =>
      choice(
        regexCharacter($, $.regex_literal_character),
        alias(token.immediate("."), $.regex_wildcard),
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
          seq(token.immediate("\\M-"), optional(token.immediate("\\C-"))),
        ),
        $.regex_control_character,
      ),
    regex_control_character: ($) =>
      choice(token.immediate(/[\x20-\x2e\x30-\x7e]/), $._regex_control_slash),
    regex_octal_escape: ($) =>
      choice(
        alias($._regex_empty_octal, "\\0"),
        seq(
          alias($._regex_octal, "\\0"),
          field(
            "digits",
            alias(token.immediate(/[0-7]{1,3}/), $.regex_octal_digits),
          ),
        ),
        seq(
          token.immediate("\\o"),
          regexPair(
            token.immediate("{"),
            token.immediate("}"),
            field("digits", $.regex_octal_digits),
          ),
        ),
      ),
    regex_octal_digits: () => token.immediate(/[0-7]+/),
    regex_hex_escape: ($) =>
      choice(
        alias($._regex_bare_hex, "\\x"),
        seq(
          alias($._regex_short_hex, "\\x"),
          field(
            "digits",
            alias(token.immediate(/[a-fA-F0-9]/), $.regex_hexadecimal_digits),
          ),
        ),
        seq(
          alias($._regex_byte_hex, "\\x"),
          field(
            "digits",
            alias(
              token.immediate(/[a-fA-F0-9]{2}/),
              $.regex_hexadecimal_digits,
            ),
          ),
        ),
        seq(
          token.immediate("\\x"),
          regexPair(
            token.immediate("{"),
            token.immediate("}"),
            field("digits", $.regex_hexadecimal_digits),
          ),
        ),
      ),
    regex_unicode_escape: ($) => {
      const space = alias($._regex_escape_space, $.regex_verbose_whitespace);
      const scalar = field("digits", $.regex_hexadecimal_digits);
      return choice(
        seq(
          token.immediate("\\U"),
          field(
            "digits",
            alias(
              token.immediate(/[a-fA-F0-9]{8}/),
              $.regex_hexadecimal_digits,
            ),
          ),
        ),
        seq(
          token.immediate("\\u"),
          choice(
            field(
              "digits",
              alias(
                token.immediate(/[a-fA-F0-9]{4}/),
                $.regex_hexadecimal_digits,
              ),
            ),
            regexPair(
              token.immediate("{"),
              token.immediate("}"),
              optional(space),
              separated(scalar, space),
              optional(space),
            ),
          ),
        ),
      );
    },
    regex_hexadecimal_digits: () => token.immediate(/[a-fA-F0-9]+/),
    regex_named_unicode_escape: ($) =>
      seq(
        token.immediate("\\N"),
        regexPair(
          token.immediate("{"),
          token.immediate("}"),
          optional(
            choice(
              seq(
                token.immediate("U+"),
                field("digits", $.regex_hexadecimal_digits),
              ),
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
        token.immediate(")"),
        token.immediate("?"),
        token.immediate("#"),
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
        regexPair(
          token.immediate("{"),
          token.immediate("}"),
          $._regex_property_contents,
        ),
      ),
    regex_posix_character_property: ($) =>
      seq(
        choice(
          seq(
            field("opening", alias($._regex_posix_open, "[")),
            token.immediate(":"),
          ),
          seq(
            field("opening", alias($._regex_negated_posix_open, "[")),
            token.immediate(":"),
            token.immediate("^"),
          ),
        ),
        $._regex_property_contents,
        token.immediate(":"),
        field("closing", token.immediate("]")),
      ),
    _regex_property_contents: ($) =>
      seq(
        field("name", alias($._regex_property_text, $.regex_property_name)),
        optional(
          seq(
            token.immediate("="),
            field(
              "value",
              alias($._regex_property_text, $.regex_property_value),
            ),
          ),
        ),
      ),
    _regex_sign: () => choice(token.immediate("+"), token.immediate("-")),
    regex_recursion_level: ($) => seq($._regex_sign, $.regex_decimal_digits),
    _regex_number: ($) =>
      seq(optional($._regex_sign), field("group", $.regex_decimal_digits)),
    _regex_reference: ($) =>
      choice(field("name", $.regex_group_name), $._regex_number),
    regex_backreference: ($) =>
      choice(
        seq(
          "\\k",
          regexPair(
            token.immediate("{"),
            token.immediate("}"),
            field("name", $.regex_group_name),
          ),
        ),
        seq(
          "\\g",
          regexPair(
            token.immediate("{"),
            token.immediate("}"),
            $._regex_reference,
          ),
        ),
        ...regexNameDelimiters((open, close) =>
          seq(
            "\\k",
            regexPair(
              token.immediate(open),
              token.immediate(close),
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
          token.immediate("="),
          field("name", $.regex_group_name),
        ),
      ),
    regex_subpattern_call: ($) =>
      choice(
        ...regexNameDelimiters((open, close) =>
          seq(
            "\\g",
            regexPair(
              token.immediate(open),
              token.immediate(close),
              $._regex_reference,
            ),
          ),
        ),
        regexGroup(
          $,
          choice(
            seq(
              choice(
                seq("?", token.immediate("&")),
                seq(alias($._regex_python_prefix, "?P"), token.immediate(">")),
              ),
              field("name", $.regex_group_name),
            ),
            seq("?", token.immediate("R")),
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
        regexPair(
          alias($._regex_implicit_open, "("),
          alias($._regex_group_close, ")"),
          optional($._regex_body),
        ),
        regexGroup($, "?", token.immediate(":"), optional($._regex_body)),
      ),
    regex_branch_reset_group: ($) =>
      regexGroup($, "?", token.immediate("|"), optional($._regex_body)),
    regex_named_capturing_group: ($) => regexCapture($, false),
    regex_balancing_group: ($) => regexCapture($, true),
    regex_scoped_flags_group: ($) =>
      regexGroup(
        $,
        "?",
        $._regex_options,
        token.immediate(":"),
        optional($._regex_body),
      ),
    regex_flag_setting: ($) =>
      regexPair(
        alias($._regex_option_open, "("),
        token.immediate(")"),
        token.immediate("?"),
        optional($._regex_options),
      ),
    _regex_options: ($) =>
      choice(
        seq(token.immediate("^"), optional($._regex_enabled)),
        $._regex_enabled,
        seq(
          optional($._regex_enabled),
          token.immediate("-"),
          optional(
            field(
              "disable",
              alias(token.immediate(/[iJmnsUxwDPSW]+/), $.regex_flag_set),
            ),
          ),
        ),
      ),
    _regex_enabled: ($) =>
      repeat1(
        field("enable", choice($.regex_flag_set, $.regex_text_segment_option)),
      ),
    regex_text_segment_option: () =>
      seq(
        token.immediate("y"),
        regexPair(
          token.immediate("{"),
          token.immediate("}"),
          choice(token.immediate("g"), token.immediate("w")),
        ),
      ),
    regex_character_class: ($) =>
      seq(
        choice(
          field("opening", "["),
          seq(
            field("opening", alias($._regex_negated_open, "[")),
            token.immediate("^"),
          ),
        ),
        repeat($._regex_trivia),
        field("body", $._regex_set),
        repeat($._regex_trivia),
        field("closing", token.immediate("]")),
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
      choice($._regex_class_item, $.regex_class_union),
    regex_class_union: ($) => {
      const dash = alias($._regex_range_dash, $.regex_class_character);
      const afterRange = seq(
        $.regex_class_range,
        repeat($._regex_trivia),
        dash,
      );
      const member = choice($._regex_class_item, afterRange);
      return choice(
        afterRange,
        seq(
          choice(alias($._regex_leading_dash, $.regex_class_character), member),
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
    regex_class_range: ($) => regexClassRange($, $._regex_endpoint),
    regex_conditional_group: ($) =>
      regexGroup(
        $,
        "?",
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
              seq(
                token.immediate(open),
                $._regex_reference,
                token.immediate(close),
              ),
            ),
          ),
        ),
        regexPair(
          alias($._regex_named_condition_open, "("),
          alias($._regex_group_close, ")"),
          field("name", $.regex_group_name),
          level,
        ),
      );
    },
    regex_define_condition: ($) => regexCondition($, token.immediate("DEFINE")),
    regex_recursion_condition: ($) =>
      regexCondition(
        $,
        alias($._regex_recursion, "R"),
        optional(
          choice(
            field("group", $.regex_decimal_digits),
            seq(token.immediate("&"), field("name", $.regex_group_name)),
          ),
        ),
      ),
    regex_version_condition: ($) =>
      regexCondition(
        $,
        token.immediate("VERSION"),
        field("operator", choice(token.immediate("="), token.immediate(">="))),
        field("major", $.regex_decimal_digits),
        token.immediate("."),
        field("minor", $.regex_decimal_digits),
      ),
    regex_absent_function: ($) =>
      regexGroup(
        $,
        "?",
        token.immediate("~"),
        choice(
          optional($._regex_body),
          seq(
            alias($._regex_absent_separator, "|"),
            regexBranches($, "absent", "expression"),
          ),
        ),
      ),
    regex_backtracking_directive: ($) =>
      choice(
        regexGroup(
          $,
          "*",
          optional(field("name", alias($._regex_mark, $.regex_directive_name))),
          token.immediate(":"),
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
            token.immediate("="),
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
            optional(
              choice(
                token.immediate(prec(-1, "X")),
                token.immediate("<"),
                token.immediate(">"),
              ),
            ),
          ),
        ),
      ),
    regex_callout_tag: ($) =>
      regexPair(
        token.immediate("["),
        token.immediate("]"),
        field("name", alias($.regex_group_name, $.regex_callout_tag_name)),
      ),
    regex_callout_arguments: ($) =>
      regexPair(
        token.immediate("{"),
        token.immediate("}"),
        separated($.regex_callout_argument, token.immediate(",")),
      ),
    regex_callout_block: ($) =>
      regexPair(
        token.immediate("{"),
        token.immediate("}"),
        choice(
          $.regex_callout_block,
          alias($._regex_block_text, $.regex_callout_text),
        ),
      ),
    regex_callout_string: ($) =>
      choice(
        ...regexCalloutQuotes.map(([open, name]) =>
          regexPair(
            token.immediate(open),
            token.immediate(open === "{" ? "}" : open),
            optional(alias($[`_regex_${name}_text`], $.regex_callout_text)),
          ),
        ),
      ),

    _word: () =>
      new RegExp(`[${identifierHead}][${identifierCharacters}]*`, "u"),
    _unsafe_keyword: ($) =>
      choice(
        alias($._unsafe_prefix, "unsafe"),
        prec.dynamic(2, alias($._ambiguous_unsafe, "unsafe")),
      ),
    _contextual_name: ($) =>
      choice(
        alias($._ambiguous_unsafe, $.identifier),
        seq(
          alias(
            choice("package", "open", "nonisolated", "unowned"),
            $.identifier,
          ),
          optional($._attached),
        ),
        alias(
          choice(
            ...contextualModifiers,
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
          ),
          $.identifier,
        ),
      ),
    _raw_identifier: ($) =>
      seq(alias($._raw_identifier_open, "`"), $._quoted_name),
    _raw_projection: ($) =>
      seq(alias($._raw_projection_open, "`"), $._quoted_name),
    _quoted_name: ($) =>
      seq(field("text", $.identifier_text), token.immediate("`")),
    identifier_text: () => token.immediate(/[^`]+/),
    _identifier: ($) => choice($._type_word, alias("each", $.identifier)),
    _self_name: ($) => alias(choice("self", "Self"), $.identifier),
    _projection: ($) =>
      choice(
        alias($._raw_projection, $.identifier),
        alias($.projected_name, $.identifier),
      ),
    _shorthand_argument: ($) => alias(/\$[0-9]+/, $.identifier),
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
    _hex_integer: ($) =>
      seq(alias($._hex_prefix, "0x"), digitRuns($, $.hex_digits)),
    binary_digits: () => token.immediate(/[01]+/),
    octal_digits: () => token.immediate(/[0-7]+/),
    decimal_digits: () => token.immediate(/[0-9]+/),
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
