(identifier) @variable

(operator_name) @operator

(module_selector
  name: (identifier) @module)

(type_identifier
  name: (identifier) @type)

[
  (struct_declaration
    name: (identifier) @type.definition)
  (class_declaration
    name: (identifier) @type.definition)
  (enum_declaration
    name: (identifier) @type.definition)
  (actor_declaration
    name: (identifier) @type.definition)
  (protocol_declaration
    name: (identifier) @type.definition)
  (typealias_declaration
    name: (identifier) @type.definition)
  (associatedtype_declaration
    name: (identifier) @type.definition)
  (generic_parameter
    name: (identifier) @type.definition)
]

(function_declaration
  name: [
    (identifier)
    (operator_name)
  ] @function)

(macro_declaration
  name: (identifier) @function.macro)

(macro_expansion
  name: (identifier) @function.macro)

(member_expression
  member: (identifier) @variable.member)

(implicit_member_expression
  member: (identifier) @variable.member)

(attribute
  name: (type_identifier
    name: (identifier) @attribute))

(attribute
  name: (qualified_type
    member: (type_identifier
      name: (identifier) @attribute)))

(_
  function: [
    (identifier) @function.call
    (module_qualified_name
      name: (identifier) @function.call)
    (_
      member: (identifier) @function.method.call)
    (specialized_expression
      base: [
        (identifier) @function.call
        (module_qualified_name
          name: (identifier) @function.call)
        (_
          member: (identifier) @function.method.call)
      ])
  ])

(parameter
  (identifier) @variable.parameter)

(closure_parameter
  (identifier) @variable.parameter)

(closure_signature
  (identifier) @variable.parameter)

(accessor_declaration
  (identifier) @variable.parameter)

(_
  label: (identifier) @label)

(string_interpolation
  (identifier) @label
  ":")

[
  "//"
  "/*"
  "*/"
  "#!"
  (comment_text)
  (regex_comment_content)
] @comment

[
  (regex_count)
  (regex_version)
] @number

(regex_subpattern
  (regex_reference_number) @number)

(regex_backreference
  [
    "\\"
    (regex_reference_number)
  ] @string.special.symbol)

(regex_conditional
  (regex_reference_number) @string.special.symbol)

(regex_backreference
  [
    "\\g"
    "\\k"
    "?P"
  ] @punctuation.special)

(regex_backreference
  "=" @operator)

(regex_subpattern
  [
    "\\g"
    "?"
    "?P"
    "R"
    "&"
  ] @punctuation.special)

(regex_backreference
  [
    "<"
    ">"
    "'"
  ] @punctuation.bracket)

(regex_subpattern
  [
    "<"
    ">"
    "'"
  ] @punctuation.bracket)

(regex_callout
  [
    "?C"
    "?"
    "*"
  ] @punctuation.special)

(regex_directive
  [
    "*"
    "*MARK"
  ] @punctuation.special)

(regex_absent_function
  [
    "?~"
    "?~|"
  ] @punctuation.special)

(regex_absent_function
  "|" @punctuation.delimiter)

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

(string_content) @string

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

((regex_escape
  !digits
  !opening
  !value) @character.special
  (#any-of? @character.special
    "\\d" "\\D" "\\h" "\\H" "\\s" "\\S" "\\v" "\\V" "\\w" "\\W" "\\C" "\\N" "\\O" "\\R" "\\X"))

((regex_escape
  !digits
  !opening
  !value) @string.escape
  (#not-any-of? @string.escape
    "\\d" "\\D" "\\h" "\\H" "\\s" "\\S" "\\v" "\\V" "\\w" "\\W" "\\C" "\\N" "\\O" "\\R" "\\X"))

(regex_escape
  [
    "\\0"
    "\\x"
    "\\u"
    "\\U"
    "\\o"
    "\\N"
    "\\c"
    "U+"
    (regex_character_name)
    (regex_octal_digits)
    (regex_hex_digits)
    (regex_control_character)
  ] @string.escape)

(regex_quote
  [
    "\\Q"
    "\\E"
  ] @punctuation.special)

(regex_character) @string.regexp

(regex_comment
  "#" @comment)

(regex_comment
  "?" @punctuation.special)

(regex_reference_name) @label

(regex_property_name) @character.special

[
  (prefix_operator)
  (infix_operator)
  (postfix_operator)
  (operator_reference)
  (regex_anchor)
  (regex_set_operator)
] @operator

(regex_class_range
  "-" @operator)

(regex_character_class
  "^" @operator)

(regex_quantifier
  [
    "+"
    "*"
    "?"
  ] @operator)

(regex_alternation
  "|" @operator)

(regex_group_specifier
  [
    "?"
    "?P"
  ] @punctuation.special)

(regex_group_specifier
  [
    "<"
    "'"
  ] @punctuation.bracket)

(regex_group_specifier
  name: (regex_reference_name)
  ">" @punctuation.bracket)

(regex_group_specifier
  subtract: (regex_reference_name)
  ">" @punctuation.bracket)

(regex_group_specifier
  [
    "-"
    "^"
    "="
    "!"
    "<="
    "<!"
    "<*"
    "|"
  ] @operator)

(regex_group_specifier
  !name
  !subtract
  ">" @operator)

(regex_group_specifier
  "*" @operator)

(regex_group_specifier
  "*" @punctuation.special
  (regex_group_kind))

(regex_group_kind) @keyword

(regex_option_setting
  "?" @punctuation.special)

(regex_option_setting
  [
    "-"
    "^"
  ] @operator)

(regex_flags) @keyword.modifier

"y" @keyword.modifier

(regex_conditional
  [
    "?"
    "&"
  ] @punctuation.special)

(regex_conditional
  [
    "<"
    ">"
    "'"
  ] @punctuation.bracket)

(regex_conditional
  [
    "|"
    ">="
  ] @operator)

[
  "("
  ")"
  "["
  "]"
  "{"
  "}"
  (regex_group_open)
  (regex_group_close)
] @punctuation.bracket

[
  ","
  "."
  ":"
  "::"
  ";"
] @punctuation.delimiter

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

(version) @number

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
  "repeat"
  "break"
  "continue"
] @keyword.repeat

[
  "return"
  (fallthrough_statement)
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
  "defer"
] @keyword.exception

[
  "async"
  "await"
  "yield"
] @keyword.coroutine

[
  "as"
  "as?"
  "as!"
  "is"
  "operator"
  "precedencegroup"
] @keyword.operator

[
  "#if"
  "#elseif"
  "#else"
  "#endif"
  "#available"
  "#unavailable"
  "#sourceLocation"
] @keyword.directive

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
  "each" @keyword.modifier)

(opaque_type
  "some" @keyword.modifier)

(existential_type
  "any" @keyword.modifier)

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
  ] @keyword.modifier)

(regex_wildcard
  "." @character.special)

(type_identifier
  name: [
    "Any"
    "Self"
  ] @type.builtin)

(regex_property
  [
    "\\p"
    "\\P"
  ] @character.special)

(regex_property
  "=" @punctuation.delimiter)

(regex_property
  "^" @operator)

(generic_parameter_clause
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
        pattern: (identifier) @variable.member))
    (variable_declaration
      (pattern_binding
        pattern: (identifier) @variable.member))
  ])

(enum_case
  name: (identifier) @constant)

(key_path_component
  (identifier) @variable.member)

(postfix_member_suffix
  member: (identifier) @variable.member)

(postfix_member_suffix
  member: (identifier) @function.method.call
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
  (identifier) @label)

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
