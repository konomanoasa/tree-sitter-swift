[
  (identifier
    !text) @variable
  (identifier
    (identifier_text) @variable)
]

(identifier
  "`" @punctuation.delimiter)

(operator_name) @operator

(module_selector
  name: [
    (identifier
      !text) @module
    (identifier
      (identifier_text) @module)
  ])

(import_path
  [
    (identifier
      !text) @module
    (identifier
      (identifier_text) @module)
  ])

(import_declaration
  [
    "func"
    "let"
    "var"
  ]
  path: (import_path
    [
      (identifier
        !text) @variable
      (identifier
        (identifier_text) @variable)
    ] .))

(import_declaration
  [
    "class"
    "enum"
    "protocol"
    "struct"
    "typealias"
  ]
  path: (import_path
    [
      (identifier
        !text) @type
      (identifier
        (identifier_text) @type)
    ] .))

(type_identifier
  name: [
    (identifier
      !text) @type
    (identifier
      (identifier_text) @type)
  ])

(primary_associated_type
  name: [
    (identifier
      !text) @type
    (identifier
      (identifier_text) @type)
  ])

[
  (struct_declaration
    name: [
      (identifier
        !text) @type.definition
      (identifier
        (identifier_text) @type.definition)
    ])
  (class_declaration
    name: [
      (identifier
        !text) @type.definition
      (identifier
        (identifier_text) @type.definition)
    ])
  (enum_declaration
    name: [
      (identifier
        !text) @type.definition
      (identifier
        (identifier_text) @type.definition)
    ])
  (actor_declaration
    name: [
      (identifier
        !text) @type.definition
      (identifier
        (identifier_text) @type.definition)
    ])
  (protocol_declaration
    name: [
      (identifier
        !text) @type.definition
      (identifier
        (identifier_text) @type.definition)
    ])
  (typealias_declaration
    name: [
      (identifier
        !text) @type.definition
      (identifier
        (identifier_text) @type.definition)
    ])
  (associatedtype_declaration
    name: [
      (identifier
        !text) @type.definition
      (identifier
        (identifier_text) @type.definition)
    ])
  (generic_parameter
    name: [
      (identifier
        !text) @type.definition
      (identifier
        (identifier_text) @type.definition)
    ])
]

(function_declaration
  name: [
    (identifier
      !text) @function
    (identifier
      (identifier_text) @function)
  ])

(_
  member: (function_declaration
    name: [
      (identifier
        !text) @function.method
      (identifier
        (identifier_text) @function.method)
    ]))

(macro_declaration
  name: [
    (identifier
      !text) @function.macro
    (identifier
      (identifier_text) @function.macro)
  ])

(macro_expansion
  name: [
    (identifier
      !text) @function.macro
    (identifier
      (identifier_text) @function.macro)
  ])

(member_expression
  member: [
    (identifier
      !text) @variable.member
    (identifier
      (identifier_text) @variable.member)
  ])

(implicit_member_expression
  member: [
    (identifier
      !text) @variable.member
    (identifier
      (identifier_text) @variable.member)
  ])

(compound_name_expression
  base: (_
    member: [
      (identifier
        !text) @function.method
      (identifier
        (identifier_text) @function.method)
    ]))

(attribute
  name: (type_identifier
    name: [
      (identifier
        !text) @attribute
      (identifier
        (identifier_text) @attribute)
    ]))

(attribute
  name: (qualified_type
    member: (type_identifier
      name: [
        (identifier
          !text) @attribute
        (identifier
          (identifier_text) @attribute)
      ])))

(_
  function: [
    [
      (identifier
        !text) @function.call
      (identifier
        (identifier_text) @function.call)
    ]
    (module_qualified_name
      name: [
        (identifier
          !text) @function.call
        (identifier
          (identifier_text) @function.call)
      ])
    (_
      member: [
        (identifier
          !text) @function.method.call
        (identifier
          (identifier_text) @function.method.call)
      ])
    (compound_name_expression
      base: [
        [
          (identifier
            !text) @function.call
          (identifier
            (identifier_text) @function.call)
        ]
        (module_qualified_name
          name: [
            (identifier
              !text) @function.call
            (identifier
              (identifier_text) @function.call)
          ])
        (_
          member: [
            (identifier
              !text) @function.method.call
            (identifier
              (identifier_text) @function.method.call)
          ])
      ])
    (specialized_expression
      base: [
        [
          (identifier
            !text) @function.call
          (identifier
            (identifier_text) @function.call)
        ]
        (module_qualified_name
          name: [
            (identifier
              !text) @function.call
            (identifier
              (identifier_text) @function.call)
          ])
        (_
          member: [
            (identifier
              !text) @function.method.call
            (identifier
              (identifier_text) @function.method.call)
          ])
      ])
  ])

(parameter
  name: [
    (identifier
      !text) @variable.parameter
    (identifier
      (identifier_text) @variable.parameter)
  ])

(parameter
  local_name: [
    (identifier
      !text) @variable.parameter
    (identifier
      (identifier_text) @variable.parameter)
  ])

(closure_parameter
  [
    (identifier
      !text) @variable.parameter
    (identifier
      (identifier_text) @variable.parameter)
  ])

(closure_signature
  [
    (identifier
      !text) @variable.parameter
    (identifier
      (identifier_text) @variable.parameter)
  ])

(accessor_declaration
  [
    (identifier
      !text) @variable.parameter
    (identifier
      (identifier_text) @variable.parameter)
  ])

(_
  label: [
    (identifier
      !text) @label
    (identifier
      (identifier_text) @label)
  ])

(string_interpolation
  [
    (identifier
      !text) @label
    (identifier
      (identifier_text) @label)
  ]
  ":")

(attribute_arguments
  [
    (identifier
      !text) @label
    (identifier
      (identifier_text) @label)
  ]
  .
  ":")

(attribute_group
  [
    (identifier
      !text) @label
    (identifier
      (identifier_text) @label)
  ]
  .
  ":")

[
  "//"
  "/*"
  "*/"
  "#!"
  (comment_text)
  (regex_comment_content)
] @comment

(boolean_literal
  [
    "true"
    "false"
  ] @boolean)

(nil_literal) @constant.builtin

[
  (self_expression
    [
      "self"
      "Self"
    ] @variable.builtin)
  (capture_item
    "self" @variable.builtin)
  (super_expression) @variable.builtin
]

[
  (string_content)
  (regex_callout_text)
  (regex_callout_argument)
  (regex_directive_argument)
] @string

[
  (string_open)
  (string_close)
  (regex_open)
  (regex_close)
] @punctuation.delimiter

[
  (string_escape
    !digits)
  (string_hex_digits)
  (string_unicode_start)
] @string.escape

[
  (prefix_operator)
  (infix_operator)
  (postfix_operator)
  (operator_reference)
] @operator

[
  "("
  ")"
  "["
  "]"
  "{"
  "}"
] @punctuation.bracket

[
  ","
  "."
  ":"
  "::"
  ";"
] @punctuation.delimiter

[
  "@"
  "..."
] @punctuation.special

(macro_expansion
  "#" @punctuation.special)

(key_path_expression
  "\\" @punctuation.special)

(attribute_arguments
  [
    "#"
    "\\"
  ] @punctuation.special)

(attribute_group
  [
    "#"
    "\\"
  ] @punctuation.special)

(integer_literal
  [
    "_"
    "0b"
    "0o"
    "0x"
    (binary_digits)
    (octal_digits)
    (decimal_digits)
    (hex_digits)
  ] @number)

(version
  [
    (decimal_digits)
    "."
  ] @number)

(floating_point_literal
  [
    "_"
    "0x"
    (decimal_digits)
    (hex_digits)
    "."
  ] @number.float)

(exponent_part
  [
    "_"
    "e"
    "E"
    "p"
    "P"
    "+"
    "-"
    (decimal_digits)
  ] @number.float)

[
  "="
  "->"
] @operator

(availability_condition
  "*" @operator)

(composition_type
  "&" @operator)

(suppressed_type
  "~" @operator)

(optional_type
  "?" @operator)

(implicitly_unwrapped_type
  "!" @operator)

(optional_pattern
  "?" @operator)

(initializer_declaration
  [
    "?"
    "!"
  ] @operator)

(generic_requirement
  [
    "=="
    "-"
  ] @operator)

(generic_argument_clause
  "-" @operator)

(inline_array_type
  "-" @operator)

(inline_array_expression
  "-" @operator)

(conditional_expression
  "?" @operator)

(key_path_component
  [
    "?"
    "!"
  ] @operator)

[
  "let"
  "var"
  "in"
  "where"
  "case"
  "break"
  "continue"
  "defer"
  "operator"
  "precedencegroup"
  (fallthrough_statement)
] @keyword

[
  "func"
  "init"
  "deinit"
  "subscript"
  "macro"
] @keyword.function

(accessor_declaration
  [
    "get"
    "set"
    "borrow"
    "mutate"
    "_read"
    "_modify"
    "unsafeAddress"
    "unsafeMutableAddress"
    "willSet"
    "didSet"
  ] @keyword.function)

(accessor_declaration
  [
    "mutating"
    "nonmutating"
    "consuming"
    "borrowing"
    "__consuming"
    "yielding"
  ] @keyword.modifier)

[
  "enum"
  "struct"
  "class"
  "actor"
  "protocol"
  "extension"
  "typealias"
  "associatedtype"
] @keyword.type

[
  "if"
  "else"
  "guard"
  "switch"
  "default"
] @keyword.conditional

[
  (case_condition
    "case" @keyword.conditional)
  (switch_case
    "case" @keyword.conditional)
]

(switch_case
  "unknown" @attribute)

[
  "for"
  "while"
] @keyword.repeat

(repeat_while_statement
  "repeat" @keyword.repeat)

(for_statement
  "in" @keyword.repeat)

[
  "return"
  "yield"
] @keyword.return

[
  "throw"
  "throws"
  "rethrows"
  "try"
  "try?"
  "try!"
  "do"
  "catch"
] @keyword.exception

[
  "async"
  "await"
] @keyword.coroutine

[
  "as"
  "as?"
  "as!"
  "is"
] @keyword.operator

(ownership_expression
  [
    "consume"
    "copy"
  ] @keyword.operator)

(precedencegroup_attribute
  [
    "assignment"
    "associativity"
    "higherThan"
    "lowerThan"
  ] @keyword)

(precedencegroup_attribute
  [
    "left"
    "right"
    "none"
  ] @constant.builtin)

[
  "#if"
  "#elseif"
  "#else"
  "#endif"
  "#available"
  "#unavailable"
  "#sourceLocation"
] @keyword.directive

(source_location_directive
  [
    "file"
    "line"
  ] @label)

"import" @keyword.import

(unsafe_expression
  "unsafe" @keyword.modifier)

(for_statement
  "unsafe" @keyword.modifier)

(operator_declaration
  [
    "prefix"
    "infix"
    "postfix"
  ] @keyword.modifier)

(capture_item
  [
    "weak"
    "unowned"
    "safe"
    "unsafe"
  ] @keyword.modifier)

(generic_parameter
  "each" @keyword.modifier)

(pack_type
  [
    "each"
    "repeat"
  ] @keyword.modifier)

(ownership_expression
  [
    "each"
    "repeat"
  ] @keyword.modifier)

(opaque_type
  "some" @keyword.modifier)

(existential_type
  "any" @keyword.modifier)

(value_binding_pattern
  "borrowing" @keyword.modifier)

(attributed_type
  [
    "_const"
    "inout"
    "borrowing"
    "consuming"
    "__owned"
    "__shared"
    "sending"
    "isolated"
    "nonisolated"
    "nonsending"
  ] @keyword.modifier)

(declaration_modifier
  [
    "_const"
    "private"
    "fileprivate"
    "internal"
    "package"
    "public"
    "open"
    "set"
    "final"
    "static"
    "class"
    "override"
    "required"
    "convenience"
    "dynamic"
    "optional"
    "mutating"
    "nonmutating"
    "lazy"
    "weak"
    "unowned"
    "safe"
    "unsafe"
    "indirect"
    "prefix"
    "infix"
    "postfix"
    "distributed"
    "nonisolated"
    "nonsending"
    "isolated"
    "borrowing"
    "consuming"
    "__consuming"
    "_compilerInitialized"
    "_local"
  ] @keyword.modifier)

(type_identifier
  name: [
    "Any"
    "Self"
  ] @type.builtin)

(metatype_type
  [
    "Type"
    "Protocol"
  ] @type.builtin)

(generic_parameter_clause
  [
    "<"
    ">"
  ] @punctuation.bracket)

(primary_associated_type_list
  [
    "<"
    ">"
  ] @punctuation.bracket)

(generic_argument_clause
  [
    "<"
    ">"
  ] @punctuation.bracket)

(_
  member: [
    (constant_declaration
      (pattern_binding
        pattern: [
          (identifier
            !text) @variable.member
          (identifier
            (identifier_text) @variable.member)
        ]))
    (variable_declaration
      (pattern_binding
        pattern: [
          (identifier
            !text) @variable.member
          (identifier
            (identifier_text) @variable.member)
        ]))
  ])

(enum_case
  name: [
    (identifier
      !text) @constant
    (identifier
      (identifier_text) @constant)
  ])

(enum_case_pattern
  name: [
    (identifier
      !text) @constant
    (identifier
      (identifier_text) @constant)
  ])

(key_path_component
  [
    (identifier
      !text) @variable.member
    (identifier
      (identifier_text) @variable.member)
  ])

(postfix_member_suffix
  member: [
    (identifier
      !text) @variable.member
    (identifier
      (identifier_text) @variable.member)
  ])

(postfix_member_suffix
  member: [
    (identifier
      !text) @function.method.call
    (identifier
      (identifier_text) @function.method.call)
  ]
  .
  [
    (generic_argument_clause)
    (line_comment)
    (block_comment)
  ]*
  .
  [
    (argument_clause)
    (closure_expression)
  ])

(argument_label
  [
    (identifier
      !text) @label
    (identifier
      (identifier_text) @label)
  ])

(discard_statement
  "discard" @keyword)

(inline_array_expression
  "of" @keyword)

(inline_array_type
  "of" @keyword)

(string_escape
  [
    "{"
    "}"
  ] @string.escape)

(interpolation_open
  [
    (interpolation_prefix)
    "("
  ] @punctuation.special)

(interpolation_close) @punctuation.special

[
  (regex_literal_character)
  (regex_class_character)
] @string.regexp

[
  (regex_wildcard)
  (regex_character_class_escape)
  (regex_property_name)
  (regex_property_value)
  "\\p"
  "\\P"
] @character.special

[
  (regex_literal_escape)
  (regex_control_escape)
  (regex_backspace_escape)
  (regex_control_character)
  (regex_unicode_character_name)
  (regex_octal_digits)
  (regex_hexadecimal_digits)
  "\\c"
  "\\C-"
  "\\M-"
  "\\0"
  "\\o"
  "\\x"
  "\\u"
  "\\U"
  "\\N"
  "U+"
] @string.escape

[
  (regex_group_name)
  (regex_callout_name)
  (regex_callout_tag_name)
] @label

[
  (regex_option_name)
  (regex_flag_set)
] @keyword.modifier

(regex_text_segment_option
  [
    "y"
    "g"
    "w"
  ] @keyword.modifier)

[
  (regex_directive_name)
  "R"
  "DEFINE"
  "VERSION"
  "atomic"
  "pla"
  "positive_lookahead"
  "nla"
  "negative_lookahead"
  "plb"
  "positive_lookbehind"
  "nlb"
  "negative_lookbehind"
  "napla"
  "non_atomic_positive_lookahead"
  "naplb"
  "non_atomic_positive_lookbehind"
  "sr"
  "script_run"
  "asr"
  "atomic_script_run"
] @keyword

[
  (regex_anchor) @operator
  (regex_match_reset) @operator
  (regex_alternation
    "|" @operator)
  (regex_character_class
    "^" @operator)
  (regex_posix_character_property
    "^" @operator)
  (regex_class_range
    operator: "-" @operator)
  (regex_class_intersection
    operator: "&&" @operator)
  (regex_class_subtraction
    operator: "--" @operator)
  (regex_class_symmetric_difference
    operator: "~~" @operator)
  (regex_quant_amount
    operator: [
      "*"
      "+"
      "?"
    ] @operator)
  (regex_quantifier
    modifier: [
      "+"
      "?"
    ] @operator)
  (regex_flag_setting
    [
      "^"
      "-"
    ] @operator)
  (regex_scoped_flags_group
    [
      "^"
      "-"
    ] @operator)
  (regex_balancing_group
    "-" @operator)
  (regex_branch_reset_group
    "|" @operator)
  (regex_atomic_group
    ">" @operator)
  (regex_negative_lookahead_assertion
    "!" @operator)
  (regex_positive_lookbehind_assertion
    "<=" @operator)
  (regex_negative_lookbehind_assertion
    "<!" @operator)
  (regex_non_atomic_positive_lookahead_assertion
    "?"
    "*" @operator)
  (regex_non_atomic_positive_lookbehind_assertion
    "<*" @operator)
  (regex_conditional_group
    "|" @operator)
  (regex_version_condition
    ">=" @operator)
  (regex_reference_condition
    [
      "+"
      "-"
    ] @operator)
  (regex_backreference
    [
      "+"
      "-"
    ] @operator)
  (regex_subpattern_call
    [
      "+"
      "-"
    ] @operator)
  (regex_recursion_condition
    "&" @operator)
  (regex_subpattern_call
    "&" @operator)
  (regex_subpattern_call
    "?P"
    ">" @operator)
  (regex_recursion_level
    [
      "+"
      "-"
    ] @operator)
  (regex_callout
    [
      "X"
      "<"
      ">"
    ] @operator)
]

[
  (regex_quant_range
    (regex_decimal_digits) @number)
  (regex_global_option
    (regex_decimal_digits) @number)
  (regex_callout
    (regex_decimal_digits) @number)
  (regex_version_condition
    (regex_decimal_digits) @number)
  (regex_recursion_level
    (regex_decimal_digits) @number)
]

[
  (regex_backreference
    [
      "\\"
      (regex_decimal_digits)
    ] @string.special.symbol)
  (regex_subpattern_call
    (regex_decimal_digits) @string.special.symbol)
  (regex_reference_condition
    (regex_decimal_digits) @string.special.symbol)
  (regex_recursion_condition
    (regex_decimal_digits) @string.special.symbol)
]

[
  (regex_named_capturing_group
    [
      "<"
      ">"
      "'"
    ] @punctuation.bracket)
  (regex_balancing_group
    [
      "<"
      ">"
      "'"
    ] @punctuation.bracket)
  (regex_reference_condition
    [
      "<"
      ">"
      "'"
    ] @punctuation.bracket)
  (regex_backreference
    [
      "<"
      ">"
      "'"
    ] @punctuation.bracket)
  (regex_subpattern_call
    opening: [
      "<"
      "'"
    ] @punctuation.bracket)
  (regex_subpattern_call
    closing: [
      ">"
      "'"
    ] @punctuation.bracket)
  (regex_callout_string
    [
      "'"
      "\""
      "`"
      "^"
      "%"
      "#"
      "$"
    ] @punctuation.bracket)
]

[
  (regex_quote_start)
  (regex_quote_end)
  "\\g"
  "\\k"
  "?P"
  "?C"
] @punctuation.special

[
  (regex_non_capturing_group
    "?" @punctuation.special)
  (regex_named_capturing_group
    "?" @punctuation.special)
  (regex_balancing_group
    "?" @punctuation.special)
  (regex_branch_reset_group
    "?" @punctuation.special)
  (regex_atomic_group
    [
      "?"
      "*"
    ] @punctuation.special)
  (regex_positive_lookahead_assertion
    [
      "?"
      "*"
    ] @punctuation.special)
  (regex_negative_lookahead_assertion
    [
      "?"
      "*"
    ] @punctuation.special)
  (regex_positive_lookbehind_assertion
    [
      "?"
      "*"
    ] @punctuation.special)
  (regex_negative_lookbehind_assertion
    [
      "?"
      "*"
    ] @punctuation.special)
  (regex_non_atomic_positive_lookahead_assertion
    "?" @punctuation.special)
  (regex_non_atomic_positive_lookahead_assertion
    "*" @punctuation.special
    [
      "napla"
      "non_atomic_positive_lookahead"
    ])
  (regex_non_atomic_positive_lookbehind_assertion
    [
      "?"
      "*"
    ] @punctuation.special)
  (regex_script_run_group
    "*" @punctuation.special)
  (regex_atomic_script_run_group
    "*" @punctuation.special)
  (regex_scoped_flags_group
    "?" @punctuation.special)
  (regex_flag_setting
    "?" @punctuation.special)
  (regex_comment_group
    "?" @punctuation.special)
  (regex_conditional_group
    "?" @punctuation.special)
  (regex_subpattern_call
    "?" @punctuation.special)
  (regex_callout
    [
      "?"
      "*"
    ] @punctuation.special)
  (regex_global_option
    "*" @punctuation.special)
  (regex_backtracking_directive
    "*" @punctuation.special)
  (regex_absent_function
    [
      "?"
      "~"
      "|"
    ] @punctuation.special)
]

[
  (regex_absent_function
    "|"
    "|" @punctuation.delimiter)
  (regex_global_option
    "=" @punctuation.delimiter)
  (regex_posix_character_property
    "=" @punctuation.delimiter)
  (regex_character_property
    "=" @punctuation.delimiter)
]

[
  (regex_comment_group
    "#" @comment)
  (regex_verbose_comment
    "#" @comment)
]
