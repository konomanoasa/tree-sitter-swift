import assert from "node:assert/strict";
import { test } from "node:test";
import { assertStatements, createParser } from "./support/parser.js";

test("Each signed integer occupies one field and keeps its sign separate from the literal", () => {
  const parser = createParser();
  for (const { source, type, expected } of [
    {
      source: "typealias A = [-4 of - 1]",
      type: "inline_array_type",
      expected: [
        ["count", "-4", "4"],
        ["element", "- 1", "1"],
      ],
    },
    {
      source: "let a = [-0x2 of -/*gap*/5]",
      type: "inline_array_expression",
      expected: [
        ["count", "-0x2", "0x2"],
        ["element", "-/*gap*/5", "5"],
      ],
    },
    {
      source: "extension A where -3 == - 0b10 {}",
      type: "generic_requirement",
      expected: [
        ["left", "-3", "3"],
        ["right", "- 0b10", "0b10"],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [owner] = root.descendantsOfType(type);
    for (const [field, text, digits] of expected) {
      const value = owner.childForFieldName(field);
      assert.equal(value?.type, "prefix_expression", source);
      assert.equal(value.text, text, source);
      assert.equal(owner.childrenForFieldName(field).length, 1, source);
      const sign = value.childForFieldName("operator");
      const number = value.childForFieldName("operand");
      assert.equal(sign?.type, "prefix_operator", source);
      assert.equal(sign.text, "-", source);
      assert.equal(number?.type, "integer_literal", source);
      assert.equal(number.text, digits, source);
    }
  }
});

test("A macro owns its name and arguments while each trailing closure has its own parent", () => {
  const source = "#m { a }\n#m(x) { b }\n#m\n{ c } d: { e }";
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  const calls = root.descendantsOfType("trailing_closure_call");
  assert.deepEqual(
    calls.map((call) => {
      const macro = call.childForFieldName("function");
      assert.equal(call.childForFieldName("name"), null);
      assert.equal(call.childForFieldName("arguments"), null);
      return [
        macro?.childForFieldName("name")?.text,
        macro?.childForFieldName("arguments")?.text,
        call.childForFieldName("closure")?.text,
      ];
    }),
    [
      ["m", undefined, "{ a }"],
      ["m", "(x)", "{ b }"],
      ["m", undefined, "{ c }"],
    ],
  );
  const [labeled] = root.descendantsOfType("labeled_closure");
  assert.equal(labeled.childForFieldName("closure")?.text, "{ e }");
});

test("An associated value starts at its label or type after a line break, space or comment", () => {
  const source = "enum E { case a(\n_ b: Int, C, /* d */ e: F) }";
  const root = createParser().parse(source).rootNode;
  assert.deepEqual(
    root.descendantsOfType("tuple_type_element").map((node) => node.text),
    ["_ b: Int", "C", "e: F"],
  );
});

test("A repeated modifier list stays in one declaration and leaves the next one intact", () => {
  const parser = createParser();
  for (const { source, type, words } of [
    {
      source: "final\nfinal class C {}",
      type: "class_declaration",
      words: ["final", "final"],
    },
    {
      source: "public private var x: T",
      type: "variable_declaration",
      words: ["public", "private"],
    },
    {
      source: `${"public ".repeat(48)}struct S {}`,
      type: "struct_declaration",
      words: Array(48).fill("public"),
    },
  ]) {
    const root = parser.parse(`${source}\nlet intact = 123\n`).rootNode;
    assert.equal(root.hasError, false, source);
    assert.equal(root.namedChildCount, 2);
    const [declaration, next] = root.namedChildren;
    assert.equal(declaration.type, type);
    assert.equal(declaration.text, source);
    assert.deepEqual(
      declaration
        .descendantsOfType("declaration_modifier")
        .map((node) => node.text),
      words,
    );
    assert.equal(next.text, "let intact = 123");
  }
});

test("A cast of a prefix ampersand is a pattern unless an operator follows its type", () => {
  const parser = createParser();
  for (const operand of ["&a", "unsafe &a"]) {
    const source = `if case ${operand} as T = b {}`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [pattern] = root.descendantsOfType("type_casting_pattern");
    assert.equal(pattern.firstNamedChild?.text, operand);
    assert.equal(pattern.lastNamedChild?.text, "T");
    const [address] = pattern.descendantsOfType("prefix_expression");
    assert.equal(address.childForFieldName("operator")?.text, "&");
    assert.equal(address.childForFieldName("operand")?.text, "a");
  }
  for (const operand of ["&a", "unsafe &a"]) {
    const source = `if case ${operand} as T + b = c {}`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [condition] = root.descendantsOfType("case_condition");
    const pattern = condition.childForFieldName("pattern");
    assert.equal(pattern?.type, "infix_expression", source);
    assert.deepEqual(
      pattern.childrenForFieldName("operand").map((node) => node.text),
      [operand, "T", "b"],
    );
  }
});

test("A regex quantifier applies to one extended grapheme cluster in the original source", () => {
  const parser = createParser();
  const clusters = [
    "e\u0301",
    "👩🏽‍💻",
    "🇯🇵",
    "🇨🇦",
    "🇩",
    "각",
    "ᅠ",
    "a\u200d",
    "🦊",
    "\u0600b",
    "क्ष",
    "क\u093e",
    "c\u{e0100}",
  ];
  const characters = clusters.join("");
  const root = parser.parse(
    `#/${characters}+[${characters}]\\Q${characters}\\E/#`,
  ).rootNode;
  assert.equal(root.hasError, false);
  const [repetition] = root.descendantsOfType("regex_repetition");
  assert.equal(repetition.childForFieldName("operand")?.text, "c\u{e0100}");
  assert.deepEqual(
    root.descendantsOfType("regex_literal_character").map((n) => n.text),
    [...clusters, ...clusters],
  );
  assert.deepEqual(
    root.descendantsOfType("regex_class_character").map((n) => n.text),
    clusters,
  );
});

test("A quantifier before C or P does not start a callout or a named group", () => {
  const root = createParser().parse("#/a?P(b)*?C(?C)/#").rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(root.descendantsOfType("regex_repetition").map(leaves), [
    ["a", "?"],
    ["(", "b", ")", "*", "?"],
  ]);
  assert.deepEqual(root.descendantsOfType("regex_callout").map(leaves), [
    ["(", "?C", ")"],
  ]);
});

test("Count whitespace includes a space's combining marks and ends at a digit", () => {
  const root = createParser().parse("#/a{ \u03011\u200e,\u200f2}/#").rootNode;
  assert.equal(root.hasError, false);
  const [range] = root.descendantsOfType("regex_quant_range");
  assert.deepEqual(leaves(range), [
    " \u0301",
    "1",
    "\u200e",
    ",",
    "\u200f",
    "2",
  ]);
});

test("A mark following a control starts a new regex character even after a named capture", () => {
  const root = createParser().parse(
    "#/\r\n\u0301(?<x>z)\r\n\u0301(?(x)a)\n/#",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root.descendantsOfType("regex_literal_character").map((n) => n.text),
    ["\u0301", "z", "\u0301", "a"],
  );
  assert.equal(
    root.descendantsOfType("regex_reference_condition")[0].text,
    "(x)",
  );
});

test("Escaped slashes inside a regex quote or payload cannot close the enclosing Swift literal", () => {
  const parser = createParser();
  for (const { source, type, expected } of [
    {
      source: "#/\\Qa\\/#b\\E/#",
      type: "regex_quoted_sequence",
      expected: ["\\Q", "a", "\\", "/", "#", "b", "\\E"],
    },
    {
      source: "#/\\Q\\\\/#",
      type: "regex_quoted_sequence",
      expected: ["\\Q", "\\", "\\"],
    },
    {
      source: "##/\\Qx/#y\\E/##",
      type: "regex_quoted_sequence",
      expected: ["\\Q", "x", "/", "#", "y", "\\E"],
    },
    {
      source: "##/\\Q\u0600/#y\\E/##",
      type: "regex_quoted_sequence",
      expected: ["\\Q", "\u0600/", "#", "y", "\\E"],
    },
    {
      source: "##/[\u0600/#]/##",
      type: "regex_class_union",
      expected: ["\u0600/", "#"],
    },
    {
      source: "#/\\Q\u0600\\/#b\\E/#",
      type: "regex_quoted_sequence",
      expected: ["\\Q", "\u0600\\", "/", "#", "b", "\\E"],
    },
    { source: "##/(?C#x/#)/##", type: "regex_callout_text", expected: ["x/"] },
    {
      source: "#/(?C'a\\/#b')/#",
      type: "regex_callout_text",
      expected: ["a\\/#b"],
    },
    {
      source: "#/(?#a\\/#b)/#",
      type: "regex_comment_content",
      expected: ["a\\/#b"],
    },
    {
      source: "#/(?x)#a\\/#b/#",
      type: "regex_comment_content",
      expected: ["a\\/#b"],
    },
    {
      source: "#/\\N{a\\/#b}/#",
      type: "regex_unicode_character_name",
      expected: ["a\\/#b"],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(leaves(root.descendantsOfType(type)[0]), expected, source);
  }
});

test("Regex backslashes keep their escapes, literal text and closing delimiter apart", () => {
  const parser = createParser();
  for (const [source, ...expected] of [
    ["/\\Q\\\\E/", "\\Q", "\\", "\\E"],
    ["#/\\Q\\\\\\E/#", "\\Q", "\\", "\\", "\\E"],
    ["#/\\c\\\\)/#", "\\c", "\\", "\\)"],
    ["#/\\c\\C-a/#", "\\c", "\\", "C", "-", "a"],
    ["#/\\M-\\C-a/#", "\\M-", "\\C-", "a"],
    ["#/\\ \u0301\\\0/#", "\\ \u0301", "\\\0"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      leaves(root.descendantsOfType("regex_pattern")[0]),
      expected,
      source,
    );
  }
});

test("A mark cannot extend the delimiter that opens a regex payload", () => {
  const parser = createParser();
  for (const pattern of [
    "\\p{\u0301L}",
    "\\N{\u0301}",
    "[:\u0301alpha:]",
    "(*:\u0301a)",
    "(?C'\u0301a')",
    "(?{\u0301a})",
  ]) {
    const root = parser.parse(`#/${pattern}/#`).rootNode;
    assert.equal(root.hasError, true, pattern);
  }
});

test("Joined delimiters remain part of their regex payload", () => {
  const parser = createParser();
  for (const [pattern, type, text] of [
    ["\\p{a=\u0301b}", "regex_property_name", "a=\u0301b"],
    ["\\N{U+\u0301a}", "regex_unicode_character_name", "U+\u0301a"],
    ["\\N{a\u0600}b}", "regex_unicode_character_name", "a\u0600}b"],
    ["(?#a)\u0301b)", "regex_comment_content", "a)\u0301b"],
    ["(*F:a)\u0301b)", "regex_directive_argument", "a)\u0301b"],
    ["(?C'a'\u0301b')", "regex_callout_text", "a'\u0301b"],
    ["(*run{a,\u0301b})", "regex_callout_argument", "a,\u0301b"],
    ["(?{{a{b}})", "regex_callout_text", "a{b"],
  ]) {
    const root = parser.parse(`#/${pattern}/#`).rootNode;
    assert.equal(root.hasError, false, pattern);
    assert.deepEqual(
      root.descendantsOfType(type).map((node) => node.text),
      [text],
      pattern,
    );
  }
});

test("Set operators associate to the left below union and range", () => {
  const root = createParser().parse("#/[a-bc~~d&&e--f]/#").rootNode;
  assert.equal(root.hasError, false);
  let set = root
    .descendantsOfType("regex_character_class")[0]
    .childForFieldName("body");
  for (const [type, operator, right] of [
    ["regex_class_subtraction", "--", "f"],
    ["regex_class_intersection", "&&", "e"],
    ["regex_class_symmetric_difference", "~~", "d"],
  ]) {
    assert.equal(set?.type, type);
    assert.equal(set.childForFieldName("operator")?.text, operator);
    assert.equal(set.childForFieldName("right")?.text, right);
    set = set.childForFieldName("left");
  }
  assert.equal(set?.type, "regex_class_union");
  assert.deepEqual(
    set.namedChildren.map((node) => [node.type, node.text]),
    [
      ["regex_class_range", "a-b"],
      ["regex_class_character", "c"],
    ],
  );
});

test("regex names, modifiers, quoted characters, comments and scalar arguments retain exact leaf boundaries", () => {
  const parser = createParser();
  for (const { source, expected } of [
    {
      source: String.raw`#/(?<word>ab)\k<word>/#`,
      expected: [
        "#/",
        "(",
        "?",
        "<",
        "word",
        ">",
        "a",
        "b",
        ")",
        "\\k",
        "<",
        "word",
        ">",
        "/#",
      ],
    },
    {
      source: "#/(*UTF)(*LIMIT_DEPTH=123)(*PRUNE:a)(*MARK:b)/#",
      expected: [
        "#/",
        "(",
        "*",
        "UTF",
        ")",
        "(",
        "*",
        "LIMIT_DEPTH",
        "=",
        "123",
        ")",
        "(",
        "*",
        "PRUNE",
        ":",
        "a",
        ")",
        "(",
        "*",
        "MARK",
        ":",
        "b",
        ")",
        "/#",
      ],
    },
    {
      source: "#/(?C'a/b')(?~|x|y)(?(VERSION>=12.3)a|b)/#",
      expected: [
        "#/",
        "(",
        "?C",
        "'",
        "a/b",
        "'",
        ")",
        "(",
        "?",
        "~",
        "|",
        "x",
        "|",
        "y",
        ")",
        "(",
        "?",
        "(",
        "VERSION",
        ">=",
        "12",
        ".",
        "3",
        ")",
        "a",
        "|",
        "b",
        ")",
        "/#",
      ],
    },
    {
      source: "#/\\g{-12}\\k<word-1>(?+12)\\01234\\c\\M-a\\M-\\C-a/#",
      expected: [
        "#/",
        "\\g",
        "{",
        "-",
        "12",
        "}",
        "\\k",
        "<",
        "word",
        "-",
        "1",
        ">",
        "(",
        "?",
        "+",
        "12",
        ")",
        "\\0",
        "123",
        "4",
        "\\c",
        "\\",
        "M",
        "-",
        "a",
        "\\M-",
        "\\C-",
        "a",
        "/#",
      ],
    },
    {
      source: "#/\\x41\u0301+\\Q+\u0301\\E\u0301/#",
      expected: [
        "#/",
        "\\x",
        "4",
        "1\u0301",
        "+",
        "\\Q",
        "+\u0301",
        "\\",
        "E\u0301",
        "/#",
      ],
    },
    {
      source: "#/(?im-s:(?<=ab)(?:c))/#",
      expected: [
        "#/",
        "(",
        "?",
        "im",
        "-",
        "s",
        ":",
        "(",
        "?",
        "<=",
        "a",
        "b",
        ")",
        "(",
        "?",
        ":",
        "c",
        ")",
        ")",
        "/#",
      ],
    },
    {
      source: String.raw`#/\Qab\E(?#abc)[[:alpha:]]\p{Script=Greek}/#`,
      expected: [
        "#/",
        "\\Q",
        "a",
        "b",
        "\\E",
        "(",
        "?",
        "#",
        "abc",
        ")",
        "[",
        "[",
        ":",
        "alpha",
        ":",
        "]",
        "]",
        "\\p",
        "{",
        "Script",
        "=",
        "Greek",
        "}",
        "/#",
      ],
    },
    {
      source: String.raw`#/\x41\u0041\u{41}\cZ/#`,
      expected: [
        "#/",
        "\\x",
        "41",
        "\\u",
        "0041",
        "\\u",
        "{",
        "41",
        "}",
        "\\c",
        "Z",
        "/#",
      ],
    },
    {
      source: String.raw`"\u{41}"`,
      expected: ['"', "\\u", "{", "41", "}", '"'],
    },
    {
      source: String.raw`#"a\qz\#u{41}\#(x)"#`,
      expected: [
        '#"',
        "a\\qz",
        "\\#u",
        "{",
        "41",
        "}",
        "\\#",
        "(",
        "x",
        ")",
        '"#',
      ],
    },
    {
      source: "##/\\Q/#a\\E/##",
      expected: ["##/", "\\Q", "/", "#", "a", "\\E", "/##"],
    },
    {
      source: '#"""\na"b""c""""d\n"""#',
      expected: ['#"""', '\na"b""c""""d\n', '"""#'],
    },
    { source: "/❤️+/", expected: ["/", "❤️", "+", "/"] },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(leaves(root), expected, source);
  }
});

test("each underscore has its own range in every numeric component", () => {
  const source =
    "[0b10__01_, 0o7_0, 123__4.5_60e-1__23_, 0x1.fa_cep2_0, 0x1.face]";
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  const literals = root.descendantsOfType([
    "integer_literal",
    "floating_point_literal",
  ]);
  assert.deepEqual(
    literals.map((n) =>
      n.children.flatMap((c) =>
        c.childCount ? c.children.map((x) => x.text) : [c.text],
      ),
    ),
    [
      ["0b", "10", "_", "_", "01", "_"],
      ["0o", "7", "_", "0"],
      [
        "123",
        "_",
        "_",
        "4",
        ".",
        "5",
        "_",
        "60",
        "e",
        "-",
        "1",
        "_",
        "_",
        "23",
        "_",
      ],
      ["0x", "1", ".", "fa", "_", "ce", "p", "2", "_", "0"],
      ["0x", "1"],
    ],
  );
});

test("shebang and line comments stop before CR, CRLF or LF and block comments nest", () => {
  const root = createParser().parse(
    "#!swift\r// abc\r\n/*a/*b*/c*/\n/**/ //",
  ).rootNode;
  assert.equal(root.hasError, false);
  const comments = root.descendantsOfType([
    "shebang",
    "line_comment",
    "block_comment",
    "nested_block_comment",
  ]);
  assert.deepEqual(
    comments.map((n) => n.children.map((c) => c.text)),
    [
      ["#!", "swift"],
      ["//", " abc"],
      ["/*", "a", "/*b*/", "c", "*/"],
      ["/*", "b", "*/"],
      ["/*", "*/"],
      ["//"],
    ],
  );
});

function leaves(n) {
  return n.childCount ? n.children.flatMap(leaves) : [n.text];
}

test("backticks delimit identifier text and dollar names stay whole", () => {
  const root = createParser().parse(
    "let `any`: `Type` = `two words`\nlet `//a` = `/*b*/ c`\nlet f = { $0 + 1 }\nlet x = $label\n",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(root.descendantsOfType("identifier").map(leaves), [
    ["`", "any", "`"],
    ["`", "Type", "`"],
    ["`", "two words", "`"],
    ["`", "//a", "`"],
    ["`", "/*b*/ c", "`"],
    ["f"],
    ["$0"],
    ["x"],
    ["$label"],
  ]);
});

test("a quoted word at a fixed position keeps its kind between separate backticks", () => {
  const parser = createParser();
  for (const [source, ...words] of [
    ["unowned(`safe`) let a = b", "safe"],
    ["let f = { [unowned(`unsafe`) a] in a }", "unsafe"],
    ["nonisolated(`unsafe`) var a = 1", "unsafe"],
    ["nonisolated(`nonsending`) func f() async {}", "nonsending"],
    [
      "precedencegroup P { `higherThan`: A `associativity`: `left` }",
      "higherThan",
      "associativity",
      "left",
    ],
    ['#sourceLocation(`file`: "x", `line`: 1)\n', "file", "line"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    for (const word of words) {
      const [node] = root.descendantsOfType(word);
      assert.deepEqual(
        [node?.previousSibling?.type, node?.text, node?.nextSibling?.type],
        ["`", word, "`"],
        source,
      );
    }
  }
  for (const invalid of [
    "private(`set`) var a = 1",
    "nonisolated(` unsafe`) var a = 1",
    "precedencegroup P { assignment: `true` }",
  ]) {
    assert.equal(parser.parse(invalid).rootNode.hasError, true, invalid);
  }
});

test("repeated declaration attributes and documentation labels retain source order", () => {
  const root = createParser().parse(
    "@abi(func f()) @_documentation() @abi(func h()) @_documentation(metadata: A, visibility: public, metadata: B, visibility: private,) func g() {}",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root
      .descendantsOfType("attribute")
      .map((node) => node.childForFieldName("name")?.text),
    ["abi", "_documentation", "abi", "_documentation"],
  );
  assert.deepEqual(
    root
      .descendantsOfType("argument")
      .map((node) => [
        node.childForFieldName("label")?.text,
        node.childForFieldName("value")?.text,
      ]),
    [
      ["metadata", "A"],
      ["visibility", "public"],
      ["metadata", "B"],
      ["visibility", "private"],
    ],
  );
});

test("repeated precedence group attributes retain source order", () => {
  const root = createParser().parse(
    "precedencegroup P { higherThan: A assignment: false higherThan: B assignment: true }",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root
      .descendantsOfType("precedencegroup_attribute")
      .map((node) => node.text),
    ["higherThan: A", "assignment: false", "higherThan: B", "assignment: true"],
  );
});

test("condition, availability and attribute versions keep each component and dot", () => {
  const root = createParser().parse(
    "#if compiler(>=10.42) && canImport(A, _version: 1)\n#endif\n#if canImport(A, _version: 1.2)\n#endif\nif #available(macOS 13.1, OSX 0.0.0, macOS 4294967296, *) {}\n@backDeployed(before: macOS 12.0.1) func f() {}\n",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(root.descendantsOfType("version").map(leaves), [
    ["10", ".", "42"],
    ["1"],
    ["1", ".", "2"],
    ["13", ".", "1"],
    ["0", ".", "0", ".", "0"],
    ["4294967296"],
    ["12", ".", "0", ".", "1"],
  ]);
  assert.deepEqual(
    root.descendantsOfType("availability_argument").map((node) => node.text),
    ["macOS 13.1", "OSX 0.0.0", "macOS 4294967296", "macOS 12.0.1"],
  );
});

test("unevaluated condition terms have the structure of expressions", () => {
  const root = createParser().parse(
    "#if swift(>=7) && a.b(1.2.3, >=1, c: 1.2) && (f { [3.4] }) && M::d\n#endif\n",
  ).rootNode;
  assert.equal(root.hasError, false);
  const [condition] = root.descendantsOfType("infix_expression");
  assert.deepEqual(
    condition.childrenForFieldName("operand").map((node) => node.type),
    [
      "call_expression",
      "call_expression",
      "parenthesized_expression",
      "module_qualified_name",
    ],
  );
  assert.deepEqual(
    condition.descendantsOfType("version").map((node) => node.text),
    ["7", "1.2.3", "1", "1.2"],
  );
  assert.deepEqual(
    condition
      .descendantsOfType("floating_point_literal")
      .map((node) => node.text),
    ["3.4"],
  );
});

test("a term that only an unevaluated condition accepts keeps the node of its form", () => {
  const parser = createParser();
  for (const [term, type] of [
    ["if a {}", "if_expression"],
    ["switch a {}", "switch_expression"],
    ["\\A", "key_path_expression"],
    ["inout A", "attributed_type"],
    ["a<inout B>", "specialized_expression"],
    ["(a = b)", "parenthesized_expression"],
    ["(A) -> B", "function_type"],
    ["(A) -> 1", "infix_expression"],
  ]) {
    const root = parser.parse(
      `#if swift(>=7) && f(${term})\n#endif\n`,
    ).rootNode;
    assert.equal(root.hasError, false, term);
    const value = root
      .descendantsOfType("argument")
      .at(-1)
      ?.childForFieldName("value");
    assert.equal(value?.type, type, term);
    assert.equal(value?.text, term);
  }
});

test("a call has the same structure in an unevaluated condition term and in ordinary code", () => {
  const parser = createParser();
  for (const source of [
    "f([(@A () -> B) -> C]())",
    "f({ \\A\n.b })",
    "f({ a\n<b>\nlet c = 1 })",
  ]) {
    const [ordinary, unevaluated] = [
      `${source}\n`,
      `#if swift(>=7) && ${source}\n#endif\n`,
    ].map((text) => {
      const root = parser.parse(text).rootNode;
      assert.equal(root.hasError, false, text);
      return root
        .descendantsOfType("call_expression")
        .find((node) => node.text === source)
        ?.toString();
    });
    assert.equal(unevaluated, ordinary, source);
  }
});

test("a condition has the same structure when an outer branch leaves it unevaluated", () => {
  const parser = createParser();
  for (const source of [
    "swift(>=6)",
    "M::compiler(<7,)",
    "!_compiler_version(>=6) && (swift(<7) || os(macOS))",
    "canImport(A.B, _version: 6)",
    "canImport(A, _version: -1)",
  ]) {
    const [evaluated, unevaluated] = [
      `#if ${source}\n#endif\n`,
      `#if A\n#if ${source}\n#endif\n#endif\n`,
    ].map((text) => {
      const root = parser.parse(text).rootNode;
      assert.equal(root.hasError, false, text);
      return root
        .descendantsOfType("if_directive")
        .at(-1)
        ?.childForFieldName("condition")
        ?.toString();
    });
    assert.equal(unevaluated, evaluated, source);
  }
});

test("attribute arguments and conditional compilation names delimit quoted text", () => {
  const parser = createParser();
  const source = [
    "typealias F = @isolated(`any`) () -> Void",
    "@attached(`member`) macro M()",
    "@freestanding(`expression`) macro M() -> Int",
    "@export(`interface`) import Foundation",
    "@backDeployed(`before`: macOS 13.0) func f() {}",
    "@inline(`always`) func f() {}",
    "@`abi`(func old()) func f() {}",
    "@_documentation(`visibility`: `private`, `metadata`: Docs) func f() {}",
    '@_originallyDefinedIn(`module`: "Old", `macOS` 11) func f() {}',
    "typealias F = @convention(`c`) () -> Void",
    "#if `compiler`(>=5.9)\n#endif",
    "#if `os` /**/ (macOS)\n#endif",
    "#if `canImport`(A, _version: 1.2)\n#endif",
    "@available(macOS, `introduced`: 12.0) func f() {}",
    "@available(macOS, `deprecated`) func f() {}",
    "@available(`swift` 5.9) func f() {}",
  ].join("\n");
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false, root.toString());
  const names = root
    .descendantsOfType("identifier")
    .filter((node) => node.text.startsWith("`"));
  assert.deepEqual(
    names.map((node) => node.childForFieldName("text")?.text),
    [
      "any",
      "member",
      "expression",
      "interface",
      "before",
      "always",
      "abi",
      "visibility",
      "private",
      "metadata",
      "module",
      "macOS",
      "c",
      "compiler",
      "os",
      "canImport",
      "introduced",
      "deprecated",
      "swift",
    ],
  );
  for (const name of names) {
    assert.deepEqual(
      name.children.map((child) => child.type),
      ["`", "identifier_text", "`"],
    );
  }
  for (const invalid of [
    "typealias F = @isolated(`other`) () -> Void",
    "@attached(` member`) macro M()",
    "@inline(`always/*gap*/`) func f() {}",
    "#if `other`(macOS)\n#endif\n",
  ]) {
    assert.equal(parser.parse(invalid).rootNode.hasError, true, invalid);
  }
});

test("Module selectors qualify references in expressions, types and patterns", () => {
  assertStatements([
    ["`class` :: /* name */ default", "module_qualified_name"],
    ["M\n::value", "module_qualified_name"],
    ["func f() { return\nM::g() }", "function_declaration"],
    ["let x = flag ? M::a : N::b", "constant_declaration"],
    ["let x: M::T<N::U>.P::V", "constant_declaration"],
    ["f<[(M::K, label: N::T): P::V]>()", "call_expression"],
    ["f<@M :: Attr T>()", "call_expression"],
    ["let path = \\M::T.N::value?.P::leaf", "constant_declaration"],
    ["f(.M::init(x:), by: Swift::==, (N::+))", "call_expression"],
    ["f(await::+, by: unsafe :: ==, (await::>))", "call_expression"],
    ["#if !await::a\n#endif", "conditional_compilation_block"],
    ["if case A::B.C::foo = x {}", "if_statement"],
    ["let v = #M::default()", "constant_declaration"],
    ["let v = x\n#if FLAG\n.M::run()\n#endif", "constant_declaration"],
    ["@M::available(x: N::f()) func f() {}", "function_declaration"],
    ["@A.M::B(x: N::v) struct S {}", "struct_declaration"],
  ]);
});

test("A binding pattern permits selected members, types and references", () => {
  assertStatements([
    ["switch x { case let .M::a(v as N::T): break }", "switch_statement"],
    ["if case let .M::a(y) = x { f(y) }", "if_statement"],
    [
      "var x: T { _read { switch v { case let .M::a(y): yield N::f(y) } } }",
      "variable_declaration",
    ],
    ["switch x { case let .a(M::name): break }", "switch_statement"],
    ["if let M::name = x {}", "error"],
  ]);
});

test("Module selectors require one reference on the same line after the colon pair", () => {
  assertStatements([
    ["M: :value", "error"],
    ["M::\nvalue", "error"],
    ["M::/* comment */\r\nvalue", "error"],
    ["M::/*\n*/value", "error"],
    ["M::", "error"],
    ["M::N::value", "error"],
    ["x.M::N::value", "error"],
    ["let x: M::N::T", "error"],
    ["class::value", "error"],
    ["x.class::member", "error"],
    ["f(await::a)", "error"],
    ["f(unsafe::a)", "error"],
    ["f(unsafe::+a)", "error"],
    ["M::+", "error"],
    ["func M::f() {}", "error"],
    ["let M::x = y", "error"],
    ["@M::available(macOS 15.0, *) func f() {}", "error"],
    ["@Foo<T>.M::B(1 2) func f() {}", "error"],
    ["import M::f", "error"],
    ["import func M::T.f", "error"],
  ]);
});

test("Literal and extended-mode regex spaces retain their ranges and operand roles", () => {
  const root = createParser().parse(
    String.raw`#/a +\{(?x: b  c+${"\u{A0}"}?)/#`,
  ).rootNode;
  assert.equal(root.hasError, false);
  const leaves = root.descendantsOfType([
    "regex_literal_character",
    "regex_literal_escape",
    "regex_verbose_whitespace",
  ]);
  assert.deepEqual(
    leaves.map((n) => [n.type, n.text, n.startIndex, n.endIndex]),
    [
      ["regex_literal_character", "a", 2, 3],
      ["regex_literal_character", " ", 3, 4],
      ["regex_literal_escape", "\\{", 5, 7],
      ["regex_verbose_whitespace", " ", 11, 12],
      ["regex_literal_character", "b", 12, 13],
      ["regex_verbose_whitespace", "  ", 13, 15],
      ["regex_literal_character", "c", 15, 16],
      ["regex_literal_character", "\u{A0}", 17, 18],
    ],
  );
  assert.deepEqual(
    root
      .descendantsOfType("regex_repetition")
      .map((node) => node.childForFieldName("operand")?.text),
    [" ", "c", "\u{A0}"],
  );
});

test("An escaped line end is one character for every line ending", () => {
  const parser = createParser();
  for (const end of ["\n", "\r", "\r\n"]) {
    const root = parser.parse(
      ["#/", "a\\", "[b\\", "]", "/#"].join(end),
    ).rootNode;
    assert.equal(root.hasError, false, JSON.stringify(end));
    assert.deepEqual(
      root.descendantsOfType("regex_literal_escape").map((node) => node.text),
      [`\\${end}`, `\\${end}`],
    );
  }
});

test("Outside ASCII a backslash in a regex escapes only white space", () => {
  assertStatements([
    ["#/\\\u00a0[\\\u3000]/#", "regex_literal"],
    ["#/\\\u200e/#", "error"],
    ["#/\\é/#", "error"],
  ]);
});

test("Explicit capture and extended flags propagate across alternatives and stop at the closing group", () => {
  const source =
    "#/(?n)(a)|(?-n:(b)(?n)(c))(?<d>d)(?^:(e))(f)(?x)(?x-x:g h)i j/#";
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  const texts = (type) => root.descendantsOfType(type).map((node) => node.text);
  assert.deepEqual(texts("regex_capturing_group"), ["(b)", "(e)"]);
  assert.deepEqual(texts("regex_non_capturing_group"), ["(a)", "(c)", "(f)"]);
  assert.deepEqual(texts("regex_named_capturing_group"), ["(?<d>d)"]);
  assert.deepEqual(texts("regex_verbose_whitespace"), [" "]);
  assert.deepEqual(texts("regex_literal_character").slice(-5), [
    "g",
    " ",
    "h",
    "i",
    "j",
  ]);
});

test("A multiline regex keeps its initial newline and inherits restrictions on nested line breaks", () => {
  const parser = createParser();
  for (const end of ["\n", "\r\n", "\r"]) {
    const source =
      "#/ \t" +
      end +
      "  [a #from" +
      end +
      "- b && #to" +
      end +
      "c]" +
      end +
      "  /#";
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [pattern] = root.descendantsOfType("regex_pattern");
    assert.equal(pattern.firstNamedChild?.type, "regex_multiline_start");
    assert.equal(pattern.firstNamedChild?.text, ` \t${end}`);
    assert.equal(pattern.namedChild(1)?.text, "  ");
    assert.equal(pattern.lastNamedChild?.text, `${end}  `);
    assert.equal(
      root.descendantsOfType("regex_class_range")[0].childForFieldName("end")
        ?.text,
      "b",
    );
  }
  assertStatements([
    ["#/\n(?-x:a b)\n/#", "regex_literal"],
    ["#/\n(?-x)\n/#", "error"],
    ["#/\n(?^x)\n/#", "error"],
    ["#/\n(?^i:a\nb)\n/#", "error"],
    ["#/\n(?-x:(?x:a\nb))\n/#", "error"],
    ["#/\n(?-x:(?i)a)\n/#", "regex_literal"],
    ["#/\n(?-x:(?i-x)a)\n/#", "error"],
    ["#/\n#/\u0301 comment\n/#", "regex_literal"],
    ["#/\n\\Qab\ncd\\E\n/#", "error"],
    ["#/\n(*UTF)\n/#", "error"],
    ["#/a(*UTF)/#", "error"],
    ["#/(?x)(?n :a)/#", "error"],
  ]);
});

test("An isolated option cannot restore extended syntax inside a multiline group", () => {
  const parser = createParser();
  for (const { source, spaces } of [
    { source: "#/(?-x:(?x)a b)/#", spaces: 1 },
    { source: "#/\n(?-x:(?x)a b)\n/#", spaces: 0 },
    { source: "#/\n(?-x:(?x:a b))\n/#", spaces: 1 },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [group] = root.descendantsOfType("regex_scoped_flags_group");
    assert.equal(
      group.descendantsOfType("regex_verbose_whitespace").length,
      spaces,
      source,
    );
  }
});

test("A bracket property ends at a colon directly before the closing bracket", () => {
  const parser = createParser();
  for (const { source, properties } of [
    { source: "#/\n[:alpha\n:]\n/#", properties: ["[:alpha\n:]"] },
    { source: "#/[:a:é]/#", properties: [] },
    { source: "#/[:a:b]/#", properties: [] },
    { source: "#/[:é^a:]/#", properties: ["[:é^a:]"] },
    { source: "#/[:^é:]/#", properties: ["[:^é:]"] },
    { source: "#/[:a=\u0600:]/#", properties: [] },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root
        .descendantsOfType("regex_posix_character_property")
        .map((node) => node.text),
      properties,
      source,
    );
  }
});

test("The character behind a dash and its verbose spaces decides whether it forms a range", () => {
  const parser = createParser();
  for (const { source, ranges } of [
    { source: "#/[ -~[a]b]/#", ranges: [" -~"] },
    { source: "#/[!-&&b]/#", ranges: [] },
    { source: "#/(?x)[- -a]/#", ranges: ["- -a"] },
    { source: "#/(?x)[a- -b]/#", ranges: ["a- -"] },
    { source: "#/(?x)[- -]/#", ranges: [] },
    { source: "#/(?x)[- \u0301]/#", ranges: [] },
    { source: "#/[--a]/#", ranges: null },
    { source: "#/[\\d-a]/#", ranges: null },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.deepEqual(
      root.hasError
        ? null
        : root.descendantsOfType("regex_class_range").map((node) => node.text),
      ranges,
      source,
    );
  }
});

test("Numeric candidates require ASCII digits and metacharacters must stand alone", () => {
  assertStatements([
    ["#/\\1一/#", "error"],
    ["#/\\g{1}一/#", "regex_literal"],
    ["#/a{一,二}/#", "error"],
    ["#/a{一x}/#", "regex_literal"],
    ["#/a{2\u0301}/#", "error"],
    ["#/a+\u0301/#", "error"],
    ["#/[a-\u0301z]/#", "error"],
    ["#/_\u0301/#", "error"],
    ["#/(?(x_\u0301)b)/#", "error"],
    ["#/\\Q_\u0301\\E/#", "regex_literal"],
    ["#/\\Q\u0301/#", "error"],
    ["#/(?x)#\u0301text/#", "error"],
    ["#/\\02\u0301/#", "error"],
    ["#/\\Qabc\\E+/#", "error"],
    ["#/[\\Q\\E]/#", "error"],
    ["#/(?x)[a && ]/#", "error"],
    ["#/[a-\\u{41 42}]/#", "regex_literal"],
    ["#/[-&&b]/#", "regex_literal"],
    ["#/[a-z-[:alnum:]]/#", "regex_literal"],
  ]);
});

test("Regex group names and references share Unicode 17 graphemes and number rules", () => {
  const parser = createParser();
  for (const name of [
    "\u{16ea0}\u0301\u00b2",
    "R\u0301\u200d",
    "x一",
    "x\u{1f3fc}",
  ]) {
    const source = `#/(?<${name}>a)\\k<${name}>/#`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("regex_group_name").map((n) => n.text),
      [name, name],
    );
  }
  for (const invalid of ["\u0301", "\u00b2", "\u{34200}", "一人", "x_\u0301"]) {
    assert.equal(
      parser.parse(`#/(?<${invalid}>a)/#`).rootNode.hasError,
      true,
      invalid,
    );
  }
});

test("Delimited regex conditions close immediately after a group number or name", () => {
  assertStatements([
    ["/(a)(?(<1>)b)(?('-1')c)(?(<+1>)d)/", "regex_literal"],
    ["/(a)(?(1+2)b)(?(-1-2)c)/", "regex_literal"],
    ["/(a)\\k<1+2>/", "regex_literal"],
    ["/(a)(?(<1+2>)b|c)/", "error"],
    ["/(a)(?('1-2')b|c)/", "error"],
    ["/(a)(?(<-1+2>)b)/", "error"],
    ["/(?<x>a)(?('x+1')b)/", "error"],
  ]);
});

test("Unicode numbers start numeric conditions whose digits must be ASCII", () => {
  assertStatements([
    ["/(a)(?(一)b)/", "error"],
    ["/(a)(?(-Ⅷ)b)/", "error"],
    ["/(a)(?(\u{1d7cf})b)/", "error"],
  ]);
});

test("Resetting the match start requires a whole escape and cannot take a quantifier directly", () => {
  assertStatements([
    ["/\\K+/", "error"],
    ["/(\\K)+/", "regex_literal"],
    ["/[\\K]/", "error"],
    ["/\\K\u0301/", "error"],
    ["/\\K\u1160/", "regex_literal"],
  ]);
});

test("A multiline regex quote closes only at an unmodified escape terminator", () => {
  assertStatements([
    ["#/\n\\Q\\K\\E\u0e33\n/#", "error"],
    ["#/\n\\Q\\K\\E\u1160\n/#", "regex_literal"],
    ["#/\n\\Q\\K\\E\u102b\n/#", "regex_literal"],
  ]);
});

test("Bare regex conditions use captures declared earlier in the same literal", () => {
  const parser = createParser();
  for (const [source, ...expected] of [
    ["/(?<x>abc)(?(x)b|c)/", "x"],
    ["/(?(x)b|c)(?<x>abc)/", "(x)"],
    ["/(?:(?'x'a))|(?(x)b)/", "x"],
    ["/(?P<x>a)(?(xy)b)(?(x)c)/", "(xy)", "x"],
    ["/(?<x-y>a)(?(x)b)(?(y)c)/", "x", "(y)"],
    ["/(?(<x>)a)(?(x)b)/", "x", "(x)"],
    ["/(?<x>a)/\n/(?(x)b)/", "(x)"],
    ["#/(?<D>a)(?<VER>b)(?(D)c)(?(VER)d)/#", "D", "VER"],
    [
      "/(?(R\u0301)b)(?(DEFINE\u0301)c)(?(VERSION\u0301)d)/",
      "(R\u0301)",
      "(DEFINE\u0301)",
      "(VERSION\u0301)",
    ],
    ["/(?<R>a)(?(R\u200d)b)(?(R\u{e0100})c)/", "(R\u200d)", "(R\u{e0100})"],
    [String.raw`#/\Q(?<x>a)\E(?(x)b)/#`, "(x)"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("regex_conditional_group").map((node) => {
        const condition = node.childForFieldName("condition");
        return condition?.childForFieldName("name")?.text ?? condition?.text;
      }),
      expected,
      source,
    );
  }
});

test("Conditional capture names compare canonically and retain their source spelling", () => {
  const parser = createParser();
  for (const [name, reference, matches] of [
    ["é", "e\u0301", true],
    ["Ŕ", "R\u0301", true],
    ["Ŕ", "R\u0301\u200d", false],
    ["Ŕ\u200d", "R\u0301\u200d", true],
    ["DEFINÉ", "DEFINE\u0301", true],
    ["VERSIOŃ", "VERSION\u0301", true],
    ["A\u0315\u030A", "Å\u0315", true],
    ["각", "\u1100\u1161\u11a8", true],
    ["𐐀a", "𐐀a", true],
    ["𝒜", "A", false],
    ["x", "X", false],
  ]) {
    const source = `#/(?i)(?<${name}>a)(?(${reference})b)/#`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [conditional] = root.descendantsOfType("regex_conditional_group");
    const condition = conditional.childForFieldName("condition");
    assert.equal(
      condition?.childForFieldName("name")?.text,
      matches ? reference : undefined,
      source,
    );
    assert.equal(
      condition?.type,
      matches ? "regex_reference_condition" : "regex_capturing_group",
      source,
    );
  }
});

test("Each character of a regex name is a grapheme cluster that starts with a letter, number or lone underscore", () => {
  const parser = createParser();
  for (const [name, valid] of [
    ["a\u0d4e>", true],
    ["\u0d4e/1", true],
    ["ℹ\u200d👍", true],
    ["\u0d4e", false],
    ["a👍", false],
    ["_\u0301", false],
  ]) {
    const source = `#/(?<${name}>b)\\k<${name}>/#`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, !valid, source);
    if (valid)
      assert.deepEqual(
        root.descendantsOfType("regex_group_name").map((node) => node.text),
        [name, name],
      );
  }
});

test("After a known capture name the condition takes only an optional recursion level", () => {
  assertStatements([
    ["/(?<x>a)(?(x-1)b)/", "regex_literal"],
    ["/(?<x>a)(?(x+)b)/", "error"],
    ["/(?<x>a)(?(x|y)b)/", "error"],
    ["/(?<y>a)(?(x+)b)/", "regex_literal"],
  ]);
});

test("A complete recursion keyword takes precedence over a longer name", () => {
  assertStatements([
    ["/(?<R>a)(?(R+1)b)/", "error"],
    ["/(?<Rx>a)(?(Rx)b)/", "error"],
    ["/(?(R\u1160)b)/", "error"],
    ["/(?(R\u102b)b)/", "error"],
  ]);
});

test("Regex counts, open bounds and modifiers retain their roles", () => {
  const root = createParser().parse("#/a{2}b{3,}c{,4}d{5,6}?e++/#").rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root.descendantsOfType("regex_quantifier").map((node) => {
      const amount = node.childForFieldName("amount");
      const range = amount?.descendantsOfType("regex_quant_range")[0];
      const modifier = node.childForFieldName("modifier");
      const fields = ["count", "minimum", "maximum", "operator"].flatMap(
        (name) => {
          const value = (range ?? amount)?.childForFieldName(name);
          return value ? [[name, value.text]] : [];
        },
      );
      if (modifier) fields.push(["modifier", modifier.text]);
      return fields;
    }),
    [
      [["count", "2"]],
      [["minimum", "3"]],
      [["maximum", "4"]],
      [
        ["minimum", "5"],
        ["maximum", "6"],
        ["modifier", "?"],
      ],
      [
        ["operator", "+"],
        ["modifier", "+"],
      ],
    ],
  );
});

test("Unsafe operands preserve the boundary of a type, conditional or accessor expression", () => {
  const parser = createParser();
  for (const [source, kind, text] of [
    ["unsafe (x) -> T", "function_type", "(x) -> T"],
    [
      "let v = unsafe @Sendable () -> T",
      "attributed_type",
      "@Sendable () -> T",
    ],
    [
      "let v = unsafe if true { 1 } else { 2 }",
      "if_expression",
      "if true { 1 } else { 2 }",
    ],
    [
      "let v = unsafe if let a = 1 { a } else { 2 }",
      "if_expression",
      "if let a = 1 { a } else { 2 }",
    ],
    [
      "let v = unsafe if case 1 = 2 { 3 } else { 4 }",
      "if_expression",
      "if case 1 = 2 { 3 } else { 4 }",
    ],
    [
      "func f() -> T { unsafe if a { 1 } else { 2 } }",
      "if_expression",
      "if a { 1 } else { 2 }",
    ],
    ["let v = unsafe/*gap*//ab/", "regex_literal", "/ab/"],
    ["var v = unsafe f() { didSet {} }", "call_expression", "f()"],
    [
      "struct S { var v: T { _read { yield unsafe f() } } }",
      "call_expression",
      "f()",
    ],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [expression] = root.descendantsOfType("unsafe_expression");
    const operand = expression.childForFieldName("operand");
    assert.equal(operand?.type, kind, source);
    assert.equal(operand?.text, text, source);
  }
});

test("A closure parameter named unsafe and an unsafe closure operand stay distinct", () => {
  const root = createParser().parse(
    "let f = { unsafe async in unsafe }\nlet g = unsafe { work() }()",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root
      .descendantsOfType("unsafe_expression")
      .map((node) => node.childForFieldName("operand")?.text),
    ["{ work() }()"],
  );
  assertStatements([
    ["let f = { unsafe async throws -> A in b }", "constant_declaration"],
    ["unsafe { a }\nb: do {}", "unsafe_expression", "labeled_statement"],
    ["unsafe { a } b: { c }", "error"],
    ["let a = unsafe { b } c: { d }", "error"],
  ]);
});

test("Detached attribute arguments leave the following function intact", () => {
  const parser = createParser();
  for (const prefix of [
    "@A/*gap*/(x)",
    "@abi (func old())",
    "@_documentation /*gap*/ (visibility: private)",
    '@_originallyDefinedIn (module: "Old", macOS 11)',
  ]) {
    const root = parser.parse(`${prefix} func f() {}`).rootNode;
    assert.equal(root.hasError, true, prefix);
    assert.equal(root.lastNamedChild?.type, "function_declaration", prefix);
    assert.equal(root.lastNamedChild?.text, "func f() {}", prefix);
    assert.equal(root.lastNamedChild?.hasError, false, prefix);
  }
  assertStatements([
    ["let f: @MainActor /*gap*/ () -> Void", "constant_declaration"],
    ["let f = { @MainActor (x: Int) in x }", "constant_declaration"],
    ["func f(@A(x) a: B) {}", "function_declaration"],
    ["func f(@A\v(x) a: B) {}", "error"],
    ["let a: @A\v(b) -> C", "constant_declaration"],
    ["f { @A\f(x) in x }", "trailing_closure_call"],
    ["f { @A\v(x) y in x }", "error"],
  ]);
});

test("A lone CR skips content indentation but still starts a closing delimiter line", () => {
  assertStatements([
    ['"""\r\tx\r  """', "string_literal"],
    ['"""\n  a\\\r x\n  """', "string_literal"],
    ['"""\n  a\\\r  """', "string_literal"],
    ['"""\n x\r  """', "error"],
    ['"""\n  x\r\t"""', "error"],
    ['"""\r  a\r b"""', "error"],
  ]);
});

test("Only lines following LF or CRLF constrain indentation across interpolations", () => {
  assertStatements([
    ['"""\n  \\(f(\r x))\n  """', "string_literal"],
    ['"""\n  \\(x /*\r */)\n  """', "string_literal"],
    ['"""\n  \\(#/\n  a\r x\n  /#)\n  """', "string_literal"],
    ['"\\(x /*\r*/)"', "error"],
    ['"""\n  \\("""\rx\r """)\n  """', "string_literal"],
    ['"""\r\\("""\n   x\r """)\n  """', "string_literal"],
    ['"""\r\\("""\n x\r """)\n  """', "error"],
  ]);
  for (const [line, ...expected] of [
    ["  b", "string_literal"],
    [" b", "error"],
    ['  b("""\n  c\n  """)', "string_literal"],
    ['  b("""\n c\n  """)', "error"],
    ["  b #/\n  c\n  /#", "string_literal"],
    ["  b #/\n c\n  /#", "error"],
    ["  b #/\n  c", "string_literal"],
  ])
    assertStatements([
      [
        `"""\n  \\({\n  #if swift(>=7)\n  a\n${line}\n  #endif\n  })\n  """`,
        ...expected,
      ],
    ]);
});

test("The parenthesis of an interpolation can share the line of the directive before it", () => {
  const branch = "\n#if A\n.b\n";
  const text = (body) => [`"""\n${body} c\n"""`, "string_literal"];
  const error = (body) => [text(body)[0], "error"];
  assertStatements([
    text(`\\(a${branch}#endif)`),
    text(`\\(a, b${branch}#else\n.c\n#endif /* d */)`),
    text(`\\(a${branch}#endif)\\(b${branch}#endif)`),
    text(`\\(a${branch.repeat(2)}#endif\n#endif)`),
    text("\\(a\n#if swift(<1)\n.b +\n#endif)"),
    text(`\\((a${branch}#endif\n))`),
    text(`\\(a${branch}#endif))`),
    error(`\\(a${branch}#endif, b)`),
    error(`\\([a${branch}#endif])`),
    error(`\\((a${branch}#endif))`),
    error(`\\(f(a${branch}#endif))`),
    error(`\\(a${branch}#else)`),
    [`(a${branch}#endif)`, "error"],
  ]);
});

test("An escaped final line break preserves the closing indentation with and without hashes", () => {
  assertStatements([
    ['"""\n  a \\ \t\r\n  """', "string_literal"],
    ['"""\n  a \\\n\n  """', "string_literal"],
    ['#"""\n  a \\#\n  """#', "string_literal"],
    ['##"""\n  \\## \t\r\n  """##', "string_literal"],
    ['"""\n a \\\n  """', "error"],
    ['#"""\n a \\#\n  """#', "error"],
  ]);
});

test("Custom attribute names respect type prefixes and composition boundaries", () => {
  const parser = createParser();
  for (const [source, type, text] of [
    ["@each(T)(1) func f() {}", "pack_type", "each(T)"],
    ["@some P & Q(1) func f() {}", "opaque_type", "some P & Q"],
    ["@any [T](1) func f() {}", "existential_type", "any [T]"],
    ["@any T?(1) func f() {}", "optional_type", "any T?"],
    ["@some T!(1) func f() {}", "implicitly_unwrapped_type", "some T!"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const attribute = root.descendantsOfType("attribute")[0];
    const name = attribute.childForFieldName("name");
    assert.equal(name?.type, type, source);
    assert.equal(name?.text, text, source);
    assert.equal(
      attribute.descendantsOfType("attribute_arguments")[0].text,
      "(1)",
      source,
    );
  }
  for (const source of [
    "@each func f() {}",
    "@some(1) func f() {}",
    "@any repeat each T func f() {}",
    "@any P & Q? func f() {}",
    "@sending T & any P func f() {}",
    "@sending any P & Q(1) func f() {}",
    "@sending /*type*/ Box<T> func f() {}",
    "@__owned Box func f() {}",
  ]) {
    assert.equal(parser.parse(source).rootNode.hasError, true, source);
  }
});

test("Attributes in conditional blocks and closures accept every attribute type", () => {
  const block = (attribute) => [
    `#if A\n${attribute}\n#endif\nfunc f() {}`,
    "function_declaration",
  ];
  assertStatements([
    block("@A & B"),
    block("@A & B()"),
    block("@some P"),
    block("@A?"),
    block("@A..."),
    ["f { @A & B x in x }", "trailing_closure_call"],
    ["f { @some P x in x }", "trailing_closure_call"],
    ["f { @any _ in x }", "trailing_closure_call"],
    ["f { @P & _ (x) in x }", "trailing_closure_call"],
  ]);
});

test("Custom attributes take comma-separated expression arguments", () => {
  assertStatements([
    ["@A(b, label: f(c),) func f() {}", "function_declaration"],
    ["@A(b c) func f() {}", "error"],
    ["@M.A(b: f(x y)) func f() {}", "error"],
    ["@A<T>(,x) func f() {}", "error"],
    ["@M::A(x:) func f() {}", "error"],
    ["@A({ x y }) func f() {}", "error"],
    ["@sending(Int) func f() {}", "function_declaration"],
    ["@__owned let value = 1", "constant_declaration"],
    ["let a: @__shared Box = b", "constant_declaration"],
    ["@noescape func f() {}", "function_declaration"],
    ["@A @unknown func f() {}", "error"],
    ["func f(@unknown a: A) {}", "error"],
    ["let x: @A @unknown B", "constant_declaration"],
    ["func f(_ fn: @`noescape` () -> Void) {}", "function_declaration"],
    ["@Module.noescape func f() {}", "function_declaration"],
  ]);
});

test("Built-in attributes constrain their argument names and values", () => {
  assertStatements([
    ["@inline(__always) func f() {}", "function_declaration"],
    ["@inline func f() {}", "error"],
    ["@inline(always,) func f() {}", "error"],
    ["@inline(bad) func f() {}", "error"],
    ["@_effects(readonly) func f() {}", "function_declaration"],
    [
      "@_effects(escaping self.a** => return.b*.c) func f() {}",
      "function_declaration",
    ],
    ["@_effects() func f() {}", "error"],
    [
      'typealias T = @convention(c, cType: "void (*)(void)") () -> Void',
      "typealias_declaration",
    ],
    ["typealias T = @convention(c, bogus) () -> Void", "error"],
    ["@available(iOS 14, macOS 12.0.1, *) func f() {}", "function_declaration"],
    [
      "@available(iOS 14, `macOS` 12, `a b`, *) func f() {}",
      "function_declaration",
    ],
    ["@available(swift 6) func f() {}", "function_declaration"],
    ["@available(iOS 1.4294967296, *) func f() {}", "function_declaration"],
    ["@available(iOS, introduced: 0.0.0) func f() {}", "function_declaration"],
    ["@available(iOS 0.0.0.1, *) func f() {}", "error"],
    [
      '@available(*, deprecated, message: "old") func f() {}',
      "function_declaration",
    ],
    ["@available(iOS 14) func f() {}", "error"],
    ["@available(Foo 1, `Bar`, $baz 2) func f() {}", "function_declaration"],
    ["@available(Foo, unavailable) func f() {}", "function_declaration"],
    ["@available(Foo 1, iOS 14) func f() {}", "error"],
    ["@available(Foo 1, swift 6) func f() {}", "error"],
    ["@available(Foo 1,) func f() {}", "error"],
    ["@available(func 14, *) func f() {}", "error"],
    ["@available(self, deprecated) func f() {}", "error"],
    ["@available(iOS 14, in 12, *) func f() {}", "error"],
    ["@available(Foo, *) func f() {}", "error"],
    ["@available(iOS 14, *,) func f() {}", "error"],
    ["@available(*, deprecated, junk) func f() {}", "error"],
    ["@available(*, unavailable, deprecated) func f() {}", "error"],
    ['@available(*, message: "\\(x)") func f() {}', "error"],
    ["@discardableResult(1) func f() {}", "error"],
    ["@safe(1) func f() {}", "error"],
    ["@unsafe(1) func f() {}", "error"],
    ['@used @section("a") let b = 1', "constant_declaration"],
    ["@c(a) @implementation(b) func f() {}", "function_declaration"],
    ["@c<A> func f() {}", "error"],
    ["@implementation.A func f() {}", "error"],
    ["x = @c(a) b", "error"],
    ["x = [@implementation B]()", "error"],
    ["let x: @storageRestrictions(initializes: a) B", "error"],
  ]);
});

test("ABI attributes take one declaration signature", () => {
  const fn = "function_declaration";
  const struct = "struct_declaration";
  assertStatements([
    ["@abi(func f()) func g() {}", fn],
    ["@abi(func old<T>(_ x: T) async throws -> T where T: P) func g() {}", fn],
    ["@abi(let x: Int) let y = 1", "constant_declaration"],
    ["@abi(var x: Int) var y = 1", "variable_declaration"],
    ["struct S { @MainActor @abi(init?(x: Int)) init?(y: Int) {} }", struct],
    ["struct S { @abi(static func f()) static func g() {} }", struct],
    ["class C { @abi(class func f()) class func g() {} }", "class_declaration"],
    [
      "struct S { @abi(subscript(i: Int) -> Int) subscript(j: Int) -> Int { j } }",
      struct,
    ],
    ["@abi(x) func g() {}", "error"],
    ["@abi(func f() {}) func g() {}", "error"],
    ["@abi(func f(x: Int = 1)) func g(x: Int) {}", fn],
    ["@abi(let x: Int = 1) let y = 1", "error"],
    ["@abi(var x: Int, y: Int) var z = 1", "error"],
    ["@abi(init()) func g() {}", fn],
    ["@abi(static func f()) func g() {}", fn],
    ["@abi(import A) func g() {}", "error"],
    ["@M.abi(x) func g() {}", fn],
    ["@M.abi(func f()) func g() {}", "error"],
    ["let x: @abi(x) Int", "error"],
  ]);
});

test("Documentation labels select the syntax of each argument", () => {
  const fn = "function_declaration";
  assertStatements([
    ["@_documentation() func f() {}", fn],
    ["@_documentation(visibility: private) func f() {}", fn],
    ["@_documentation(metadata: Docs, visibility: package,) func f() {}", fn],
    ['@_documentation(visibility: open, metadata: "a\\(x)") func f() {}', fn],
    ["@_documentation(visibility: hidden) func f() {}", "error"],
    ["@_documentation(visibility: 1) func f() {}", "error"],
    ["@_documentation(metadata: true) func f() {}", "error"],
    ["@_documentation(visibility: public, visibility: 1) func f() {}", "error"],
    ["@_documentation(other: Docs) func f() {}", "error"],
    ["@_documentation() @_documentation::X.A func f() {}", fn],
    ["@A(visibility: private) func f() {}", "error"],
  ]);
});

test("Original module attributes require a nonempty static name and a platform version", () => {
  const fn = "function_declaration";
  assertStatements([
    ['@_originallyDefinedIn(module: "Old", macOS 10.15) func f() {}', fn],
    [
      '@_originallyDefinedIn(module: "Old", *, iOS 17, macOS 11.0.1) func f() {}',
      fn,
    ],
    ['@_originallyDefinedIn(module: "Old") func f() {}', "error"],
    ['@_originallyDefinedIn(module: "", macOS 11) func f() {}', "error"],
    ['@_originallyDefinedIn(module: "M\\(x)", macOS 11) func f() {}', "error"],
    ['@_originallyDefinedIn(module: "Old", *) func f() {}', "error"],
    ['@_originallyDefinedIn(module: "Old", macOS) func f() {}', "error"],
    ['@_originallyDefinedIn(module: "Old", Foo) func f() {}', "error"],
    ['@_originallyDefinedIn(module: "Old", macOS 11,) func f() {}', "error"],
    ['@_originallyDefinedIn(module: "Old", macOS 0.0) func f() {}', fn],
    ['@_originallyDefinedIn(module: "Old", macOS 0.0.1) func f() {}', fn],
  ]);
});

test("An operator with a space behind it can stand for a platform", () => {
  const type = "function_declaration";
  assertStatements([
    ["@backDeployed(before: - 10) func f() {}", type],
    ["@backDeployed(before:== 10.1, macOS 12, >/**/3) func f() {}", type],
    ['@_originallyDefinedIn(module: "a", *, ! 10) func f() {}', type],
    ["@backDeployed(before: * 10) func f() {}", "error"],
    ["@backDeployed(before: -10) func f() {}", "error"],
    ["@backDeployed(before: -) func f() {}", "error"],
    ["@backDeployed(before: = 10) func f() {}", "error"],
    ["@backDeployed(before: -> 10) func f() {}", "error"],
    ["@available(- 10, *) func f() {}", "error"],
  ]);
});

test("Back deployment attributes require a platform version", () => {
  const fn = "function_declaration";
  assertStatements([
    ["@backDeployed(before: *, iOS 17, macOS 11.0.1) func f() {}", fn],
    ["@backDeployed(before: *) func f() {}", "error"],
    ["@backDeployed(before: macOS 12, iOS) func f() {}", "error"],
    ["@backDeployed(before: macOS 1e1) func f() {}", "error"],
    ["@backDeployed(before: macOS 11,) func f() {}", "error"],
    ["@_backDeploy(before: macOS 12) func f() {}", fn],
    ["@_spi_available(macOS 12.1, *) func f() {}", fn],
  ]);
});

test("Specialization attributes require a where clause", () => {
  const fn = "function_declaration";
  const property = (attribute) =>
    `extension Array { var x: Int { @${attribute} get { 1 } } }`;
  assertStatements([
    [
      "@specialized(where T == Int, U == A) func f<T, U>(_ x: T, _ y: U) {}",
      fn,
    ],
    [
      "@_specialize(exported: true, availability: macOS 11, *; where T: _Trivial(64, 8), U == Int) func f() {}",
      fn,
    ],
    ["@specialized(kind: full, where T == Int) func f() {}", "error"],
    ["@specialized(where T: _Trivial(64)) func f() {}", "error"],
    ["func f<T>(_ x: T) where T: _Trivial(64) {}", "error"],
    [property("specialized(where Element == Int)"), "extension_declaration"],
    ["@specialized func f() {}", "error"],
    ["@specialized() func f() {}", "error"],
    ["@specialized(where T == Int,) func f() {}", "error"],
    ["@A(where T == Int) func f() {}", "error"],
    ["func f(_ x: @specialized(where T == Int) A) {}", "error"],
    ["@differentiable(reverse, wrt: (a, b) where T: A) func f() {}", fn],
    [property("differentiable(where Element: A)"), "extension_declaration"],
    ["@differentiable func f() {}", fn],
    ["@differentiable(reverse, where T: A) func f() {}", "error"],
    ["@differentiable(reverse,) func f() {}", "error"],
    ["func f(_ x: @differentiable(reverse) (A) -> B) {}", fn],
    ["func f(_ x: @differentiable(A)->B) {}", fn],
    ["func f(_ x: @differentiable(reverse where T: A) B) {}", "error"],
  ]);
});

test("Attributes that refer to declarations take any balanced tokens", () => {
  const fn = "function_declaration";
  assertStatements([
    ["@derivative(of: init(_:), wrt: (a, b)) func f() {}", fn],
    ["@derivative(of: A.subscript(_:).get) func f() {}", fn],
    ["@transpose(of: M::==(_:_:), wrt: 0) func f() {}", fn],
    ["@_dynamicReplacement(for: subscript(_:)) func f() {}", fn],
    ["@_dynamicReplacement(for: a(where:)) func f() {}", fn],
    ["@_dynamicReplacement(for: where(_:)) func f() {}", fn],
    ["@_specialize(target: where(_:), where T == A) func f<T>() {}", fn],
    ["@derivative(of: A.where) func f() {}", fn],
    ["@_implements(P<A>, ==(_:_:)) func f() {}", fn],
    ["@_lifetime(self: borrow a, copy b) func f() {}", fn],
    ["let x: @_lifetime(&a) (A) -> B", "constant_declaration"],
    ["@derivative func f() {}", "error"],
    ["@derivative() func f() {}", "error"],
    ["@derivative(of: [a) func f() {}", "error"],
    ["@A(subscript(_:)) func f() {}", "error"],
    ["@A(borrow a) func f() {}", "error"],
  ]);
});

test("Built-in attributes precede types, declarations or both", () => {
  const alias = "typealias_declaration";
  assertStatements([
    ["struct S: @unchecked @retroactive P {}", "struct_declaration"],
    ["typealias F = @unchecked (Int) -> Void", alias],
    ["@unchecked func f() {}", "error"],
    ["typealias F = () -> @autoclosure @escaping () -> Int", alias],
    ["@escaping func f() {}", "error"],
    ["let a: @nonisolated A", "constant_declaration"],
    ["@nonisolated func f() {}", "error"],
    ["typealias F = @preconcurrency @unsafe () -> Void", alias],
    ["@preconcurrency @unsafe func f() {}", "function_declaration"],
    ["let a: @safe A", "error"],
    ["let a: @c A", "error"],
    ["struct S: @used P {}", "error"],
  ]);
});

test("@concurrent and other bare attributes take no arguments on declarations or types", () => {
  const alias = "typealias_declaration";
  const fn = "function_declaration";
  assertStatements([
    ["typealias F = @concurrent()async->Int", alias],
    ["func f(_ g: @escaping @concurrent(Int) async throws -> Void) {}", fn],
    ["let _ = Array<@`concurrent`()async->Int>()", "constant_declaration"],
    ["@concurrent func f() async {}", fn],
    ["@concurrent() func f() async {}", "error"],
    ["typealias F = @concurrent(1) () async -> Int", "error"],
    ["typealias F = @M.concurrent(1) () async -> Int", alias],
    ["@concurrent::A(1) func f() async {}", fn],
    ["typealias F = @concurrent::A() () async -> Int", alias],
    ["let f = { @concurrent() () async -> Int in 1 }", "error"],
    ["let f = { @concurrent() throws -> Int in 1 }", "error"],
    ["typealias F = (@noDerivative()->A, @_noMetadata()->B) -> C", alias],
    ["typealias F = @_addressable()->A", alias],
    ["typealias F = @_local A", alias],
    ["typealias F = @noDerivative(a) A", "error"],
    ["@noDerivative() func f() {}", "error"],
    ["@_local func f() {}", "error"],
  ]);
});

test("Type modifiers with an attached tuple remain calls in an array literal", () => {
  const source = "let a = [isolated(x), nonisolated(x), each(x), sending(x)]";
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root.descendantsOfType("call_expression").map((node) => node.text),
    ["isolated(x)", "nonisolated(x)", "each(x)", "sending(x)"],
  );
});

test("Repairing a function type restores the specialized call", () => {
  const parser = createParser();
  const broken = parser.parse("f<(Int)x 1\n> c -> String>()");
  assert.equal(broken.rootNode.hasError, true);
  broken.edit({
    startIndex: 7,
    oldEndIndex: 14,
    newEndIndex: 7,
    startPosition: { row: 0, column: 7 },
    oldEndPosition: { row: 1, column: 3 },
    newEndPosition: { row: 0, column: 7 },
  });
  const source = "f<(Int) -> String>()";
  const repaired = parser.parse(source, broken).rootNode;
  assert.equal(repaired.hasError, false);
  assert.equal(repaired.toString(), parser.parse(source).rootNode.toString());
  const call = repaired.namedChild(0);
  assert.equal(call?.type, "call_expression");
  assert.equal(call?.namedChild(0)?.type, "specialized_expression");
});

test("Vertical tabs and form feeds separate tokens without changing operator fixity", () => {
  const parser = createParser();
  for (const source of ["a\v+b", "a\f+b", "a\n\v+b", "a + b", "a + b"]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, JSON.stringify(source));
    assert.equal(root.firstNamedChild?.type, "infix_expression", source);
  }
  for (const source of [
    "a +\vb",
    "a +b",
    "let x =\f1",
    "f(\v-a)",
    "\v-a",
    "let x = 1\ve5",
    "let x = 0x1\v.8p1",
    "#if \v!A\n#endif",
    "#if swift(\v>=6)\n#endif",
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, true, JSON.stringify(source));
  }
});

test("Only the digits of a fraction can touch a following word", () => {
  assertStatements([
    ["let a = 1.5as B", "constant_declaration"],
    ["let a = 1as B", "error"],
    ["let a = 1_as B", "error"],
    ["let a = 0b1as B", "error"],
    ["let a = 0x1p2as B", "error"],
    ["let a = 1.5e3as B", "error"],
    ["let a = 1e", "error"],
    ["let a = 1e+", "error"],
    ["let a = 0x1p", "error"],
  ]);
});

test("The exponent of a hexadecimal fraction needs digits after its sign", () => {
  assertStatements([
    ["let a = 0x1.fp-2", "constant_declaration"],
    ["let a = 0x1.fp", "constant_declaration"],
    ["let a = 0x1.f - p", "constant_declaration"],
    ["let a = 0x1.fp-b", "error"],
    ["let a = 0x1.fp+", "error"],
  ]);
});

test("A tuple index is a decimal number without separators", () => {
  assertStatements([
    ["a.0", "member_expression"],
    ["a.01.2.b", "member_expression"],
    ["1.0.2", "member_expression"],
    ["1\n.0", "member_expression"],
    ["1\n#if A\n.0\n#endif", "postfix_compilation_expression"],
    ["\\A.0.1", "key_path_expression"],
    ["a.0x1", "error"],
    ["a.0b1.b", "error"],
    ["a.0_1", "error"],
  ]);
});

test("Characters from U+3021 start a name and continue an operator while U+FFF9 does neither", () => {
  const parser = createParser();
  const root = parser.parse("let 〡 = ￸ +〡 b").rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root
      .descendantsOfType(["identifier", "infix_operator"])
      .map((node) => node.text),
    ["〡", "￸", "+〡", "b"],
  );
  assert.equal(parser.parse("let ￹ = 1").rootNode.hasError, true);
});

test("Only extended regex delimiters isolate control characters from Swift operators", () => {
  const parser = createParser();
  for (const [source, hasError] of [
    ["#/ \ta/#", false],
    ["#/\na\tb\n/#", false],
    ["#/a\tb/#", false],
    ["/a\tb/", true],
    ["/a\u0001b/", true],
    ["#/a\u0001b/#", false],
    ["#/\na\u0001b\n/#", false],
    ["#/\u007f/#", false],
    ["/\ta/", true],
    ["/a\t/", true],
    ["(/a\nb/)", true],
    ["#/a\rb/#", true],
    ["#/\\\u007f/#", true],
  ]) {
    assert.equal(
      parser.parse(`let r = ${source}`).rootNode.hasError,
      hasError,
      JSON.stringify(source),
    );
  }
  assertStatements([
    ["/a\t+ b/", "infix_expression"],
    ["/a\f+b/", "infix_expression"],
    ["#/a\t+ b/#", "regex_literal"],
  ]);
});

test("A regex control prefix takes one ASCII character, and a line break only in a multiline body", () => {
  const parser = createParser();
  for (const { source, character } of [
    { source: "#/\\cA/#", character: "A" },
    { source: "#/\\c//#", character: "/" },
    { source: "#/\\C-\\x/#", character: "\\" },
    { source: "/\\M-\\C- a/", character: " " },
    { source: "/\\c\0/", character: "\0" },
    { source: "#/\n\\c\t\n/#", character: "\t" },
    { source: "#/\n\\c\n/#", character: "\n" },
    { source: "#/\n[\\M-\r\n]\n/#", character: "\r\n" },
    { source: "#/\\c\t/#", character: "\t" },
    { source: "#/\n(?-x:\\c\n)\n/#", character: null },
    { source: "#/\\c\u00e9/#", character: null },
    { source: "#/\\cA\u0301/#", character: null },
  ]) {
    const root = parser.parse(`let r = ${source}`).rootNode;
    const nodes = root.descendantsOfType("regex_control_character");
    assert.deepEqual(
      root.hasError ? null : nodes.map((node) => node.text),
      character && [character],
      JSON.stringify(source),
    );
  }
});

test("The token behind a closing angle bracket separates generic arguments from comparisons", () => {
  assertStatements([
    ["A<\nB,\nC\n>(nil)", "call_expression"],
    ["a <b>(c)", "call_expression"],
    ["a(b:)<c>(d)", "call_expression"],
    ["A<(a < b, c > .d)>(x)", "call_expression"],
    ["A<(B) ->/**/ C>(x)", "call_expression"],
    ["A<(B) ->// c\nC>(x)", "call_expression"],
    ["A<b<c, d> . e>(x)", "call_expression"],
    ["A<b<c, d>\n./**/e>(x)", "call_expression"],
    ["A<b<c, d>. e>(x)", "error"],
    ["a<b> ./**/c", "member_expression"],
    ["A<B&/**/C>(x)", "call_expression"],
    ["A<B /**/&/**/ C>(x)", "call_expression"],
    ["A<B /**/&C>(x)", "error"],
    ["A<@Sendable()->B>(x)", "call_expression"],
    ["A<@C()->B>(x)", "error"],
    ["a<b\n>?.c", "member_expression"],
    ["a<b>\nlet c = d", "specialized_expression", "constant_declaration"],
    [
      "a<b, c>\n#if D\n#endif",
      "specialized_expression",
      "conditional_compilation_block",
    ],
    ["#if D\na<b, c>()\n#endif", "conditional_compilation_block"],
    ["#if D\na<b, c>\n#endif", "error"],
    ["a\n#if D\n.b<c>\n#else\n.d\n#endif", "error"],
    [
      "a <b>\ninfix operator +",
      "specialized_expression",
      "operator_declaration",
    ],
    ["switch a { case b: c <d> default: e }", "switch_statement"],
    ["struct S {\nvar a = b<C>\ninit() {} }", "struct_declaration"],
    ["a<b< -1>>(c)", "call_expression"],
    ["a<b<-1>>(c)", "infix_expression"],
    ["a<b & ~c>(d)", "call_expression"],
    ["a<b & ~(c)>(d)", "infix_expression"],
    ["a<b::class>(c)", "infix_expression"],
    ["a<b, c> &/**/d", "infix_expression"],
    ["a<b>c", "infix_expression"],
    ["1<c>(d)", "infix_expression"],
    [".a<b>(c)", "infix_expression"],
    [".a(b:)<c>(d)", "infix_expression"],
    ["a.self<b>(c)", "infix_expression"],
    ["\\A.self<B>(c)", "infix_expression"],
    ["\\A.B::self<C>(d)", "key_path_expression"],
    ["\\A.b(c:)<D>(e)", "key_path_expression"],
    ["a\n#if A\n.b(c:)<D>(e)\n#endif", "postfix_compilation_expression"],
    ["A<@B <C> D>(x)", "call_expression"],
  ]);
});

test("The first token of a line continues or ends the statement above it", () => {
  assertStatements([
    ["a\n(b)", "identifier", "parenthesized_expression"],
    ["a\n[b]", "identifier", "array_literal"],
    ["a\n{ b }", "trailing_closure_call"],
    ["a { b }\nc: { d }", "trailing_closure_call"],
    ["do { break\n{ didSet } }", "do_statement"],
    ["a\n./**/b", "member_expression"],
    ["a\n+ b", "infix_expression"],
    ["a\n+b", "identifier", "prefix_expression"],
    ["a\n/^/\nb", "infix_expression"],
    ["a\n/::b/", "identifier", "regex_literal"],
    ["a\n/:b/", "error"],
    ["let a: B\n/^/\nb", "constant_declaration", "regex_literal", "identifier"],
    ["a\n? b : c", "conditional_expression"],
    ["a\nas B", "infix_expression"],
    ["a\nasB", "identifier", "identifier"],
    ["try\na", "try_expression"],
    ["consume\na", "identifier", "identifier"],
    ["consume\n$0", "identifier", "identifier"],
    ["f(consume\n$0)", "error"],
    ["if a { b }\n./**/c", "if_statement", "implicit_member_expression"],
    ["let a: B\n.C", "constant_declaration"],
    ["let a: some\nB", "constant_declaration"],
    ["let a: B\n?", "error"],
    ["func f() throws\n(E) {}", "function_declaration"],
    ["func f()\n->/**/A {}", "function_declaration"],
    ["func f()\n->/a/ {}", "error"],
    ["class A: B, {}", "error"],
  ]);
});

test("Comments beside an operator act as whitespace", () => {
  assertStatements([
    ["a */**/b", "infix_expression"],
    ["a *// c\nb", "infix_expression"],
    ["a+*/b", "error"],
    ["f(!/**/a)", "error"],
    ["a as?B", "infix_expression"],
    ["a as ? B", "error"],
    ["a asB", "error"],
  ]);
});

test("Only a bare regex ending in a star separates the next operator", () => {
  for (const operand of ["/a*/", "/a\\*/", "/^a*/", "+/a*/", "/(a)*/"]) {
    assertStatements([
      [`${operand}+ b`, "infix_expression"],
      [`${operand}+b`, "error"],
    ]);
  }
  for (const operand of ["/a/", "/a*?/", "#/a*/#", "(/a*/)"]) {
    assertStatements([
      [`${operand}+b`, "infix_expression"],
      [`${operand}+ b`, "error"],
    ]);
  }
  assertStatements([
    ["/a*/!= b", "infix_expression"],
    ["/a*/!", "error"],
    ["/a*/? x : y", "conditional_expression"],
    ["/a*/(b)", "call_expression"],
    ["/a*/[0]", "subscript_expression"],
    ['"\\(/a*/+ b)"', "string_literal"],
  ]);
});

test("Reserved words name arguments, members and macros but not values", () => {
  assertStatements([
    ["f(default: a, in: b)", "call_expression"],
    ["f(any: a, some: b, await: c)", "call_expression"],
    ["f(inout: a)", "error"],
    ["f(a).default", "member_expression"],
    ["try! a.try!", "try_expression"],
    ["a.try?.b", "member_expression"],
    ["M::try! + 1", "infix_expression"],
    ["\\S.try?", "key_path_expression"],
    ["#default(a)", "macro_expansion"],
    ["f(in)", "error"],
    ["let default = a", "error"],
    ["$a(b:)", "compound_name_expression"],
    ["$0(b:)", "error"],
    ["a.1(b:)", "error"],
  ]);
});

test("A closure signature may hold brackets, variadic types and line breaks", () => {
  const root = createParser().parse(`
    f { [a = "]"] in b }
    f { [a = #/]/#] in b }
    f { (a: B...) in c }
    f { a
      in b }
    f { a async throws -> B in c }
    f { @A <B>.C (a) in b }
    f { (a, b) }
    f { [a] }
    f { a->-> }
  `).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root
      .descendantsOfType("closure_expression")
      .map((node) => node.firstNamedChild?.type),
    [
      ...Array(6).fill("closure_signature"),
      "tuple_expression",
      "array_literal",
      "postfix_expression",
    ],
  );
});

test("A slash in a closure signature follows the bracket rules of an operator", () => {
  assertStatements([
    ["f { [a = /b] in c }", "trailing_closure_call"],
    ['f { [a = /"]"] in c }', "trailing_closure_call"],
    ["f { [a = b(/]/)] in c }", "trailing_closure_call"],
    ["f { [a = { /b}/ }] in c }", "trailing_closure_call"],
    ["f { @A(/b) c in d }", "trailing_closure_call"],
    ["f { [a = /b]/] in c }", "error"],
  ]);
});

test("The lookahead over a closure signature reads the text of a regex as tokens", () => {
  assertStatements([
    ["f { [a = /`/] in b }", "trailing_closure_call"],
    ["f { [a = /`/, b = /`/] in c }", "trailing_closure_call"],
    ["f { [a = /[`]/] in b }", "trailing_closure_call"],
    ["f { [a = /((`))/] in b }", "trailing_closure_call"],
    ["f { [a = /[`]`]/] in b }", "trailing_closure_call"],
    ["f { [a = b/`c/d]`] in e }", "trailing_closure_call"],
    ["f { [a = / `b]/`] in c }", "error"],
    ["f { [a = /`]/] in b }", "error"],
    ["f { [a = (/`/), b = /`/] in c }", "error"],
    ["f { [a = /b/`c`] in d }", "error"],
    ['f { [a = /"/] in b }', "error"],
    ["f { [a = /'/] in b }", "error"],
    ["f { [a = /[(]/] in b }", "error"],
    ["if a { /`/ } {}", "if_statement"],
    ["if a { b(/`/) }.c {}", "if_statement"],
    ["f { @A(/`/) b in c }", "trailing_closure_call"],
  ]);
});

test("Two adjacent dots can introduce the first named key path component", () => {
  assertStatements([
    ["\\..a", "key_path_expression"],
    ["\\ ..a", "key_path_expression"],
    ["\\S..a", "key_path_expression"],
    ["\\S /* gap */\n..self", "key_path_expression"],
    ["\\(S, T)..1", "key_path_expression"],
    ["\\S<T>.Nested..a", "key_path_expression"],
    ["\\. .a", "error"],
    ["\\.. a", "error"],
    ["\\..[0]", "error"],
    ["\\..", "error"],
    ["\\.a..b", "infix_expression"],
    ["\\..a..b", "infix_expression"],
    ["\\S..a...b", "infix_expression"],
  ]);
});

test("A qualified key path root requires a member after the double dot", () => {
  assertStatements([
    ["\\A.B ..a", "key_path_expression"],
    ["\\A.B?..self", "key_path_expression"],
    ["\\A.B .. a", "error"],
    ["\\A.B..", "error"],
    ["\\A.B..[0]", "error"],
    ["\\A.B..\na", "error"],
    ["\\A.B<T>.C /* gap */ .. a", "error"],
    ["\\A.B::C..// gap\na", "error"],
    ["\\A.B..a .. b", "infix_expression"],
    ["\\.A.B .. a", "infix_expression"],
  ]);
});

test("Tuple elements, subscripts and calls cannot form a key path root", () => {
  assertStatements([
    ["\\A.B.0.b", "key_path_expression"],
    ["\\A.B.0 .. b", "error"],
    ["\\A.B.0..b", "error"],
    ["\\A.B.0..", "error"],
    ["\\A.B[0] .. b", "error"],
    ["\\A[0]..b", "error"],
    ["\\A.B() .. b", "error"],
    ['\\A.B[foo("]")] .. b', "error"],
    ['\\A.B[".."].b', "key_path_expression"],
    ["\\A.B ? .a..b : c", "conditional_expression"],
    ["\\A.B\n[0]..a", "key_path_expression", "infix_expression"],
    ["\\.B.0 .. b", "infix_expression"],
    ["\\A..B.0 .. b", "infix_expression"],
    ["(\\A.B.0) .. b", "infix_expression"],
    ["\\A.[0] .. b", "infix_expression"],
  ]);
});

test("A dot operator after a key path needs a complete path before it", () => {
  assertStatements([
    ["\\A.B...a", "error"],
    ["\\A.B/*c*/...a", "error"],
    ["\\A.B ... a", "error"],
    ["\\A.B..<a", "error"],
    ["\\A.B ..< a", "error"],
    ["\\A..B..<a", "infix_expression"],
    ["\\.B...a", "infix_expression"],
    ["(\\A.B)...a", "infix_expression"],
    ["\\A.B .+ a", "error"],
    ["\\A[0].+a", "error"],
    ["\\.B .+ a", "infix_expression"],
  ]);
});

test("A postfix operator needs parentheses around a key path", () => {
  assertStatements([
    ["\\A.b%", "error"],
    ["\\A.b?%", "error"],
    ["\\A[b]%.c", "error"],
    ["(\\A.b)%", "postfix_expression"],
    ["\\A.b!", "key_path_expression"],
    ["\\A.b<c", "infix_expression"],
    ["\\A.B<C>.d", "key_path_expression"],
  ]);
});

test("Only the first component of a key path can omit its name", () => {
  assertStatements([
    ["\\A[b]", "key_path_expression"],
    ["\\A.?.b", "key_path_expression"],
    ["\\[A].[b]?.c", "key_path_expression"],
    ["\\A.b.c(d:)", "key_path_expression"],
    ["\\.b.[c]", "error"],
    ["\\.b.?", "error"],
    ["\\A", "error"],
    ["\\A?\n.[b]", "key_path_expression"],
    ["\\A?\n[b]", "error"],
  ]);
});

test("A key path takes a closure only where more of the expression follows it", () => {
  assertStatements([
    ["\\A.b { }.c", "key_path_expression"],
    ["\\A.b() { } { }.c", "key_path_expression"],
    ["\\A.[b] { } { }.c", "key_path_expression"],
    ["\\A.b { } { }.c", "error"],
    ["\\A.b? { } { }.c", "error"],
    ["a = switch \\A.b { } { default: c } as T", "infix_expression"],
    ["\\A.b\n{ } + c", "infix_expression"],
    ["f(\\A.b\n{ }, c)", "call_expression"],
    ["a ? \\A.b { } : c", "conditional_expression"],
    ["\\A.b { }", "error"],
    ["f(\\A.b { })", "error"],
    ["\\A.b { }\n.c", "error"],
    ["\\A.b {\n}.c", "error"],
    ["\\A.b { }..c", "error"],
    ["var x: A = \\A.b\n{ didSet { } }", "variable_declaration"],
  ]);
});

test("The names before an unnamed key path component form the root type", () => {
  const parser = createParser();
  for (const { source, root, components } of [
    { source: "\\A.B.[c]", root: "A.B", components: [".[c]"] },
    { source: "\\A.B<C>.[d].e", root: "A.B<C>", components: [".[d]", ".e"] },
    { source: "\\A.B?.?.c", root: "A.B?", components: [".?", ".c"] },
    { source: "\\A.B\v?.?.c", root: "A.B\v?", components: [".?", ".c"] },
    { source: "\\A.B .![c]", root: "A.B", components: [".![c]"] },
    { source: "\\A.B?.c", root: "A", components: [".B?", ".c"] },
  ]) {
    const tree = parser.parse(source).rootNode;
    assert.equal(tree.hasError, false, source);
    const [type, ...rest] = tree.namedChild(0)?.namedChildren ?? [];
    assert.equal(type.text, root, source);
    assert.deepEqual(
      rest.map((node) => node.text),
      components,
      source,
    );
  }
});

test("Version comparisons determine which clauses need valid syntax", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if false\nlet x =\n#endif", "error"],
    ["#if swift(>=6.4.4)\nlet x =\n#endif", "error"],
    ["#if swift(>=6.4.5)\nlet x =\n#endif", block],
    ["#if swift(>=\v7)\nlet x =\n#endif", block],
    ["#if compiler(<\f /* gap */ 6)\nlet x =\n#endif", block],
    ["#if compiler(<6.4.4)\nlet x =\n#endif", block],
    ["#if compiler(<6.4.5)\nlet x =\n#endif", "error"],
    ["#if _compiler_version(>=6.4.5)\nlet x =\n#endif", block],
    ['#if _compiler_version("6004.*.4")\nlet x =\n#endif', "error"],
    ['#if _compiler_version("6004.*.5")\nlet x =\n#endif', block],
    ["#if swift(>=6.4.4.1)\nlet x =\n#endif", block],
    ["#if !compiler(<7)\nlet x =\n#endif", block],
    ["#if swift(>=7)\n#else\nlet x =\n#endif", "error"],
    ["#if true\n#elseif swift(>=7)\nlet x =\n#endif", "error"],
    ["#if false\n#elseif swift(>=7)\nlet x =\n#endif", block],
    ["#if swift(>=6)\n#elseif true\nlet x =\n#else\n}\n#endif", block],
    ["#if swift(>=7)\n#elseif false\nlet x =\n#endif", "error"],
    ["#if swift(>=6)\n#elseif swift(7)\n#endif", "error"],
    ["#if false\n#if compiler(>=6)\nlet x =\n#endif\n#endif", block],
    ["#if false\n#if compiler(6)\nlet x =\n#endif\n#endif", block],
    ["#if swift(>=7)\n#if X\n#endif", "error"],
    ["#if swift(>=7)\na ##elseif swift(>=7)\nb ###endif", block],
    ["#if swift(>=7)\nlet x =\n#endif\nlet y =", "error"],
  ]);
});

test("Version guards account for conjunctions, disjunctions and unknown platform queries", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if DEBUG && swift(>=6)\nlet x =\n#endif", block],
    ["#if DEBUG || swift(>=7)\nlet x =\n#endif", "error"],
    ["#if swift(>=6) || DEBUG\n#else\nlet x =\n#endif", block],
    ["#if A\n#if swift(>=6) || DEBUG\nlet x =\n#endif\n#endif", "error"],
    ["#if (swift(>=7)\n|| compiler(<6)) && true\nlet x =\n#endif", block],
    ["#if false || swift(>=7) && true\nlet x =\n#endif", "error"],
    ["#if os(macOS) && swift(>=7)\nlet x =\n#endif", block],
    ["#if os(macOS) && swift(>=6)\nlet x =\n#endif", "error"],
    ["#if swift(>=7) || canImport(M)\nlet x =\n#endif", "error"],
    ["#if/**/swift(>=7) // next version\n||\n#endif", block],
    ["#if compiler(>=7) /*\n*/ let x =\n#endif", block],
  ]);
});

test("An inactive body ends only at a sibling directive outside nested source", () => {
  const body = [
    "// #endif",
    "/* #else /* #endif */ */",
    'let a = "#elseif"',
    'let b = ##"""\n#endif\n"""##',
    "let c = #/\n#else\n/#",
    "let d = `#endif`",
    "#if Future(2)\n{\n#else\n}\n#endif",
  ].join("\n");
  const root = createParser().parse(
    `#if swift(>=7)\n  ${body}   \n#else\nlet x = 1\n#endif`,
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root.descendantsOfType("inactive_code").map((node) => node.text),
    [body],
  );
  assert.deepEqual(
    root.descendantsOfType("constant_declaration").map((node) => node.text),
    ["let x = 1"],
  );
});

test("An inactive branch preserves its surrounding syntactic context", () => {
  const cases = [
    [
      "enum E {\n#if swift(>=7)\ncase {\n#else\ncase x\n#endif\n}",
      "if_directive",
      "case {",
    ],
    [
      "switch 1 {\n#if swift(>=7)\ncase (\n#endif\ndefault: break\n}",
      "conditional_switch_cases",
      "case (",
    ],
    [
      "switch 1 {\ncase 0: a\n#if swift(>=7)\n#if A\n@unknown default\n#endif\n#endif\n}",
      "conditional_switch_cases",
      "#if A\n@unknown default\n#endif",
    ],
    [
      "switch 1 {\ncase 0: a\n#if swift(>=7)\ncase (\n#endif\n#if A\n#endif\ndefault: b\n}",
      "conditional_switch_cases",
      "case (",
    ],
    [
      'switch 1 {\ncase 0: a\n#if A\n#warning("b")\n#if swift(>=7)\ncase (\n#endif\n#endif\n}',
      "if_directive",
      "case (",
    ],
    [
      "switch 1 {\ncase 0: a\n#if swift(>=7)\nlet x =\n#endif\ndefault: b\n}",
      "if_directive",
      "let x =",
    ],
    [
      "func f() {\na\n#if swift(>=7)\ncase (\n#endif\n}",
      "if_directive",
      "case (",
    ],
    [
      "let v = x\n#if swift(>=7)\n.bad(\n#else\n.good()\n#endif",
      "conditional_postfix_block",
      ".bad(",
    ],
    [
      "func f(\n#if swift(>=7)\n@bad(\n#endif\nx:Int){}",
      "if_directive",
      "@bad(",
    ],
    [
      "#if swift(>=7)\n@A func f() {}\n#endif",
      "if_directive",
      "@A func f() {}",
    ],
    [
      "var x: A { _read {\n#if swift(>=7)\nyield &\n#else\nyield value\n#endif\n} }",
      "if_directive",
      "yield &",
    ],
  ];
  const parser = createParser();
  for (const [source, owner, text] of cases) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root
        .descendantsOfType("inactive_code")
        .map((node) => [node.parent?.type, node.text]),
      [[owner, text]],
      source,
    );
  }
});

test("Skipped attributes stay with the declaration when the whole block is an attribute list", () => {
  const func = "function_declaration";
  assertStatements([
    [
      "#if swift(>=7)\n@A\n#elseif compiler(>=8)\n@B\n#endif\nfunc f() {}",
      func,
    ],
    ["#if swift(>=7)\n@A\n#elseif (A ||\nB)\n@B\n#endif\nfunc f() {}", func],
    [
      "#if swift(>=7)\n@A\n#else\nfunc g() {}\n#endif\nfunc f() {}",
      "conditional_compilation_block",
      func,
    ],
    ["@A\n#if swift(>=7)\nlet x =\n#endif\nfunc f() {}", func],
    [
      "struct S {\n@A\n#if swift(>=7)\nlet x =\n#endif\nfunc f() {}\n}",
      "struct_declaration",
    ],
    [
      "#if A\n#elseif swift(>=7)\n@A\n#endif\n#a { b }",
      "trailing_closure_call",
    ],
    [
      "struct S { var a: A {\n#if swift(>=7)\n@A\n#endif\nmutating get { b } } }",
      "struct_declaration",
    ],
    [
      "#if swift(>=7)\n@A\n#endif\nf()",
      "conditional_compilation_block",
      "call_expression",
    ],
    ["#if swift(>=7)\n@A\n#endif\nprefix operator +", "operator_declaration"],
    ["#if swift(>=7)\n@A #endif", "conditional_compilation_block"],
    [
      "#if swift(>=7)\n@A #endif\nfunc f() {}",
      "conditional_compilation_block",
      func,
    ],
    ["#if swift(>=7)\n@A /*\n*/ #endif\nfunc f() {}", func],
    ["#if A\n@B #endif\nfunc f() {}", "error"],
    ["struct S {\n#if A\n@B #endif\nfunc f() {}\n}", "error"],
    ["func f(\n#if A\n@B #endif\na: A) {}", func],
    ["#if A\n#elseif swift(>=7)\n@A\n#endif", "conditional_compilation_block"],
    ["struct S {\n#if A\n#elseif swift(>=7)\n@A\n#endif\n}", "error"],
  ]);
});

test("The lexer checks the first literal and finds the next clause past skipped tokens", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ['#if swift(>=7)\n"unterminated\n#endif', "error"],
    ['#if swift(>=7)\nlet x = "unterminated\n#endif', block],
    ['#if swift(>=7)\n"\\q"\n#endif', "error"],
    ["#if swift(>=7)\n'a'\n#endif", "error"],
    ["#if swift(>=7)\nlet x = '/*'\n#endif", block],
    ["#if swift(>=7)\nlet x = #/\n#endif", block],
    ["#if swift(>=7)\nlet x = #/ #endif\n#endif", block],
    ["#if swift(>=7)\nlet x = #/\n// #endif\n#endif", block],
    ["#if swift(>=7)\nlet x = #/\n#if A\n#endif\n#endif", block],
    ["#if swift(>=7)\nlet x = #/\n/*\n/#\n#endif", block],
    ["#if swift(>=7)\nlet x = `a /* b`\n#endif", block],
    ["#if swift(>=7)\nlet x = `a /*\n#endif\n*/\n#endif", block],
    ['#if swift(>=7)\nlet x = """a\n#endif\n"""\n#endif', block],
    ['#if swift(>=7)\nlet x = #"""a\n#endif\n"""#\n#endif', block],
    ['#if swift(>=7)\nlet x = #"""a\\#\n#endif\n"""#\n#endif', block],
    ['#if swift(>=7)\nlet x = #"""a"#\n#endif', block],
    ['#if swift(>=7)\nlet x = """\n\\("\n#endif\n"""\n#endif', block],
  ]);
});

test("Skipped source keeps line controls in inactive code without creating empty leaves", () => {
  const block = "conditional_compilation_block";
  const location = "source_location_directive";
  assertStatements([
    [
      '#if swift(>=7)\n#sourceLocation(file: "x", line: 1)\n#endif\n#sourceLocation()\n',
      block,
      location,
    ],
    [
      '#sourceLocation(file: "x", line: 1)\n#if compiler(>=7)\n#sourceLocation()\n#endif\n#sourceLocation()\n',
      location,
      block,
      location,
    ],
  ]);
  const root = createParser().parse(
    "#if swift(>=7)\r\n  \r\n#else\r\n#endif",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.equal(root.descendantsOfType("inactive_code").length, 0);
});

test("Compilation conditions stay on one line and combine only known operators", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if A && (B\n|| C)\n#endif", block],
    ["a\n#if (A\n|| B)\n.c\n#endif", "postfix_compilation_expression"],
    ["#if swift(>=5.9.1.2) // a\n#endif", block],
    ["#if canImport(A.B, _version: 1.2.3.4)\n#endif", block],
    ["#if canImport(A, _version: -1)\n#endif", block],
    ["#if canImport(A, _version: +1.2)\n#endif", block],
    ["#if canImport(A, _version: - 1)\n#endif", "error"],
    ["#if canImport(A, _version: >=1)\n#endif", "error"],
    ["#if swift(-1)\n#endif", "error"],
    ["#if $a && !$0\n#endif", block],
    ["#if (swift(>=7),) && A\na b\n#endif", block],
    ["#if (_: A)\n#endif", "error"],
    ["#if A /*\n*/ a\n#endif", block],
    ["#if A/*\n*/@B\n#endif\nfunc f() {}", "function_declaration"],
    ["#if/**/A\na #endif", block],
    ["#if A &&\nB\n#endif", "error"],
    ["#if A + B\n#endif", "error"],
    ["#if !/**/A\n#endif", "error"],
    ["#if A a\n#endif", "error"],
    ["#if A\n#endif a", "error"],
    ["#if A\n#endif /* b */ a", "error"],
    ["#if A\n#endif /* b */\na", block, "identifier"],
    ["#ifA\n#endif", "error"],
    ["#ifé\n#elseif$A\n#endif", block],
    ["#if A\n#elseé\n#endif", "error"],
  ]);
});

test("Evaluated compilation predicates each have a fixed argument shape", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if os(macOS,) && arch(arm64)\n#endif", block],
    ["#if hasFeature(A) || hasAttribute(main)\n#endif", block],
    ["#if objectFormat(ELF) && _ptrauth(_arm64e)\n#endif", block],
    ["#if hasFeature($A) || hasAttribute($0)\n#endif", block],
    ["#if `objectFormat`($A) && canImport($A.B)\n#endif", block],
    ["#if _compiler_version(<5.9.1,)\n#endif", block],
    ['#if _compiler_version("5.9")\n#endif', block],
    ["#if canImport(A.B, _underlyingVersion: 2)\n#endif", block],
    ["#if X(Y)\n#endif", "error"],
    ["#if os(iOS, macOS)\n#endif", "error"],
    ['#if os("macOS")\n#endif', "error"],
    ["#if arch(a.b)\n#endif", "error"],
    ["#if objectFormat(42)\n#endif", "error"],
    ["#if _ptrauth(key: _arm64e)\n#endif", "error"],
    ["#if _compiler_version(5.9)\n#endif", "error"],
    ["#if _compiler_version(>5.9)\n#endif", "error"],
    ['#if _compiler_version("abc")\n#endif', "error"],
    ['#if _compiler_version("6004.*.1000")\n#endif', "error"],
    ["#if canImport(A, wrong: 1.0)\n#endif", "error"],
    ["#if canImport(A, `_version`: 1.2)\n#endif", "error"],
    ["#if `canImport`(A, `_underlyingVersion`: 2)\n#endif", "error"],
    ["#if swift(6.0)\n#endif", "error"],
    ["#if compiler(abc)\n#endif", "error"],
  ]);
});

test("Bit width queries take an underscore followed by a decimal integer", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if _hasAtomicBitWidth(_64)\n#endif", block],
    ["#if `_hasAtomicBitWidth`(/**/`_013`,)\n#endif", block],
    ["#if _pointerBitWidth(_9223372036854775807)\n#endif", block],
    ["#if _hasAtomicBitWidth(_9223372036854775808)\n#endif", block],
    ["#if _pointerBitWidth(`_18446744073709551616`)\n#endif", block],
    ["#if _pointerBitWidth(_)\n#endif", "error"],
    ["#if _hasAtomicBitWidth(64)\n#endif", "error"],
    ["#if _hasAtomicBitWidth(_6_4)\n#endif", "error"],
    ["#if _hasAtomicBitWidth(_64a)\n#endif", "error"],
    ["#if _pointerBitWidth(_foo)\n#endif", "error"],
    ["#if _pointerBitWidth(`_64 `)\n#endif", "error"],
  ]);
});

test("Only unevaluated terms bypass compilation predicate checks", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if swift(>=7) && unknown(A)\nlet x =\n#endif", block],
    ["#if compiler(>=6) || (unknown() && os(42))\n#endif", block],
    ["#if !swift(>=6) && (A || !unknown(x: 1, 2))\n#endif", block],
    ["#if false && swift(>=6) && unknown(A)\n#endif", block],
    ["#if swift(>=7) && foo(A && B) || compiler(<6) && bar(C)\n#endif", block],
    ["#if swift(>=7) && a.b\n#endif", block],
    ["#if a.b && swift(>=7)\n#endif", "error"],
    ["#if swift(>=6) && a.b\n#endif", "error"],
    ["#if swift(>=7) && unknown(A) || unknown(B)\n#endif", "error"],
    ["#if false && unknown(A)\n#endif", "error"],
    ["#if true || unknown(A)\n#endif", "error"],
    ["#if swift(>=7) || unknown(A)\n#endif", "error"],
    ["#if unknown(A) && swift(>=7)\n#endif", "error"],
    ["#if swift(>=7) && unknown(,)\n#endif", "error"],
    ["#if false\n#if unknown(A)\n#endif\n#endif", block],
    ["#if true\n#else\n#if [a]\n#endif\n#endif", block],
    ["#if false\n#if unknown(,)\n#endif\n#endif", "error"],
    ["#if swift(>=6)\n#elseif unknown(A)\n#endif", "error"],
    ["#if false\n#elseif swift(>=7) && unknown(A)\n#endif", block],
  ]);
});

test("Unevaluated terms are expressions whose infix operators are logical", () => {
  const block = "conditional_compilation_block";
  const term = (source) => `#if swift(>=7) && ${source}\n#endif`;
  assertStatements([
    [term("[a, b: c].d"), "error"],
    [term("[a, b].c && consume d"), block],
    [term("f(1.2.3, >=1.2)"), block],
    [term("f({ if a && b {} })"), block],
    [term("f({\n#if a\nb.c\n#endif\n})"), block],
    [term("f({\n#if a.b\n#endif\n})"), "error"],
    [term('f({\n#warning("a")\n})'), block],
    [term('f({\n#warning("a")\nb + c\n})'), "error"],
    [term("f({ _const let a = b })"), block],
    [term("f(a + b)"), "error"],
    [term("f({ if a { b + c } })"), "error"],
    [term("f({\n#if a\nb + c\n#endif\n})"), "error"],
    [term('/"/ && b'), block],
    [term('/"/ || os(macOS)'), block],
    [term('/"/ && b + c'), "error"],
    [term('/"/ || f(c)'), "error"],
  ]);
});

test("An assignment, a conditional or an arrow takes no other operator in an unevaluated term", () => {
  const block = "conditional_compilation_block";
  const term = (source) => `#if swift(>=7) && ${source}\n#endif`;
  const alone = (source) => `#if false\n#if ${source}\n#endif\n#endif`;
  assertStatements([
    [term("(a = b) && f(c ? d : e, g -> h)"), block],
    [term("f(a ? b && c : d)"), block],
    [term("f(a as B as C, d as E = f)"), block],
    [term("f({ return a -> b })"), block],
    [term("f((A...) -> B, () -> b.c())"), block],
    [term("f((inout A) throws(B & C) -> any D & E)"), block],
    [term("f(a = inout (B) -> C, a = @D (B) -> C & E)"), block],
    [term("f(a = nonisolated(nonsending) (B) -> C)"), block],
    [term("f((nil) -> B, (a.class) -> copy b)"), block],
    [term("f(a ->\ntry b, if c {} -> d)"), block],
    [term('f({ a -> "b" })'), block],
    [term("b && /a/ && c"), block],
    [term("repeat a = b"), block],
    [term("f(a && repeat b ? c : d)"), block],
    [term("repeat a || b[c]"), block],
    [term("a || b[c]"), "error"],
    [alone("a as B"), block],
    [alone("a = b"), block],
    [term("a as B"), "error"],
    [term("a = b"), "error"],
    [term("a ? b : c"), "error"],
    [term("(A) -> B"), "error"],
    [term("f(a = b && c)"), "error"],
    [term("f(a && b = c)"), "error"],
    [term("f(a = b as C)"), "error"],
    [term("f({ a -> b })"), "error"],
    [term("inout\n(A) -> B"), block],
    [term("any (A) -> B"), "error"],
    [term("any ~A = b"), "error"],
    [term("@A\nB = c"), "error"],
    [term("f(any A? -> b)"), "error"],
    [term("f(a -> try b)"), "error"],
    [term("f(a && @B () -> C = d)"), "error"],
    [term("f(a = nonisolated(b) (C) -> D)"), "error"],
    [term("/a/ = b"), "error"],
    [term("a && /b/ as C"), "error"],
    [term("f((A & B) -> C)"), "error"],
    [term("f((A) -> [B & C])"), "error"],
    [term("f(a ? repeat b : c = d)"), "error"],
  ]);
});

test("Only an unevaluated term takes a value with an incomplete branch, a bare root or a specifier", () => {
  const block = "conditional_compilation_block";
  const term = (source) => `#if swift(>=7) && ${source}\n#endif`;
  assertStatements([
    [term("if a {}\nelse {}"), block],
    [term("f(-if a {})"), block],
    [term("if a = b {} else {}"), block],
    [term("f(if let a = b && c {})"), block],
    [term("if case a && b = c {}"), block],
    [term("if let a = if b {} else {} {}"), block],
    [term("f({ switch a {} })"), block],
    [term("if a {}\nelse {} && b + c"), "error"],
    [term("if a = b && c {}"), "error"],
    [term("if f(a = b && c) {}"), "error"],
    [term("f(if a {} b)"), "error"],
    [term("\\A && f(\\[A], \\A<B>?)"), block],
    [term("\\A\n.b"), block],
    [term("f(\\ ..a)"), block],
    [term("f(\\A..b)"), "error"],
    [term("f({ \\A\n.b })"), block],
    [term("f(\\A\n.b)"), "error"],
    [term("f(\\A { b })"), "error"],
    ["f(\\A)", "error"],
    [term("f(inout A, a as inout sending B)"), block],
    [term("[inout A]()"), block],
    [term("f(a as sending inout B)"), "error"],
    [term("f(sending A)"), "error"],
    ["f(a as inout B)", "error"],
    [term("f({ func a<B: inout C>() {} })"), "error"],
  ]);
});

test("An angle bracket behind an unevaluated name opens type arguments or is a postfix operator", () => {
  const block = "conditional_compilation_block";
  const term = (text) => `#if swift(>=7) && ${text}\n#endif`;
  assertStatements([
    [term("a<b>"), block],
    [term("a<b>.c"), block],
    [term("a<b>\n(c)"), block],
    [term("f(a<b, c>, d<inout e>)"), block],
    [term("f([a<sending>])"), block],
    [term("f([a<b<-1>>])"), block],
    [term("a< && f(b<)"), block],
    [term("a<- && f(b<, c<-)"), block],
    [term("a < b >\n(c)"), "error"],
    [term("f({ a <b>\nlet c = 1 })"), block],
    [term("f({ a <b >\nlet c = 1 })"), "error"],
    [term("f({ a<b>\nlet c = 1 })"), "error"],
    [term("a<b> && c"), "error"],
    [term("a<b, c>"), "error"],
    [term("f(a<b> as C)"), "error"],
    [term("f(a<isolated b>)"), "error"],
    [term("f(a < b)"), "error"],
    [term("f(a<-b>(c))"), "error"],
    [term("f(a()<b>)"), "error"],
  ]);
});

test("An equals sign behind the name operator needs no matching spaces", () => {
  assertStatements([
    ["a.operator =b", "infix_expression"],
    ["a::operator= b", "infix_expression"],
    ["a.operator // b\n=.c", "infix_expression"],
    ["\\A.operator\n=b", "infix_expression"],
    ["if case .operator =b {}", "if_statement"],
    ["#operator =b", "infix_expression"],
    ["a.operators =b", "error"],
    ["a.`operator` =b", "error"],
    ["a.operator =+b", "error"],
    ["a.operator =/b/", "error"],
    ["a.operator +b", "error"],
  ]);
});

test("A module named with a wildcard leaves the rest of its condition, head, branch or parentheses unchecked", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if M::_.b\n#endif", block],
    ["#if !M::_(b)\n#endif", block],
    ["#if M::_ + b && f(c + d)\n#endif", block],
    ["#if a && M::_ ? b : c\n#endif", block],
    ["#if (M::_ + b) && c\n#endif", block],
    ["#if (M::_ { a })\n#endif", block],
    ["#if (M::_\n+ b)\n#endif", block],
    ["#if os(M::_.b) && arch(M::_ + b)\n#endif", block],
    ["#if swift(>=7) && f(M::_ + b, c + d)\n#endif", block],
    ["#if swift(>=7) && a[M::_ + b]\n#endif", block],
    ["#if swift(>=7) && f(M::_ { b + c })\n#endif", block],
    ["#if swift(>=7) && f(@A(M::_ + b) C)\n#endif", block],
    ["#if swift(>=7) && f(if let a = b && M::_ + c, d + e {})\n#endif", block],
    ["#if swift(>=7) && f({ guard M::_ + b else {} })\n#endif", block],
    ["#if swift(>=7) && f({ if M::_ + b { c + d } })\n#endif", "error"],
    ["#if swift(>=7) && f(a ? M::_ + b : c)\n#endif", block],
    ["#if swift(>=7) && f(a ? M::_ : b + c)\n#endif", "error"],
    ["#if swift(>=7) && (a ? M::_ : b + c)\n#endif", "error"],
    ["#if (M::_ + b) && f(c)\n#endif", "error"],
    ["#if (M::_) + b\n#endif", "error"],
    ["#if M::_ +\nb\n#endif", "error"],
    ["#if os(M::_, b c)\n#endif", "error"],
    ["#if os(a, M::_)\n#endif", "error"],
    ["#if swift(M::_)\n#endif", "error"],
    ["#if swift(>=7) && f(a + b, M::_)\n#endif", "error"],
    ["#if swift(>=7) && f(M::_) + c\n#endif", "error"],
    ["#if swift(>=7) && [M::_ + b]\n#endif", "error"],
    ["#if swift(>=7) && f({ M::_ + b })\n#endif", "error"],
    ["#if M::_ {}\n#endif", "error"],
    ["#if M::_, a\n#endif", "error"],
    ["#if M::`_`.b\n#endif", "error"],
  ]);
});

test("A byte order mark is ignored in front of a word, a digit or a parenthesis of a condition", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if \ufeffa && !\ufeffb\n#endif", block],
    ["#if \ufeff(a)\n#endif", block],
    ["#if M::\ufeffa\n#endif", block],
    ["#if canImport(A.\ufeffB, _version: \ufeff1.2)\n#endif", block],
    ["#if swift(>=\ufeff6)\n#endif", block],
    ["#if swift(\ufeff>=6)\n#endif", "error"],
    ["#if swift(>=6.\ufeff1)\n#endif", "error"],
    ["#if a \ufeff&& b\n#endif", "error"],
    ["#if \ufeff a\n#endif", "error"],
    ["#if \ufeff\n#endif", "error"],
  ]);
});

test("An unevaluated term ends like the condition of a statement", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if swift(>=7) && f {}\n#endif", "error"],
    ["#if swift(>=7) && f {} && a\n#endif", block],
    ["#if (swift(>=7) && f {})\n#endif", block],
    ["#if swift(>=7) && (f {})\n#endif", block],
    ["#if swift(>=7) && f({ if a {} })\n#endif", block],
    ["#if swift(>=7) && f({ if a {} {} })\n#endif", block],
    ["#if swift(>=7) && a\n.b\n#endif", block],
    ["#if swift(>=7) && f({\n}\n)\n#endif", block],
    ["#if swift(>=7) && /a b/\n#endif", block],
    ["#if swift(>=7) && a b\n#endif", "error"],
  ]);
});

test("Only an operator joins the lines of an unevaluated term in brackets", () => {
  const block = "conditional_compilation_block";
  const term = (source) => `#if swift(>=7) && ${source}\n#endif`;
  assertStatements([
    [term("(\na\n&& b\n)"), block],
    [term("f(a ?\nb : c, d\n= e)"), block],
    [term("f(() ->\nA)"), block],
    [term("f({ a\n.b\n.c })"), block],
    [term("f((A) -> any B\n.c, d as E\n.f)"), block],
    [term("f({ a; (A) -> B\n.c })"), block],
    [term("f((A) -> B\n.c)"), "error"],
    [term("(a\n.b)"), "error"],
    [term("f(a\n.b)"), "error"],
    [term("[a\n.b]"), "error"],
    [term("f(a.\nb)"), "error"],
    [term("f(a\n{ b })"), "error"],
    [term("a &&\nb"), "error"],
  ]);
});

test("Conditions admit one module selector before an evaluated name", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if M::a && M::os(N::A)\n#endif", block],
    ["#if canImport(M::A.default.N::B, _version: 1)\n#endif", block],
    ["#if _hasAtomicBitWidth(M::_64)\n#endif", block],
    ["#if M::swift(>=7)\nlet x =\n#endif", block],
    ["#if M::a\nlet x =\n#endif", "error"],
    ["#if M\n::a\n#endif", block],
    ["#if A\n::b\n#endif", block],
    ["#if M::class || M::_\n#endif", block],
    ["#if M::init\n#endif", "error"],
    ["#if M::N::a\n#endif", "error"],
    ["#if M::a(b)\n#endif", "error"],
    ["#if swift(>=M::a)\n#endif", "error"],
    ["#if !await::a && !unsafe::b\n#endif", block],
    ["#if a::await && `await`::a\n#endif", block],
    ["#if canImport(A.await::B)\n#endif", block],
    ["#if consume::a\n#endif", block],
    ["#if await::a\n#endif", "error"],
    ["#if a && unsafe::b\n#endif", "error"],
    ["#if canImport(await::A)\n#endif", "error"],
    ["#if swift(>=7) && await::a\n#endif", "error"],
    ["#if try::a\n#endif", "error"],
  ]);
});

test("A module path keeps the dot beside the module that follows it", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if canImport(A.default)\n#endif", block],
    ["#if canImport(A.`self`)\n#endif", block],
    ["#if canImport(A.self)\n#endif", "error"],
    ["#if canImport(A.Self)\n#endif", "error"],
    ["#if canImport(A.init)\n#endif", "error"],
    ["#if canImport(A .B)\n#endif", block],
    ["#if canImport(A. B)\n#endif", "error"],
    ["#if canImport(A\n.B)\n#endif", "error"],
    ["#if canImport(A.\nB)\n#endif", "error"],
  ]);
});

test("Source locations accept integer literals and independent resets", () => {
  const location = "source_location_directive";
  const set = '#sourceLocation(file: "x", line: 1)\n';
  const reset = "#sourceLocation()";
  assertStatements([
    [set, location],
    [set + reset, location, location],
    [reset, location],
    [`#if A\n${reset} #endif`, "conditional_compilation_block"],
    [`switch a { case a: ${reset} /* c */ case b: b }`, "switch_statement"],
    [`switch a { case a: ${reset} @unknown default: b }`, "switch_statement"],
    [
      `switch a { case a: ${reset} #if C\ncase b: b\n#endif\n}`,
      "switch_statement",
    ],
    [`${set}${set}${reset}\n${reset}`, location, location, location, location],
    [`${set}#sourceLocation\n()`, location, location, "tuple_expression"],
    [`${set}#sourceLocation // c\n`, location, location, "line_comment"],
    [`${set}#sourceLocation`, "error"],
    ["struct S {\n#sourceLocation\nlet a: A\n}", "struct_declaration"],
    ["struct S { #sourceLocation }", "error"],
    [`${set}do { f()\n${reset} }`, location, "do_statement"],
    [
      `${set}switch a { case b: f()\n${reset} default: g() }`,
      location,
      "switch_statement",
    ],
    [
      `${set}let a = if b { 1\n${reset} } else { 2 }`,
      location,
      "constant_declaration",
    ],
    [`${set}let a = if b { ${reset} 1 } else { 2 }`, "error"],
    ['#sourceLocation(file: "x", line: -1)\n', "error"],
    ['#sourceLocation(file: "x", line: 1.5)\n', "error"],
    ['#sourceLocation(file: "x", line: 0b2)\n', "error"],
    [set.trimEnd(), location],
    [`${set.trimEnd()} // comment\n`, location, "line_comment"],
    [`${set.trimEnd()} let a = 1`, "error"],
    ['#sourceLocation(file: "\\(name)", line: 1)\n', "error"],
    ['#sourceLocation(file: #"x"#, line: 1)\n', location],
    ['#sourceLocation(file: "x", line: 0)\n', location],
    ['#sourceLocation(file: "x", line: 0b0_0)\n', location],
    ['#sourceLocation(file: "x", line: 0xffff_ffff)\n', location],
    ['#sourceLocation(file: "x", line: 4294967296)\n', location],
  ]);
});

test("Versioned names decide the wildcard of an availability attribute", () => {
  const fn = "function_declaration";
  assertStatements([
    ["@available(Foo 1, macOS) func f() {}", fn],
    ["@available(iOS 15, swift, *, macOS) func f() {}", fn],
    ["@available(swift 5, Foo 1, iOS) func f() {}", fn],
    ["@available(_PackageDescription 5, swift) func f() {}", fn],
    ["@available(introduced 1, noasync, renamed 2, *) func f() {}", fn],
    ["@available(swift 5, *) func f() {}", "error"],
    ["@available(swift 5, iOS 15) func f() {}", "error"],
    ["@available(Foo 1, `swift` 5) func f() {}", "error"],
    ["@available(Foo 1, `introduced`, *) func f() {}", "error"],
    ["@available(Swift 5, *) func f() {}", "error"],
    ["@available(`Swift`, introduced: 5) func f() {}", "error"],
  ]);
});

test("Availability conditions require a version on every occurrence of a known platform", () => {
  assertStatements([
    ["if #available(Foo, *) {}", "if_statement"],
    ["if #unavailable(Foo) {}", "if_statement"],
    ["if #available(ios, Foo, Foo 1, *) {}", "if_statement"],
    ["if #available(`iOS `, $platform, self, *) {}", "if_statement"],
    ["if #available(iOS, *) {}", "error"],
    ["if #available(anyAppleOS, *) {}", "error"],
    ["if #unavailable(`iOS`) {}", "error"],
    ["if #available(Foo, macCatalystApplicationExtension, *) {}", "error"],
    ["if #unavailable(FreeBSD) {}", "error"],
    ["if #unavailable(`OSXApplicationExtension`) {}", "error"],
    ["if #available(macOS 14, OSX, *) {}", "error"],
    ["if #available(iOS 4294967295, *) {}", "if_statement"],
    ["if #available(iOS 17, iOSApplicationExtension 17, *) {}", "if_statement"],
    ["if #available(iOS 17, *, `iOS` 18) {}", "if_statement"],
    ["if #unavailable(OSX 10.15, macOS 12) {}", "if_statement"],
    ["if #available(swift 6, *) {}", "error"],
    ["if #unavailable(`_PackageDescription` 5.9) {}", "error"],
    ["if #available(Swift 6, *) {}", "error"],
    ["if #available(renamed, *) {}", "if_statement"],
    ["if #available(Foo, renamed 1, *) {}", "if_statement"],
    ["if #available(*, renamed) {}", "error"],
    ["if #unavailable(Foo, `renamed`) {}", "error"],
    ["if #available(iOS 13.1.2, *) {}", "if_statement"],
    ["if #available(iOS 13.1.2.3, *) {}", "error"],
    ["if #available(Foo 0, *) {}", "if_statement"],
  ]);
});

test("Platform versions allow blanks only on both sides of the last separator", () => {
  assertStatements([
    ["if #available(macOS 10.15 . 4, *) {}", "if_statement"],
    [
      "@available(macOS, introduced: 10.15\n./**/4) func f() {}",
      "function_declaration",
    ],
    ["if #available(macOS 10.15 .4, *) {}", "error"],
    ["if #available(macOS 10.15. 4, *) {}", "error"],
    ["if #available(macOS 10 . 15, *) {}", "error"],
    ["#if swift(>=5.3 . 1)\n#endif", "error"],
  ]);
});

test("Only #available takes an explicit wildcard and only #unavailable allows a trailing comma", () => {
  assertStatements([
    ["if #available(*) {}", "if_statement"],
    ["if #available(*, Foo, *) {}", "if_statement"],
    ["if #available(macOS 14) {}", "error"],
    ["if #available(Foo) {}", "error"],
    ["if #available(iOS 13, *,) {}", "error"],
    ["if #unavailable(iOS 13,) {}", "if_statement"],
    ["if #unavailable(*) {}", "error"],
    ["if #unavailable(iOS 17, *) {}", "error"],
  ]);
});

test("A symbol check is a whole condition of if, guard or while with one unlabeled argument", () => {
  assertStatements([
    ["if #_hasSymbol(a.b(c:)) {}", "if_statement"],
    ["guard a, #_hasSymbol(b), c else {}", "guard_statement"],
    ["while #_hasSymbol({ a }) {}", "while_statement"],
    ["if #`_hasSymbol`(a, b) && c {}", "if_statement"],
    ["if #_hasSymbol(a) && b {}", "error"],
    ["if !#_hasSymbol(a) {}", "error"],
    ["if (#_hasSymbol(a)) {}", "error"],
    ["if let a = #_hasSymbol(b) {}", "error"],
    ["if #_hasSymbol {}", "error"],
    ["if #_hasSymbol() {}", "error"],
    ["if #_hasSymbol(a, b) {}", "error"],
    ["if #_hasSymbol(a: b) {}", "error"],
    ["if #_hasSymbol\n(a) {}", "error"],
    ["repeat {} while #_hasSymbol(a)", "error"],
    ["#_hasSymbol(a)", "error"],
  ]);
});

test("Version components follow their dots directly", () => {
  assertStatements([
    ["if #available(iOS 13.\n1, *) {}", "error"],
    ["if #available(iOS 13./* c */1, *) {}", "error"],
    ["#if swift(>=5.\n1)\n#endif", "error"],
    ["#if compiler(>=5./**/9)\n#endif", "error"],
  ]);
});

test("Import paths need balanced dots and a member for every import kind", () => {
  assertStatements([
    ["import A . `B`", "import_declaration"],
    ["import A\n.\nB", "import_declaration"],
    ["import A\n.b", "import_declaration", "implicit_member_expression"],
    ["import class A.B", "import_declaration"],
    ["import func A . +", "import_declaration"],
    ["import func + . a", "import_declaration"],
    ["import A . + . -", "import_declaration"],
    ["import struct A . + . B", "import_declaration"],
    ["import +++.a", "import_declaration"],
    ["import +\n.a", "import_declaration", "implicit_member_expression"],
    ["import + .a", "error"],
    ["import A .B", "error"],
    ["import A. B", "error"],
    ["import A.+", "error"],
    ["import func A.+", "error"],
    ["import class A", "error"],
    ["import actor A.B", "error"],
  ]);
});

test("Operators and precedence groups are declared among statements and members", () => {
  assertStatements([
    ["prefix\noperator +++", "operator_declaration"],
    ["#if A\ninfix operator +++: A\n#endif", "conditional_compilation_block"],
    [
      "precedencegroup A { higherThan: B associativity: left }",
      "precedencegroup_declaration",
    ],
    ["@A public precedencegroup B {}", "precedencegroup_declaration"],
    ["#if A\n@B\n#endif\nprecedencegroup C {}", "precedencegroup_declaration"],
    ["precedencegroup A { higherThan: B; }", "error"],
    ["#if A\n@B\n#endif\ninfix operator +++", "operator_declaration"],
    [
      "struct S {\n#if A\n@B\n#endif\ninfix operator +++\n}",
      "struct_declaration",
    ],
    ["@A infix operator +++", "error"],
    ["@warn_unused_result infix operator +++", "operator_declaration"],
    [
      '#if A\n@B\n#endif\n@warn_unused_result(message: "a")\nprefix operator +++',
      "operator_declaration",
    ],
    [
      "@_unsafeSendable @_unsafeMainActor postfix operator +++",
      "operator_declaration",
    ],
    ["@warn_unused_result @A infix operator +++", "error"],
    ["@warn_unused_result func f() {}", "function_declaration"],
    ["public infix operator +++", "error"],
    ["postfix operator +++: A", "error"],
    ["infix operator +++: A, B", "error"],
    ["struct S { infix operator +++ }", "struct_declaration"],
    ["func f() { precedencegroup A {} }", "function_declaration"],
  ]);
});

test("A throws clause is independent of the catches after a do block", () => {
  assertStatements([
    ["do throws { a }", "do_statement"],
    ["do throws(E) { a } catch { b }", "do_statement"],
    ["do throws(E)", "error"],
    ["do rethrows { a }", "error"],
  ]);
});

test("A closure starts a file statement after a separator or a directive", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["var count = 1\n{ get }", "variable_declaration", "closure_expression"],
    ["#if A\na; { b }()\n#endif", block],
    ["#if A\n#else\n#if B\n/* c */ { a }()\n#endif\n#endif", block],
    ["func f() {\n#if A\n{ a }()\n#endif\n}", "function_declaration"],
    ["#if A\na\n{ b }\n#endif", block],
    ["#if swift(>=7)\n{ a }()\n#endif", block],
    ["#if swift(>=7)\n@a\n#endif\nb", block, "identifier"],
    ["#if A\n@a\n#endif\nfunc f() {}", "function_declaration"],
  ]);
});

test("A member at the start of the first branch continues the expression above it", () => {
  const block = "conditional_compilation_block";
  const postfix = "postfix_compilation_expression";
  assertStatements([
    ["a\n#if A\n\n// c\n.b\n#else\n#endif", postfix],
    ["a\n#if A\n#if B\n.b\n#endif\n.c\n#endif", postfix],
    ["a\n#if A\n.b<C>(d)?.0[e] { f } g: { h }\n#endif", postfix],
    ["a\n#if A\n.b\n#endif\n.c", "member_expression"],
    ["\\A\n#if A\n.b\n#endif\n.c", "member_expression"],
    ["\\A\n#if A\nb\n#endif", "error"],
    ["a\n#if A\n.b\n(c)\n#endif", "error"],
    ["a\n#if A\n.b { c } { d }\n#endif", "error"],
    ["a\n#if A\n.b\n#if B\n.c\n#endif\n{ d } e: { f }(g)\n#endif", postfix],
    ["a\n#if A\n#if B\n.c\n#endif\n{ d } { e }\n#endif", "error"],
    ["a\n#if A\n#if B\n.c\n#endif\n(d)\n#endif", "error"],
    ["a\n#if A\n#else\n.b\n#endif", "identifier", block],
    ["a\n#if A\nb\n#endif", "identifier", block],
    ["if a {}\n#if A\n.b\n#endif", "if_statement", block],
  ]);
});

test("A switch expression exposes the conditions of its case branches in source order", () => {
  const source = `let result = switch x {
#if swift(>=7)
case (
#elseif A && !B
case .a: 1
#elseif C
case .b: 2
#else
default: 0
#endif
}`;
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  const [cases] = root.descendantsOfType("conditional_switch_cases");
  assert.deepEqual(
    cases.childrenForFieldName("condition").map((node) => node.text),
    ["swift(>=7)", "A && !B", "C"],
  );
});

test("A directive that holds case labels excludes statements up to the next label", () => {
  const cases = (body) => `switch a {\n${body}\n}`;
  const value = (body) => `let x = switch a {\n${body}\n}`;
  const labels = "#if swift(>=7)\ncase .c: d\n";
  assertStatements([
    [cases(`case .a: b\n${labels}#endif\ndefault: f()`), "switch_statement"],
    [cases(`case .a: b\n${labels}#endif\nf()`), "error"],
    [cases(`case .a: b\n${labels}#else\nf()\n#endif`), "error"],
    [cases("case .a: b\n#if A\nf()\n#else\ncase .c: d\n#endif"), "error"],
    [value(`case .a: 1\n${labels}#endif\ndefault: 2`), "constant_declaration"],
    [value(`case .a: 1\n${labels}#endif\n2`), "error"],
  ]);
});

test("Every directive without case labels belongs to the case before it", () => {
  const directives = '#if A\n#warning("f")\n#endif\n#if B\n#endif';
  const labels = "#if C\ncase .d: e\n#endif";
  for (const [source, type] of [
    [`switch a {\ncase .b: c\n${directives}\n${labels}\n}`, "switch_statement"],
    [
      `let x = switch a {\ncase .b: 1\n${directives}\n${labels}\n}`,
      "switch_expression",
    ],
    [
      `let x = switch a {\ncase .b: c\nd\n${directives}\n${labels}\n}`,
      "switch_expression",
    ],
  ]) {
    const root = createParser().parse(source).rootNode;
    assert.equal(root.hasError, false, JSON.stringify(source));
    const [clause, ...others] = root
      .descendantsOfType(type)[0]
      .namedChildren.slice(1);
    assert.deepEqual(
      [clause, ...others].map((node) => node.type),
      ["switch_case", "conditional_switch_cases"],
      JSON.stringify(source),
    );
    assert.deepEqual(
      clause.namedChildren.slice(-2).map((node) => node.type),
      ["conditional_compilation_block", "conditional_compilation_block"],
      JSON.stringify(source),
    );
  }
});

test("Only a directive that holds case labels can share the line of an item", () => {
  const cases = (body) => `switch a {\n${body}\n}`;
  const labels = "#if A\ncase .c: d\n#endif";
  assertStatements([
    [cases(`case .a: b ${labels}`), "switch_statement"],
    [cases(`case .a: b#if A\n#else\ncase .c: d\n#endif`), "switch_statement"],
    [cases(`case .a: func f() {} ${labels}`), "switch_statement"],
    [cases(`default: b ${labels}`), "switch_statement"],
    [
      "let x = switch a {\ncase .a: 1 #if A\ncase .c: 2\n#endif\n}",
      "constant_declaration",
    ],
    [cases("case .a: b #if A\nf()\n#endif"), "error"],
    [cases("case .a: b #if A\n#endif"), "error"],
    [cases("case .a: return #if A\n#endif"), "error"],
    [cases("case .a: return #if A\ncase .c: d\n#endif"), "switch_statement"],
    [cases("case .a: b #if swift(>=7)\nlet x =\n#endif"), "error"],
    ["a #if A\nb\n#endif", "error"],
    ["enum E { case a #if A\ncase b\n#endif\n}", "error"],
  ]);
});

test("A directive can follow a switch case without statements", () => {
  const cases = (body) => `switch a {\n${body}\n}`;
  assertStatements([
    [cases("#if A\ncase .a:\n#else\ndefault:\n#endif"), "switch_statement"],
    [cases("case .a:\n#if A\ncase .b: c\n#endif"), "switch_statement"],
    [cases('#if A\n#error("b")\n#endif\ncase .a: b'), "switch_statement"],
    [cases("#if A\ncase .a:\ncase .b: c\n#endif"), "error"],
    [cases('case .a: b\n#if A\n#error("c")\ncase .d: e\n#endif'), "error"],
    [
      `let x = ${cases('case .a: 1\n#if A\n#error("c")\ncase .d: 2\n#endif')}`,
      "error",
    ],
    [
      `let x = ${cases("case .a: 1\n#if A\n#if B\n#endif\ncase .d: 2\n#endif")}`,
      "error",
    ],
    [cases("case .a:"), "error"],
    [cases("case .a: break\ndefault: break"), "switch_statement"],
    [cases("default: break\ncase .a: break"), "error"],
    [cases("default: break\ndefault: break"), "error"],
    [
      cases("#if A\ndefault: break\n#else\ncase .a: break\n#endif"),
      "switch_statement",
    ],
    [
      cases("#if A\ndefault: break\ncase .a: break\n#endif\ndefault: break"),
      "switch_statement",
    ],
    [cases('#line("b")\ncase .a: b'), "error"],
  ]);
});

test("Enum payloads take defaults while raw values stay literal", () => {
  assertStatements([
    ["enum E { case a(_ x: Int = 1) }", "enum_declaration"],
    ["enum E { case a(Int...) }", "error"],
    ["enum E { case a(nonisolated: Int) }", "enum_declaration"],
    [
      "enum E { case a(label: nonisolated(nonsending) () async -> Int) }",
      "enum_declaration",
    ],
    ["enum E { case a() }", "error"],
    [
      "enum E { case a(Int,), b(x: Int = 1, _ y: Int /* c */ ,) }",
      "enum_declaration",
    ],
    ["enum E { case a(,) }", "error"],
    ["enum E { case a(Int,,) }", "error"],
    ['enum E: A { case a = -1, b = "c" }', "enum_declaration"],
    ['enum E: A { case a = "\\(b)" }', "error"],
    ["enum E: A { case a = b }", "error"],
    ["enum E: A { case a = 1 + 2 }", "error"],
  ]);
});

test("A macro expansion declaration takes modifiers but no postfix operation", () => {
  assertStatements([
    ["@A public #m", "macro_expansion"],
    ["struct S { @A public #m(a) { b } }", "struct_declaration"],
    ["struct S { public @A #m }", "error"],
    ["struct S { #m(a).b }", "error"],
    [
      "struct S {\n#m<A, B>\nsubscript(a: B) -> C { d } }",
      "struct_declaration",
    ],
    ["struct S { #m<> }", "error"],
    ["struct S {\n#m<A>\n#n }", "error"],
    ["public #m\n<~a", "macro_expansion", "prefix_expression"],
    ["class C { class #m }", "class_declaration"],
    ["class C { final class\n#m(a) }", "class_declaration"],
    ["class C { class #if A\n#endif\n}", "error"],
    ["struct S { class final #m }", "struct_declaration"],
    ["struct S { private(set) prefix postfix #m }", "struct_declaration"],
    ["isolated nonisolated infix #m", "macro_expansion"],
    ["func f() { static async #m }", "function_declaration"],
    ["func f() { private #m }", "function_declaration"],
    ["struct S { async async #m }", "struct_declaration"],
    ["macro m() = #n where A: B", "macro_declaration"],
    ["macro m() where A: B = #n", "error"],
  ]);
});

test("Macro declarations are allowed wherever other declarations are, except in protocols", () => {
  assertStatements([
    ["struct S { public macro m() = #n }", "struct_declaration"],
    ["struct S {\n#if A\nmacro m() = #n\n#endif\n}", "struct_declaration"],
    ["class C { @A macro\nm() }", "class_declaration"],
    [
      "func f() { macro m<T>(a: T) -> T = #n where T: A }",
      "function_declaration",
    ],
    ["protocol P { macro m() }", "error"],
  ]);
});

test("Protocols restrict their inheritance clause and requirements", () => {
  assertStatements([
    ["protocol P<A, B,>: class, C {}", "protocol_declaration"],
    ["protocol P<self, Self> {}", "protocol_declaration"],
    ["protocol P<A: B> {}", "error"],
    ["protocol P: A, class {}", "error"],
    ["class C: class {}", "error"],
    ["struct S: @A nonisolated B & C {}", "struct_declaration"],
    ["struct S: nonisolated @A B {}", "error"],
    ["protocol P { func f(a: A) }", "protocol_declaration"],
    ["protocol P { func f() {} }", "error"],
    ["protocol P { init(a: A = b) }", "protocol_declaration"],
    ["protocol P { subscript(a: A = b) -> A { get } }", "protocol_declaration"],
    ["protocol P { var a: A }", "error"],
    ["protocol P { let a: A }", "error"],
    ["protocol P { struct S {} }", "error"],
    ["protocol P { typealias A = B }", "protocol_declaration"],
  ]);
});

test("Inherited types allow isolated once before attributes and nonisolated", () => {
  const struct = "struct_declaration";
  assertStatements([
    ["struct S: isolated P {}", struct],
    ["struct S: isolated nonisolated P {}", struct],
    ["struct S: isolated @MainActor nonisolated P {}", struct],
    ["extension S: P, _const isolated /* gap */ Q {}", "extension_declaration"],
    ["class C: isolated _const @unchecked P {}", "class_declaration"],
    ["struct S: nonisolated(nonsending) isolated () async -> P {}", struct],
    ["struct S: isolated isolated {}", struct],
    ["struct S: isolated.P, isolated & Q {}", struct],
    ["struct S: _const isolated ~P {}", struct],
    ["struct S<T>: isolated where T: P {}", struct],
    ["struct S: @unchecked nonisolated(P) {}", struct],
    ["struct S: nonisolated isolated P {}", "error"],
    ["struct S: @MainActor isolated P {}", "error"],
    ["struct S: @unchecked isolated P {}", "error"],
    ["struct S: isolated nonisolated @MainActor P {}", "error"],
    ["struct S: isolated @unchecked _const P {}", "error"],
    ["struct S: isolated /* gap */ isolated P {}", "error"],
    ["struct S: isolated nonisolated {}", "error"],
    ["struct S: isolated nonisolated (P) {}", "error"],
    ["struct S: isolated nonisolated\n(P) {}", struct],
    ["struct S: isolated sending P {}", "error"],
    ["struct S: _const isolated ~ P {}", "error"],
    ["struct S: `isolated` P {}", "error"],
  ]);
});

test("Type specifiers and integer requirements have fixed positions", () => {
  assertStatements([
    ["func f(a: inout @A B) {}", "function_declaration"],
    ["func f(a: sending each(B)) -> _const each(C) {}", "function_declaration"],
    ["func f(a: @A inout B) {}", "error"],
    ["func f(a: repeat @A B) {}", "function_declaration"],
    ["func f<Self>() {}", "function_declaration"],
    ["func f<each>() {}", "error"],
    ["protocol P { associatedtype each }", "protocol_declaration"],
    ["protocol P { associatedtype each Element }", "error"],
    ["@rethrows protocol P {}", "protocol_declaration"],
    ["f { @rethrows (a) in b }", "error"],
    ["func f(a: @A repeat B) {}", "error"],
    ["func f() where 3 == A, B == -1 {}", "function_declaration"],
    ["func f() where A: 3 {}", "error"],
  ]);
});

test("A pack expansion type belongs to a list and precedes the specifiers", () => {
  const constant = "constant_declaration";
  const fn = "function_declaration";
  const struct = "struct_declaration";
  assertStatements([
    ["func f(a: repeat inout each T, b: repeat sending @A each U) {}", fn],
    ["func f(a: repeat @escaping () -> each T) {}", fn],
    ["func f(a: repeat (borrowing each T)) {}", fn],
    ["func f() where repeat each T: A, repeat each U == B {}", fn],
    ["struct S { subscript(a: repeat sending each T) -> A { b } }", struct],
    ["let a: (repeat inout each T, _ b: repeat each U) -> A", constant],
    ["let a: (b: A, repeat each T), c: B<repeat each T>", constant],
    [
      "x = [(_: repeat inout each T, repeat each U) -> A]()",
      "infix_expression",
    ],
    ["f { (a: repeat borrowing each T) in }", "trailing_closure_call"],
    ["func f(a: inout repeat each T) {}", "error"],
    ["func f(a: repeat each T = b) {}", "error"],
    ["func f(a: repeat each T...) {}", "error"],
    ["func f() -> repeat each T {}", "error"],
    ["func f() where A == repeat each T {}", "error"],
    ["struct S: repeat P {}", "error"],
    ["struct S { subscript(a: repeat inout each T) -> A { b } }", struct],
    ["enum E { case a(repeat each T) }", "error"],
    ["let a: repeat each T", "error"],
    ["let a: [repeat each T]", "error"],
    ["let a: (repeat inout each T)", "error"],
    ["let a: (b: repeat each T, c: A)", "error"],
    ["x = [(repeat sending each T) -> A]()", "error"],
  ]);
});

test("An attribute list starts at an attribute or at a block that holds one", () => {
  const block = "conditional_compilation_block";
  const variable = "variable_declaration";
  assertStatements([
    ["#if A\n@B\n#endif\nvar a: A", variable],
    ["#if A\n@B(/c)\n#endif\nvar a: A", variable],
    ['#if A\n@B(/"/)\n#endif\nvar a: A', variable],
    ["#if A\n@B\n#endif\n#`m`", "macro_expansion"],
    ["#if A\n@B\n#endif\n@rethrows protocol P {}", "protocol_declaration"],
    ["#if A\n@B\n#endif\ndeinit {}", "deinitializer_declaration"],
    ["#if A\n#else\n@B\n#endif\n@C func f() {}", "function_declaration"],
    ["func f(\n#if A\n@B\n#endif\na: A) {}", "function_declaration"],
    ["f { (\n#if A\n@B\n#endif\na: A) in }", "trailing_closure_call"],
    ["#if A\n#endif\nvar a: A", block, variable],
    ["#if A\n@B var a: A\n#endif", block],
    ["#if A\n#if B\n#endif\n#endif\nvar a: A", block, variable],
    ["#if A\n#if B\n#endif\n@C\n#endif\nvar a: A", variable],
    ["#if A\n#endif\n#if A\n@B\n#endif\nvar a: A", block, variable],
    ["#if A\n@B\n#endif\nf()", "error"],
  ]);
});

test("A block after the start of an attribute list needs no attribute", () => {
  const variable = "variable_declaration";
  assertStatements([
    ["@A\n#if B\n#endif\nvar a: A", variable],
    ["@A\n#if B\n#if C\n#endif\n#else\n#endif\nvar a: A", variable],
    ["#if A\n@B\n#if C\n#endif\n#endif\nvar a: A", variable],
    ["#if A\n@B\n#endif\n#if A\n#endif\nvar a: A", variable],
    ["#if A\n@B\n#endif\n@C\n#if A\n#endif\nvar a: A", variable],
    ["func f(@A\n#if B\n#endif\na: A) {}", "function_declaration"],
    ["struct S {\n@A\n#if B\n#endif\nvar a: A\n}", "struct_declaration"],
    ["@A\n#if B\nvar b: B\n#endif\nvar a: A", "error"],
  ]);
});

test("A conditional block inside attribute arguments belongs to them", () => {
  const block = (body) => `#if A\n@B(${body})\n#endif\nfunc f() {}`;
  assertStatements(
    [
      "{\n#if C\nx\n#endif\n}",
      "{\n#if C\n#if D\nx\n#endif\n#else\ny\n#endif\n}",
      "{\n#if swift(>=7)\nlet x =\n#endif\n}",
      "{\n#if swift(>=7)\n@D\n#endif\n}",
      "x\n#if C\n.y\n#endif\n",
    ].map((body) => [block(body), "function_declaration"]),
  );
});

test("A block in a condition is selected by the branches around the condition", () => {
  const block = "conditional_compilation_block";
  const nested = (outer, inner, body = "") =>
    `#if ${outer} f({\n#if ${inner}\n${body}\n#endif\n})\n#endif`;
  assertStatements([
    [nested("swift(>=7) &&", "a.b"), "error"],
    [nested("swift(>=6) ||", "a.b"), "error"],
    [nested("swift(>=7) &&", "swift(>=6)", "let x ="), "error"],
    [nested("swift(>=7) &&", "swift(>=7)", "let x ="), block],
    [nested("swift(>=7) &&", "swift(>=6)\n#else", "let x ="), block],
    [nested("A\n#elseif swift(>=7) &&", "a.b"), "error"],
    [
      nested("swift(>=6)\n#elseif swift(>=7) &&", "swift(>=6)", "let x ="),
      "error",
    ],
    [nested("swift(>=7) &&", "false\n#if a.b\n#endif"), block],
    [`#if false\n${nested("swift(>=7) &&", "a.b")}\n#endif`, block],
  ]);
});

test("An initial value can take observers, an init accessor or a trailing closure", () => {
  const members = (source) => [`struct S { ${source} }`, "struct_declaration"];
  assertStatements([
    members("var a: A = 1 { didSet {} }"),
    members("var a: A = 1\n{ willSet(b) {} }"),
    members("var a: A = 1\n{ @B init(c) {} get { d } }"),
    members("var a = b { init {} _read { yield c } _modify { yield &c } }"),
    members("var a = b { init {} borrow { c } }"),
    ["struct S { var a = b { init {} get { c } } }", "error"],
    ["struct S { var a = b { init {} _read { yield c } set {} } }", "error"],
    members("var a: A = b\n{ c }"),
    ["struct S { var a: A = b as C { d } }", "error"],
    ["struct S { var x: Int = 1 { get { 0 } } }", "error"],
    ["struct S { var a: A = b as C\n{ d } }", "error"],
    ["struct S { var a: A = 1\n{ b } }", "error"],
    ["struct S { var a: A { get { b } init {} } = 1 }", "error"],
    ["func f() { var a: Int = 1\n{ didSet } }", "error"],
    ["var a = b { didSet {} }", "variable_declaration"],
    members("var a: A = 1 { mutating didSet {} }"),
    members("@W var a\n{ willSet {} didSet {} }"),
    ["struct S { @W var a { get { b } } }", "error"],
    ["var a = b { didSet in c }", "error"],
    ["var a = b { didSet {} }(c)", "error"],
  ]);
});

test("A brace that starts with an observer or init is not a trailing closure", () => {
  assertStatements([
    ["var a = b\n{ didSet {} }", "variable_declaration"],
    ["if a { b }\n{ didSet {} }", "if_statement"],
    ["let a = b { didSet {} }", "error"],
    ["a { didSet {} }", "error"],
    ["a() { init {} }", "error"],
    ["f(a { willSet })", "error"],
    ["f(a { @B init {} })", "error"],
    ["let a = b { case .c: d }", "error"],
    ["f(a { get {} })", "call_expression"],
    ["f(a { `didSet` {} })", "call_expression"],
    ["f(a { x in didSet {} })", "call_expression"],
    ["#m { didSet {} }", "trailing_closure_call"],
  ]);
});

test("A switch subject can take a trailing closure before a property body", () => {
  const member = (value, expected) => [
    `struct S { var a: Int = switch ${value} }`,
    expected,
  ];
  for (const body of [
    "{ didSet {} }",
    "{ init {} get { 1 } }",
    "{ get { 1 } init {} }",
  ]) {
    assertStatements([
      member(`x { default: 0 } ${body}`, "error"),
      member(`(x) { @unknown default: 0 } ${body}`, "error"),
      member(`x { case _: 0 } ${body}`, "struct_declaration"),
      member(`x {\ndefault: 0 } ${body}`, "struct_declaration"),
      member(`1 { default: 0 } ${body}`, "struct_declaration"),
    ]);
  }
  assertStatements([
    member("f() { default: 0 }\n{ didSet {} }", "error"),
    member("x { /*\n*/ default: 0 } { didSet {} }", "struct_declaration"),
    member("x { /*a*/ default: 0 } { didSet {} }", "error"),
    member("x { default: 0 }", "struct_declaration"),
    member("x { default: 0 } as Int", "error"),
    member("x { default: 0 }\nas Int", "struct_declaration"),
    member("x { default: f { 1 } } { didSet {} }", "error"),
    member('x { default: "{" } { didSet {} }', "error"),
    member("x { default: /{/ } { didSet {} }", "struct_declaration"),
    member("x { default: #/{/# } { didSet {} }", "error"),
    member("f {} { default: 0 } { didSet {} }", "struct_declaration"),
    member("f() {} { default: 0 } { didSet {} }", "error"),
    member("try \\S.a { default: 0 } { didSet {} }", "error"),
    ["switch { 1 }() { case _: break }", "switch_statement"],
    ["switch ({ 1 })() { case _: break }", "switch_statement"],
    ["let a = switch x { default: 0 }, b = 1", "error"],
    ["let a = switch x { case _: 0 }, b = 1", "constant_declaration"],
    ["switch f { value in value } { case _: break }", "switch_statement"],
    ["switch f {\nvalue in value } { case _: break }", "error"],
  ]);
});

test("An init accessor can follow other accessors when a trailing closure cannot start", () => {
  const member = (value, expected) => [
    `struct S { var a: A = ${value} }`,
    expected,
  ];
  for (const value of [
    "1",
    "a as T",
    "1 + 2",
    "f { x in x }",
    "(1, 2)",
    "if t { 1 } else { 0 }",
  ]) {
    assertStatements([
      member(`${value} { get { b } init {} }`, "struct_declaration"),
      member(`${value}\n{ get { b } init {} }`, "error"),
    ]);
  }
  for (const value of ["f", "f()", "(1)", "1 + a", "f() {}"]) {
    assertStatements([
      member(`${value} { get { b } init {} }`, "error"),
      member(`${value} { init {} get { b } }`, "struct_declaration"),
    ]);
  }
  assertStatements([
    member("1 { set {} init(c) {} get { b } }", "struct_declaration"),
    member("1 { @B get { b } init {} }", "struct_declaration"),
    member("1 { borrow { return b } init {} }", "struct_declaration"),
    member("1 /*\n*/ { get { b } init {} }", "error"),
    member("1 { get { b } init {} init {} }", "error"),
    member("1 { didSet {} init {} }", "error"),
    ["var a: A = 1 { get { b } init {} }", "error"],
    ["func f() { var a: A = 1 { get { b } init {} } }", "error"],
  ]);
});

test("Reserved punctuation cannot name an operator", () => {
  assertStatements([
    ["func ??(a: A) {}", "function_declaration"],
    ["func ?(a: A) {}", "error"],
    ["func =(a: A) {}", "error"],
    ["infix operator ?=", "operator_declaration"],
    ["infix operator ?", "error"],
    ["infix operator ./**/", "error"],
    ["prefix operator =", "error"],
    ["prefix operator &", "error"],
    ["prefix operator <", "error"],
    ["prefix operator <<", "operator_declaration"],
    ["postfix operator >", "error"],
    ["postfix operator !+", "error"],
    ["postfix operator ??", "error"],
    ["postfix operator >>", "operator_declaration"],
    ["infix operator ??", "operator_declaration"],
  ]);
});

test("A mark touching the keyword is a whole operator name", () => {
  assertStatements([
    ["func!(a: A) {}", "function_declaration"],
    ["func!<T>(a: T) {}", "function_declaration"],
    ["func!// b\n(a: A) {}", "function_declaration"],
    ["prefix operator!", "operator_declaration"],
    ["infix operator!: A", "operator_declaration"],
    ["infix operator ?/", "operator_declaration"],
    ["func !/(a: A) {}", "function_declaration"],
    ["postfix operator!", "error"],
    ["infix operator?", "error"],
    ["infix operator?/", "error"],
    ["infix operator!!", "error"],
    ["func!/(a: A) {}", "error"],
  ]);
});

test("Precedence group attributes check the syntax of each value", () => {
  assertStatements([
    [
      "precedencegroup P { assignment: true higherThan: A, B associativity: left lowerThan: C }",
      "precedencegroup_declaration",
    ],
    ["precedencegroup P { assignment: false assignment: left }", "error"],
    ["precedencegroup P { higherThan: A higherThan: }", "error"],
    [
      "precedencegroup P { `associativity`: `left` higherThan: A }",
      "precedencegroup_declaration",
    ],
    ["precedencegroup P { associativity: lefthigherThan: A }", "error"],
  ]);
});

test("A longer operator does not begin with a punctuation mark", () => {
  assertStatements([
    ["func f<let n: Int>() where n == -1 {}", "function_declaration"],
    ["func f<let n: Int>() where n==-1 {}", "error"],
    ["func f<T>() where T== ~A {}", "function_declaration"],
    ["func f<T>() where T==~A {}", "error"],
    ["struct S { init!<T>(a: T) {} }", "struct_declaration"],
    ["struct S { init ! <T>(a: T) {} }", "struct_declaration"],
    ["struct S { init !<T>(a: T) {} }", "error"],
    ["struct S { init ?<T>(a: T) {} }", "error"],
    ["macro m(a: Int... = 1) = #n", "macro_declaration"],
    ["macro m(a: Int...=1) = #n", "error"],
    ["typealias A<T>=B<T>", "typealias_declaration"],
  ]);
});

test("A gap before a closing angle bracket does not separate the next equals sign", () => {
  assertStatements([
    ["typealias A<B\n>=C", "typealias_declaration"],
    ["typealias A<B\n>= C", "error"],
    ["typealias A<B/**/>=C", "typealias_declaration"],
    ["typealias A<B/**/>= C", "error"],
    ["let a: A<B\n>=c", "constant_declaration"],
    ["let a: A<B\n>= c", "error"],
  ]);
});

test("Reserved punctuation before a bare regex is not a prefix operator", () => {
  assertStatements([
    ["let a = =/b/", "error"],
    ["let a = ->/b/", "error"],
    ["let a = ?/b/", "error"],
    ["let a = ./b/", "error"],
    ["let a = .../b/", "constant_declaration"],
    ["let a = /!*/", "error"],
    ["let a = !/-*/", "error"],
    ["let a = /!*b/", "constant_declaration"],
    ["let a = /a*/", "constant_declaration"],
    ["let a = /\\**/", "constant_declaration"],
  ]);
});

test("A keyword does not give an adjacent operator prefix fixity", () => {
  assertStatements([
    ["return-1", "error"],
    ["return -1", "return_statement"],
    ["return/*gap*/-1", "return_statement"],
    ["return(-1)", "return_statement"],
    ["return/a/", "return_statement"],
    ["return/::a/", "return_statement"],
    ["return/=a/", "return_statement"],
    ["return/.a/", "error"],
    ["return/:a/", "error"],
    ["return/}/", "error"],
    ["return/-/", "error"],
    ["return/= a/", "error"],
    ["return /.a/", "return_statement"],
    ["return /= a/", "return_statement"],
    ["var a: A { _read { yield/a/ } }", "variable_declaration"],
    ["var a: A { _read { yield/.a/ } }", "error"],
    ["return\v-1", "error"],
    ["throw!x", "error"],
    ["if!x {}", "error"],
    ["for x in-1 {}", "error"],
    ["switch x { case-1: break }", "error"],
    ["let n = try?-1", "error"],
    ["let n = try!f()", "constant_declaration"],
    ["let n = await-1", "error"],
    ["return.-a", "error"],
  ]);
});

test("A dot touching the token before an implicit member must touch its name", () => {
  assertStatements([
    ["return.a", "return_statement"],
    ["return. a", "error"],
    ["return . a", "return_statement"],
    ["return(.\na)", "return_statement"],
    ["let x = -.a", "constant_declaration"],
    ["let x = -.\na", "error"],
    ["let x = a ?.b : c", "constant_declaration"],
    ["let x = a ?./*gap*/b : c", "error"],
    ["switch a { case let.b(c): d }", "switch_statement"],
    ["switch a { case let. b(c): d }", "error"],
    ["f(&.a)", "call_expression"],
    ["f(&. a)", "error"],
    ["let x = /.a", "constant_declaration"],
    ["let x = /. a", "error"],
  ]);
});

test("Two tuple indexes can join only when the first dot touches the base", () => {
  assertStatements([
    ["a.1.5", "member_expression"],
    ["a\n.1\n.5", "member_expression"],
    ["a . 1.5", "member_expression"],
    ["a .1.5", "error"],
    ["a/*gap*/.1.5", "error"],
    ["\\.a .1.5", "error"],
  ]);
});

test("super stands only before a member, a subscript or a conditional suffix", () => {
  const parser = createParser();
  for (const [source, type] of [
    ["super.a", "member_expression"],
    ["super.init()", "member_expression"],
    ["super\n.a", "member_expression"],
    ["super.a(b:)", "member_expression"],
    ["super.a<B>(c)", "member_expression"],
    ["super [1]", "subscript_expression"],
    ["super\n#if A\n.a\n#endif", "postfix_compilation_expression"],
    ["if case let (a, super.b) = c {}", "member_expression"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [base] = root.descendantsOfType("super_expression");
    assert.equal(base.parent?.type, type, source);
    assert.deepEqual(base.parent?.childForFieldName("base"), base, source);
  }
  for (const source of [
    "super",
    "super\n[1]",
    "[super]",
    "let a = super",
    "a + super",
    "super()",
    "super { a }",
    "super!",
    "super?.a",
    "super.self",
    "super.0",
  ])
    assert.equal(parser.parse(source).rootNode.hasError, true, source);
});

test("A discard statement takes only self on its own line", () => {
  assertStatements([
    ["discard self", "discard_statement"],
    ["discard /* a */ self; b", "discard_statement", "identifier"],
    ["discard\nself", "identifier", "self_expression"],
    ["discard(self)", "call_expression"],
    ["discard { self }", "trailing_closure_call"],
    ["discard = self", "infix_expression"],
    ["discard a", "error"],
    ["discard Self", "error"],
    ["discard self.a", "error"],
    ["discard self as A", "error"],
    ["discard consume self", "error"],
  ]);
});

test("A colon after await makes it a statement label", () => {
  assertStatements([
    ["await: if a {}", "labeled_statement"],
    ["await /* c */ : while a {}", "labeled_statement"],
    ["await // c\n: for a in b {}", "labeled_statement"],
    ["await /* c */ a", "await_expression"],
    ["await: a", "error"],
  ]);
});

test("The line below return holds its value unless it starts a statement", () => {
  assertStatements([
    ["return\na", "return_statement"],
    ["return\nif a { b } else { c }", "return_statement"],
    ["return\nlet a = b", "return_statement", "constant_declaration"],
    ["return\ninit() {}", "return_statement", "initializer_declaration"],
    ["return\na: for b in c {}", "return_statement", "labeled_statement"],
    ["return\n#file", "return_statement"],
    ["return\n#line", "return_statement"],
    ["return\nrepeat {} while a", "return_statement", "repeat_while_statement"],
    ["return\n@A () -> B", "return_statement"],
    ["return\n@A\nB", "return_statement"],
    ["return\n@A lazy\na", "return_statement", "identifier"],
    ["return\n@A lazy\nlet a = b", "return_statement", "constant_declaration"],
    ["return\n@A #a", "return_statement", "macro_expansion"],
    ["switch a { case b: return\n@unknown default: c }", "switch_statement"],
    ["switch a { case b: return @unknown default: c }", "switch_statement"],
    ["switch a { case b: return @unknown case _: c }", "switch_statement"],
    ["break\na", "break_statement", "identifier"],
    ["throw\na", "throw_statement"],
  ]);
});

test("return, break and continue cannot share their line with a declaration", () => {
  assertStatements([
    ["return lazy\na", "return_statement", "identifier"],
    ["return lazy\nlet a = b", "error"],
    ["return @A lazy\nlet a = b", "error"],
    ["return package\n(a)\nlet b = c", "error"],
    ["return open(set)\nlet a = b", "return_statement", "constant_declaration"],
    ["return actor\nA {}", "error"],
    ["return actor\n@A let b = c", "return_statement", "constant_declaration"],
    ["return@A(b)\nasync\nfunc c() {}", "error"],
    ["return /**/open\nvar a = b", "error"],
    ["return actor\nself", "return_statement", "self_expression"],
    [
      "return /*\n*/ lazy let a = b",
      "return_statement",
      "block_comment",
      "constant_declaration",
    ],
    ["break lazy\na", "break_statement", "identifier"],
    ["break lazy\nlet a = b", "error"],
    ["continue macro\na()", "error"],
    ["throw lazy\nlet a = b", "throw_statement", "constant_declaration"],
  ]);
});

test("Modifier words are names unless a declaration follows them", () => {
  assertStatements([
    ["weak\nactor", "identifier", "identifier"],
    ["weak\nactor = a", "identifier", "infix_expression"],
    ["weak\nactor\nself.a()", "identifier", "identifier", "call_expression"],
    ["weak\nactor\nA {}", "actor_declaration"],
    ["actor\nlet _ = a", "identifier", "constant_declaration"],
    ["actor\nprivate var (a, b) = c", "identifier", "variable_declaration"],
    ["actor\nextension [A] {}", "identifier", "extension_declaration"],
    ["actor\nlet a = b", "identifier", "constant_declaration"],
    ["actor\nfunc f() {}", "identifier", "function_declaration"],
    ["actor let a = b", "error"],
    ["actor\n#file", "identifier", "macro_expansion"],
    ["actor\n#if A\n#endif", "identifier", "conditional_compilation_block"],
    ["actor\n#if A && B\n.c\n#endif", "postfix_compilation_expression"],
    ["actor\n#if !A\n.b\n#endif", "postfix_compilation_expression"],
    [
      "actor\n#if (A)\nb\n#endif",
      "identifier",
      "conditional_compilation_block",
    ],
    [
      "weak\nmacro\nlet a = b",
      "identifier",
      "identifier",
      "constant_declaration",
    ],
    ["weak\nmacro\na()", "macro_declaration"],
    ["switch a { case b: lazy\ncase c: d }", "switch_statement"],
    ["switch a { case b: async\ncase c: d }", "switch_statement"],
    ["switch a { case b: prefix\ncase c: d }", "switch_statement"],
    ["switch a { case b: return lazy\ncase c: d }", "switch_statement"],
    ["switch a { case b: lazy\npackage\ncase c: d }", "switch_statement"],
    ["switch a { case b: open(set)\ncase c: d }", "switch_statement"],
    ["switch a { case b: weak\n@unknown default: c }", "switch_statement"],
    ["switch a { case b: weak\n@unknown case _: c }", "switch_statement"],
    ["switch a { case b: actor\n@unknown default: c }", "switch_statement"],
    ["switch a { case b: actor\ncase .c: d }", "switch_statement"],
    ["switch a { case b: actor\ncase c: d }", "switch_statement"],
    ["switch a { case b: return\nlazy\ndefault: c }", "switch_statement"],
    ["switch a { case b: each default: c }", "switch_statement"],
    ["enum E { case a; indirect\ncase b }", "enum_declaration"],
    ["enum E { prefix\ncase a }", "enum_declaration"],
    ["return\nopen\nweak\na", "return_statement", "identifier", "identifier"],
    [
      "return\nopen\nweak\nvar a = b",
      "return_statement",
      "variable_declaration",
    ],
    [
      "return\nopen(set)\nvar a = b",
      "return_statement",
      "variable_declaration",
    ],
    ["return\nmacro\nself.a()", "return_statement", "call_expression"],
    ["return\nweak\n#a", "return_statement", "macro_expansion"],
    ["a<b>\nweak\nlet c = d", "specialized_expression", "constant_declaration"],
    ["a<b>\nweak\nc", "infix_expression", "identifier", "identifier"],
    ["final class actor {}", "class_declaration"],
    ["final class actor A {}", "actor_declaration"],
    ["final class class A {}", "class_declaration"],
    ["class class {}", "error"],
    ["class C { final class init() {} }", "class_declaration"],
    ["open\ninfix operator +", "identifier", "operator_declaration"],
    [
      "final\nlazy\ninfix\noperator +",
      "identifier",
      "identifier",
      "operator_declaration",
    ],
    ["async\nfunc f() {}", "identifier", "function_declaration"],
    ["async\nfinal func f() {}", "identifier", "function_declaration"],
    ["a = async\nfunc f() {}", "infix_expression", "function_declaration"],
    [
      "let a: async\nfunc f() {}",
      "constant_declaration",
      "function_declaration",
    ],
    ["struct S { let a = async\ninit() {} }", "struct_declaration"],
  ]);
});

test("Modifier names can start calls outside a declaration prefix", () => {
  assertStatements([
    ["package(set)", "call_expression"],
    ["open(set)", "call_expression"],
    [
      "open(set)\nopen(set)\nvar a: T",
      "call_expression",
      "call_expression",
      "variable_declaration",
    ],
    [
      "final\nopen(set)\nvar a: T",
      "identifier",
      "call_expression",
      "variable_declaration",
    ],
    [
      "final\nopen(set)\n@A func f() {}",
      "identifier",
      "call_expression",
      "function_declaration",
    ],
    [
      "final\nopen(set)\n#if A\n#endif",
      "identifier",
      "call_expression",
      "conditional_compilation_block",
    ],
    ["class C { final open(set) var a: T }", "class_declaration"],
    ["class C { open(set) open(set) var a: T }", "class_declaration"],
    ["nonisolated(unsafe)", "call_expression"],
    ["unowned(safe)", "call_expression"],
    ["final()", "call_expression"],
    ["prefix()", "call_expression"],
    ["open()\nclass C {}", "call_expression", "class_declaration"],
    ["package()\nf()", "call_expression", "call_expression"],
    ["package()\nclass C {}", "error"],
    ["package\n(a)\nimport A", "error"],
    [
      "unowned\n(safe)\nimport A",
      "identifier",
      "parenthesized_expression",
      "import_declaration",
    ],
    ["unowned (a)\nimport A", "call_expression", "import_declaration"],
    ["unowned (safe)\nimport A", "error"],
    ["return\nunowned (safe)\nvar a = b", "error"],
    [
      "return\nunowned\n(safe)\nvar a = b",
      "return_statement",
      "parenthesized_expression",
      "variable_declaration",
    ],
    ["return\npackage\n(a)\nvar a = b", "error"],
    [
      "return\nunowned (a)\nvar a = b",
      "return_statement",
      "variable_declaration",
    ],
    ["@A package(set) var x: T", "variable_declaration"],
    ["@A final class C {}", "class_declaration"],
  ]);
});

test("Declaration modifiers keep repeated, conflicting and inapplicable spellings in their declaration", () => {
  assertStatements([
    ["struct S { mutating nonmutating func f() {} }", "struct_declaration"],
    ["struct S { consuming borrowing func f() {} }", "struct_declaration"],
    ["struct S { isolated nonisolated func f() {} }", "struct_declaration"],
    ["class C { nonisolated isolated deinit {} }", "class_declaration"],
    ["struct S { nonisolated distributed func f() {} }", "struct_declaration"],
    ["class C { class class func f() {} }", "class_declaration"],
    ["prefix postfix func +() {}", "function_declaration"],
    ["public public struct S {}", "struct_declaration"],
    ["struct S { public private(set) func f() {} }", "struct_declaration"],
    ["struct S { public private(set) var x: Int }", "struct_declaration"],
    ["struct S { prefix postfix var x: Int }", "struct_declaration"],
    ["infix func +(a: A, b: A) {}", "function_declaration"],
    ["class C { _compilerInitialized let x: Int }", "class_declaration"],
    ["_local\nfunc f() {}", "function_declaration"],
    ["class C { async var x: Int }", "class_declaration"],
    ["async\nclass C {}", "class_declaration"],
    ["async final func f() {}", "error"],
    ["class C { async init() {} }", "error"],
    ["class enum A {}", "enum_declaration"],
    ["static\nimport A", "import_declaration"],
    ["func f() { private static let a = b }", "function_declaration"],
    ["enum E { class subscript(a: A) -> B { b } }", "enum_declaration"],
    ["protocol P { final class var a: A { get } }", "protocol_declaration"],
    ["_const func f() {}", "function_declaration"],
    ["public _const\nvar x: Int = 1, (y, _) = z", "variable_declaration"],
    ["struct S { _const let x: Int }", "struct_declaration"],
    ["@_const let x = 1", "error"],
  ]);
});

test("A directive on the next line leaves a modifier word as an expression", () => {
  assertStatements([
    [
      "final\n#if A\nclass C {}\n#endif",
      "identifier",
      "conditional_compilation_block",
    ],
    [
      'weak // gap\n#warning("a")',
      "identifier",
      "line_comment",
      "macro_expansion",
    ],
    ["func f() {\nasync\n#sourceLocation()\n}", "function_declaration"],
    ["final #if A\n#endif", "error"],
    ["class C { final\n@A func f() {} }", "error"],
    ["#if A\nfinal\n#else\nweak\n#endif", "conditional_compilation_block"],
    [
      "open(set)\n#if A\n#endif",
      "call_expression",
      "conditional_compilation_block",
    ],
    ["final\n#file", "identifier", "macro_expansion"],
  ]);
});

test("The lookahead over a generic argument reads each specifier once and in order", () => {
  assertStatements([
    ["a<B, nonisolated(nonsending) sending>(b)", "call_expression"],
    ["a<B, nonisolated(nonsending) nonisolated>(b)", "call_expression"],
    ["a<B, (A) -> sending sending>(b)", "call_expression"],
    ["a<B, (repeat nonisolated(nonsending) A) -> C>(b)", "call_expression"],
    ["[nonisolated(nonsending) sending? of A]()", "call_expression"],
    ["a<B, sending>(b)", "error"],
    ["a<B, nonisolated(nonsending) nonisolated(nonsending) A>(b)", "error"],
  ]);
});

test("The lookahead over a generic argument takes async before an arrow only", () => {
  assertStatements([
    ["a<async>(b)", "call_expression"],
    ["a<(_: _const async) async -> B>(b)", "call_expression"],
    ["a<_const async>(b)", "error"],
  ]);
});

test("The lookahead over a generic argument reads variadic types", () => {
  assertStatements([
    ["a<(B...) -> C>(d)", "call_expression"],
    ["a<[B...]>(c)", "error"],
    ["a<B...>(c)", "infix_expression"],
  ]);
});

test("The lookahead over a generic argument reads an integer as a type", () => {
  assertStatements([
    ["a<1>(b)", "call_expression"],
    ["a<(1)>(b)", "error"],
    ["a<(-1, B)>(b)", "error"],
    ["a<(1.5)>(b)", "infix_expression"],
    ["f(a < 1e5, b > (c))", "call_expression"],
    ["f(a < 0x1p3, b > (c))", "call_expression"],
    ["f(a < 0xE5, b > (c))", "call_expression"],
  ]);
});

test("The lookahead over a composition reads the prefix of each element", () => {
  assertStatements([
    ["a<A & any B>()", "error"],
    ["a<A & each B>()", "error"],
    ["a<(A) -> A & each B>()", "error"],
    ["a<A & @B C>()", "error"],
    ["a<A & any>()", "infix_expression"],
    ["a<A & each.B>()", "infix_expression"],
    ["a<A & (any B)>()", "call_expression"],
  ]);
});

test("_const and nonisolated(nonsending) precede a type wherever a type stands", () => {
  const alias = "typealias_declaration";
  const fn = "function_declaration";
  assertStatements([
    ["let x: _const Int = 0", "constant_declaration"],
    ["typealias T = [_const Int]", alias],
    ["typealias F = (_const Int, _const [Int]) -> Void", alias],
    ["typealias F = (_ x: _const Int, inout _const Int) -> Void", alias],
    ["typealias T = (_const, _const Int)", alias],
    ["enum E { case a(x: _const Int), b(_const Int) }", "enum_declaration"],
    ["@_specialize(where nonisolated(nonsending) A == B) func f() {}", fn],
    [
      "enum E { case a(nonisolated(nonsending) () async -> A) }",
      "enum_declaration",
    ],
    [
      "f { () -> (nonisolated(nonsending) () async -> A) in b }",
      "trailing_closure_call",
    ],
    ["func f(_const _ x: Int) {}", "error"],
    ["func f(_ x: _const @escaping () -> Void) {}", fn],
    ["func f(_ x: @escaping _const () -> Void) {}", "error"],
    ["func f(_ x: _const borrowing Int!) -> _const sending Int { 0 }", fn],
    ["typealias T = _const inout Int", "error"],
    ["typealias T = _const\nfunc f() {}", alias, fn],
    ["f<(_ x: _const Int) -> Void>()", "call_expression"],
    ["f<_const Int>()", "error"],
    ["[(_const Int) -> Int]()", "error"],
    ["[() -> [_const Int]]()", "error"],
    ["[(inout _const Int) -> Int]()", "call_expression"],
    ["[@Sendable (_: _const Int) -> _const Int]()", "call_expression"],
  ]);
});

test("A type placeholder stands in every position of a type", () => {
  assertStatements([
    ["func f(x: _const _) throws(_) -> [_] {}", "function_declaration"],
    ["func f<T: Box<_>>() where T: Box<_>, _ == T {}", "function_declaration"],
    ["func f<T: _>() {}", "error"],
    ["extension [_] {}", "extension_declaration"],
    ["struct S: nonisolated Box<_> {}", "struct_declaration"],
    ["typealias T = (_) -> _", "typealias_declaration"],
    ["enum E { case a(_, b: [_]) }", "enum_declaration"],
    [
      "protocol P { associatedtype A = [_]\nvar x: [_] { get } }",
      "protocol_declaration",
    ],
    ["do throws(_) {} catch {}", "do_statement"],
    ["let x: _const _ = 1", "constant_declaration"],
    [
      "let f = { (x: _const [_]) throws(_) in x + [1] }",
      "constant_declaration",
    ],
    ["let f: () throws(_) -> [_] = g", "constant_declaration"],
    ["for (x, y): (_, _) in z {}", "for_statement"],
    ["x = y as [_]", "infix_expression"],
    ["let k: KeyPath<Int?, Int> = \\_?.hashValue", "constant_declaration"],
    ["let k = \\_", "error"],
    ["@Peer<_>(1) func f() {}", "function_declaration"],
  ]);
});

test("An implicitly unwrapped type stands wherever a type stands", () => {
  assertStatements([
    ["let x: [Int!: (A, (A, B)!)] = y", "constant_declaration"],
    ["func f<T: A!>(_ x: inout Int!) -> Int! { x }", "function_declaration"],
    ["let f = { (x: Int!) in }", "constant_declaration"],
    ["protocol P { var x: Int! { get } }", "protocol_declaration"],
    ["typealias T = @A Int!", "typealias_declaration"],
    ["if let x: Int! = y {}", "if_statement"],
    ["if case let x: some P! = y {}", "if_statement"],
    ["for x: Int! in y {}", "for_statement"],
    ["a as? B!", "infix_expression"],
    ["f<A!>()", "call_expression"],
  ]);
});

test("Only uninitialized names share a type annotation", () => {
  assertStatements([
    ["let a", "error"],
    ["var x, y = 1", "error"],
    ["let a, b: Int = 1", "error"],
    ["let a = 1, b, c: Int", "constant_declaration"],
    ["var (x, y), z: Int", "error"],
    ["struct S { @Wrapper var x }", "struct_declaration"],
    ["var x: Int { willSet {} }", "error"],
    ["var x: Int?\n{ willSet {} }", "variable_declaration"],
    [
      "var x: Int? { @available(*, deprecated) didSet {} }",
      "variable_declaration",
    ],
    ["func f() { @Wrapper var x: Int { didSet {} } }", "function_declaration"],
    ["struct S { var x: Int { didSet {} } }", "struct_declaration"],
  ]);
});

test("A binding of empty tuples needs neither an annotation nor a value", () => {
  assertStatements([
    ["let ()", "constant_declaration"],
    ["var ((), a: ()), b = 1", "variable_declaration"],
    ["let a = 1, ()\n(b)", "constant_declaration", "parenthesized_expression"],
    ["_const let (), a = 1", "constant_declaration"],
    ["let (a, ())", "error"],
    ["let ((), _)", "error"],
    ["let () { a }", "error"],
  ]);
});

test("A condition ends before a block unless the next line needs a trailing closure", () => {
  assertStatements([
    ["if a { b }\n.c { d }", "if_statement", "trailing_closure_call"],
    ["while a { b }\n.c { d }", "while_statement", "trailing_closure_call"],
    ["for a in b() { c }\n.d", "for_statement", "implicit_member_expression"],
    ["if a { b }.c { d }", "if_statement"],
    ["guard a { b } else {}", "error"],
    ["guard a { b }.ok else {}", "guard_statement"],
    ["guard a({ b }) else {}", "guard_statement"],
    ["guard a { b }, ok else {}", "guard_statement"],
    ["guard let a = copy else {}", "guard_statement"],
    ["guard consume /* c */\nelse {}", "guard_statement"],
    ["guard a == 1.5e3 else {}", "guard_statement"],
    ["if a == 1e3 {}", "if_statement"],
    ["if a { b }\n{ c }", "if_statement"],
    ["func f() {\nif a { b }\n{ c }()\n}", "error"],
    ["func f() {\nif 1 { b }\n{ c }()\n}", "function_declaration"],
    ["if a { (B) -> C }", "if_statement"],
    ["if \\.a { b } + c {}", "if_statement"],
    ["if a { b }/c {}", "if_statement"],
    ["if a { /}/ }\n.b {}", "if_statement"],
    ["if a { b }\n, c { d }", "if_statement"],
    ["for a in b { c }\nwhere d { e }", "for_statement"],
  ]);
});

test("In a condition, a brace that ends its line opens the body", () => {
  assertStatements([
    ["if a { b\n}.c {}", "if_statement"],
    ["if a { /**/ b in\nc\n} == d {}", "if_statement"],
    ["if a(f {\nb\n}) {}", "if_statement"],
    ["repeat {} while a {\nb\n}.c", "repeat_while_statement"],
    ["if a {\nb\n}.c {}", "error"],
    ["if a { // comment\nb\n}.c {}", "error"],
    ["if a { /*\n*/ b in c } == d {}", "error"],
    ["while a, b(c) {\n}, d {}", "error"],
    ["for a in b {\nc\n}\nwhere d {}", "error"],
    ["guard let a = b {\nc\n}.d else {}", "error"],
    ["do {} catch a {\nb\n}, c {}", "error"],
  ]);
});

test("A closure expression can start a condition or loop sequence and leaves the body separate", () => {
  assertStatements([
    ["if { a }() {}", "if_statement"],
    ["if { a }()", "error"],
    ["if {}", "error"],
    ["if ({ a }()) {}", "if_statement"],
    ["if a, { b }() {}", "if_statement"],
    ["guard { a }() else {}", "guard_statement"],
    ["while { a }() {}", "while_statement"],
    ["repeat {} while { a }()", "repeat_while_statement"],
    ["for a in { b }() {}", "for_statement"],
    ["for a in b where { c }() {}", "for_statement"],
  ]);
});

test("A macro without an argument clause takes the first block in a condition", () => {
  assertStatements([
    ["guard #a {} else {}", "guard_statement"],
    ["guard #a() {} else {}", "error"],
    ["guard #a {} {} else {}", "error"],
    ["if #a {}", "error"],
    ["if #a {} {}", "if_statement"],
    ["if #M::a<T> /* gap */\n{}", "error"],
    ["if (#a) {}", "if_statement"],
    ["if let x = #a {}", "error"],
    ["while #a {}", "error"],
    ["for x in #a {}", "error"],
    ["switch #a { case _: break }", "error"],
    ["switch #a {} { case _: break }", "switch_statement"],
  ]);
});

test("A source literal leaves the following block to its statement", () => {
  for (const name of [
    "column",
    "dsohandle",
    "file",
    "fileID",
    "filePath",
    "function",
    "line",
  ]) {
    assertStatements([
      [`if a == #${name} {}`, "if_statement"],
      [`let a = #${name} { b }`, "error"],
      [`struct S {\n#${name}\n}`, "error"],
      [`@A #${name}`, "error"],
    ]);
  }
  assertStatements([
    ["for a in #function {}", "for_statement"],
    ["switch #line { default: a }", "switch_statement"],
    ["#file", "macro_expansion"],
    ["#fileé", "error"],
    ["#filé", "macro_expansion"],
    ["#file\n.a", "member_expression"],
    ["f(\n#line\n)", "call_expression"],
    ["#line", "macro_expansion"],
    ["f { #line }", "trailing_closure_call"],
    ["#selector(a) { b }", "trailing_closure_call"],
    ["#selector(a) {} {}", "error"],
    ["#selector", "error"],
    ["if a == #keyPath(b) {}", "if_statement"],
  ]);
});

test("Selectors take one expression and key path strings one dotted name", () => {
  const value = (source, expected) => [`let a = ${source}`, expected];
  assertStatements([
    value("#selector(b.c(d:))", "constant_declaration"),
    value("#selector(getter: A<B, C>.d)", "constant_declaration"),
    value("#selector(f(b, c))", "constant_declaration"),
    value('#selector("b,c")', "constant_declaration"),
    value("#selector(setter: -b)", "constant_declaration"),
    value("#selector()", "error"),
    value("#selector(b,)", "error"),
    value("#selector(b, c)", "error"),
    value("#selector(b < c, d)", "error"),
    value("#selector(name: b)", "error"),
    value("#selector(getter:)", "error"),
    value("#selector(+)", "error"),
    value("#keyPath(b)", "constant_declaration"),
    value("#keyPath(self.b.`c`)", "constant_declaration"),
    value("#keyPath(b.c(d:).e)", "constant_declaration"),
    value("#keyPath(b . c)", "constant_declaration"),
    value("#keyPath(b/* c */./* d */c)", "constant_declaration"),
    value("#keyPath(await)", "constant_declaration"),
    value("#keyPath()", "error"),
    value("#keyPath(b .c)", "error"),
    value("#keyPath(b?.c)", "error"),
    value("#keyPath(b.0)", "error"),
    value("#keyPath(b())", "error"),
    value("#keyPath(b, c)", "error"),
    value("#keyPath(b: c)", "error"),
    value("#keyPath(super.b)", "error"),
    value("#keyPath($0.b)", "error"),
  ]);
});

test("A diagnostic takes one string and the rest of its line as a separate item", () => {
  assertStatements([
    ['#warning("a")\n.b', "macro_expansion", "implicit_member_expression"],
    ['#warning("a") // b\n(c)', "macro_expansion", "parenthesized_expression"],
    ['f { #warning("a") /*\n*/ }', "trailing_closure_call"],
    ['a; #warning("b")', "identifier", "macro_expansion"],
    ['a\n; #warning("b")\nc', "identifier", "macro_expansion", "identifier"],
    ['struct S {\n#warning("a")\n}', "struct_declaration"],
    ['enum E {\ncase a\n#warning("b")\n}', "enum_declaration"],
    ['protocol P {\n#warning("a")\n}', "protocol_declaration"],
    ['#warning("a"); b', "error"],
    ['f { #warning("a") }', "error"],
    ['@A #warning("b")', "error"],
    ['public #warning("a")', "error"],
    ['a = #error("b")', "error"],
    ['#warning\n("a")', "error"],
    ["#warning(a)", "error"],
    ['#warning("a", b)', "error"],
    ['#warning("\\(a)")', "error"],
  ]);
});

test("A semicolon cannot follow a directive among statements or a location among members", () => {
  assertStatements([
    ["#if A\n#endif\n; b", "error"],
    ['#warning("a")\n; b', "error"],
    ['#sourceLocation(file: "a", line: 1)\n;', "error"],
    ["f {\n#if A\n#endif\n;\n}", "error"],
    ["switch a {\ncase b:\n#if A\n#endif\n; c\n}", "error"],
    ["#if A\n#if B\n#endif\n;\n#endif", "error"],
    ['a = if b {\nc\n#warning("a")\n;\n} else { d }', "error"],
    ['a = if b {\nc\n; #warning("a")\n} else { d }', "infix_expression"],
    [
      "a\n#if A\n.b\n#endif\n; c",
      "postfix_compilation_expression",
      "identifier",
    ],
    ["struct S {\n#if A\n#endif\n; let a = b\n}", "struct_declaration"],
    ['struct S {\n#warning("a")\n;\n}', "struct_declaration"],
    ['struct S {\n#sourceLocation(file: "a", line: 1)\n;\n}', "error"],
  ]);
});

test("Only a single unlabeled element in parentheses can take a trailing closure", () => {
  assertStatements([
    ["(f) {}", "trailing_closure_call"],
    ["(_: f) {}", "trailing_closure_call"],
    ["(f,) {}", "trailing_closure_call"],
    ["() {}", "error"],
    ["(f, g) {}", "error"],
    ["(label: f) {}", "error"],
  ]);
});

test("Another closure can follow the closures of a call, subscript or macro", () => {
  assertStatements([
    ["a() { b } { c }", "trailing_closure_call"],
    ["a[b] { c }\n{ d }", "trailing_closure_call"],
    ["#a { b } { c }", "trailing_closure_call"],
    ["a { b } { c }", "error"],
    ["a() { b } { c } { d }", "error"],
    ["a() { b } { c }.d { e }", "trailing_closure_call"],
    ["a\n#if A\n.b() { c } { d }\n#endif", "postfix_compilation_expression"],
    [
      "a\n#if A\n.b[c] { d } e: { f }\n{ g }\n#endif",
      "postfix_compilation_expression",
    ],
    ["a\n#if A\n.b { c } { d }\n#endif", "error"],
    ["a\n#if A\n.b()! { c } { d }\n#endif", "error"],
    ["a\n#if A\n.b() { c } { d } { e }\n#endif", "error"],
  ]);
});

test("A labeled closure needs a valid label and no control body behind it", () => {
  assertStatements([
    ["a { b }\n`c d`: { e }", "trailing_closure_call"],
    ["a { b } ``: { c }", "error"],
    ["a { b } ` `: { c }", "error"],
    ["a { b } `+`: { c }", "error"],
    ["a { b } inout: { c }", "error"],
    ["a { b } default: { c }", "error"],
    ["if a { b } c: { d } {}", "error"],
    ["if (a { b } c: { d }) {}", "if_statement"],
    ["if #a { b } c: { d } {}", "if_statement"],
  ]);
});

test("Loops take variables and repeat blocks need a condition", () => {
  assertStatements([
    ["for var (a, b) in c {}", "for_statement"],
    ["for (a, var b) in c {}", "for_statement"],
    ["for let a in b {}", "error"],
    ["repeat { a } while b", "repeat_while_statement"],
    ["a: repeat { b } while c", "labeled_statement"],
    ["repeat { a }", "error"],
    ["f(repeat { a })", "call_expression"],
  ]);
});

test("Attributes on the next line start a declaration or belong to a type", () => {
  const call = "a = nonisolated(nonsending)\n";
  assertStatements([
    [`${call}@A final class C {}`, "infix_expression", "class_declaration"],
    [
      `${call}@A nonisolated func f() {}`,
      "infix_expression",
      "function_declaration",
    ],
    [
      `${call}@A open(set) var b = 1`,
      "infix_expression",
      "variable_declaration",
    ],
    [`${call}@A () async -> B`, "infix_expression"],
    [
      "return\n@A open(set) var b = 1",
      "return_statement",
      "variable_declaration",
    ],
    ["return\n@A () -> B", "return_statement"],
    ["#if A\n@B\n#endif\nopen(set) var c = 1", "variable_declaration"],
    ["#if A\n@B\n#endif\nopen(set)", "error"],
  ]);
});

test("Words in front of a type start an operand only together with the type", () => {
  assertStatements([
    ["[any P]()", "call_expression"],
    ["[any, some]", "array_literal"],
    ["any\nP", "identifier", "identifier"],
    ["any Any", "error"],
    ["-any P", "error"],
    ["-@A B", "error"],
    ["a + -@A B", "error"],
    ["-(Int) -> Int", "error"],
    ["-[@A B]()", "prefix_expression"],
    ["Any.self", "member_expression"],
    ["[nonisolated(nonsending) () -> A]()", "call_expression"],
    ["f(nonisolated(nonsending))", "call_expression"],
    ["f(nonisolated (nonsending))", "call_expression"],
    ["a = nonisolated (nonsending)\nb", "infix_expression", "identifier"],
    ["a = nonisolated(nonsending)\nb", "infix_expression"],
    [
      "a = nonisolated(nonsending)\nlet b = c",
      "infix_expression",
      "constant_declaration",
    ],
    [
      "a = nonisolated(nonsending)\n(b + c)",
      "infix_expression",
      "parenthesized_expression",
    ],
    [
      "a = nonisolated(nonsending)\nb.self",
      "infix_expression",
      "member_expression",
    ],
    ["nonisolated(nonsending) (b + c)", "call_expression"],
    ["(a) throws(E) -> b", "function_type"],
    ["(a) ->+ b", "infix_expression"],
    ["(a)\nasync -> b", "function_type"],
    ["(a)\nasync ->/**/ b", "function_type"],
    ["a\nasync ->- b", "identifier", "infix_expression"],
    ["a throws(E) -> b", "error"],
    ["let x = [Int -> Int]()", "error"],
    ["let x = [(Int) -> Int]()", "constant_declaration"],
    ["let x = [(Int...) -> Void]()", "error"],
    ["let x = [(sending Int) -> Void]()", "error"],
    ["let x = [(_ x: Int) -> Int]()", "error"],
    ["let x = [@Sendable (sending Int) -> Void]()", "constant_declaration"],
    ["let x = [@Sendable (Int...) -> Void]()", "constant_declaration"],
    [
      "let x = [(nonisolated(nonsending) () async -> sending A) -> B]()",
      "constant_declaration",
    ],
    ["let x = [(Int) -> (Int) -> Int]()", "constant_declaration"],
    ["let x = [(@escaping () -> Int) -> Void]()", "constant_declaration"],
    [
      "let x = [(_: @Sendable @autoclosure () -> Int) -> A]()",
      "constant_declaration",
    ],
    ["[(any) -> A]()", "call_expression"],
    ["[(any P, each) -> any.A]()", "call_expression"],
    ["[(any\nP) -> A]()", "error"],
    ["[(any (P)) -> A]()", "error"],
    ["[(await) -> A]()", "error"],
    ["[(A.await, [B.each.await?]) -> A.await]()", "call_expression"],
    ["[(self, repeat each self) -> [self]]()", "call_expression"],
    ["\\[self: self].b", "key_path_expression"],
    ["\\self<A>?.b", "key_path_expression"],
    ["\\[A<self>].b", "error"],
    ["\\[await of A].b", "key_path_expression"],
    ["\\[1 of self].b", "error"],
    ["[([[A,] of B]) -> C]()", "error"],
    ["a\nasync let b = c", "identifier", "constant_declaration"],
    ["a rethrows -> b", "error"],
  ]);
});

test("Contextual words name types behind any, some, each or a suppression sign", () => {
  assertStatements([
    ["let a: any any", "constant_declaration"],
    ["let a: some ~some", "constant_declaration"],
    ["let a: each each", "constant_declaration"],
    ["let a: each", "error"],
    ["let a: Any<B>", "error"],
    ["let a: B.Any", "error"],
    ["a<any ~any>(b)", "call_expression"],
    ["a<each>(b)", "infix_expression"],
    ["a<(isolated B) -> C>(d)", "call_expression"],
    ["a<isolated (B)>(c)", "infix_expression"],
  ]);
});

test("A pack expansion takes the whole expression after it", () => {
  assertStatements([
    ["f(repeat a + each b)", "call_expression"],
    ["f(try repeat a ? b : c)", "call_expression"],
    ["f(a + repeat b)", "call_expression"],
    ["let a = b + repeat c", "constant_declaration"],
    ["a = repeat each b", "infix_expression"],
    ["f(-repeat b)", "error"],
    ["a + repeat { b } while c", "error"],
  ]);
});

test("An adjacent binding needs its own keyword after a binding or a case", () => {
  assertStatements([
    ["guard let x = a, y = b else {}", "error"],
    ["guard let x = a, let y = b else {}", "guard_statement"],
    ["guard let x = a, ok, y = b else {}", "guard_statement"],
    ["if let x, y == b {}", "if_statement"],
    ["if let x, y.z = b {}", "if_statement"],
    ["if let x, y/*gap*/=/*gap*/b {}", "error"],
    ["while var x = a, (y, _) = b {}", "error"],
    ["if case .a = x, `y` = b {}", "error"],
  ]);
});

test("An opaque type stands in every position of a type but needs its constraint", () => {
  assertStatements([
    ["typealias T = some P", "typealias_declaration"],
    ["typealias T = (Int) -> [some P]", "typealias_declaration"],
    ["enum E { case x(some P, y: [some P]) }", "enum_declaration"],
    ["func f(_ x: some P) -> [some P] { [x] }", "function_declaration"],
    ["typealias T = some", "error"],
    ["typealias T = @A some", "error"],
    ["typealias T = @A some.B", "error"],
    ["enum E { case x(some) }", "error"],
    ["enum E { case x(y: @A some?) }", "error"],
    ["typealias T = @A ~some", "typealias_declaration"],
    ["typealias T = any some", "typealias_declaration"],
    ["typealias T = M.some", "typealias_declaration"],
  ]);
});

test("An optional mark after a boxed composition needs parentheses", () => {
  assertStatements([
    ["let a: any (A & B)? = nil", "constant_declaration"],
    ["let a: (some A & B)! = nil", "constant_declaration"],
    ["let a: any A?! = nil", "constant_declaration"],
    ["let a: any A & B?.C", "constant_declaration"],
    ["let a = [any A?]()", "constant_declaration"],
    ["let a: any A & B? = nil", "error"],
    ["let a: any A & ~B?", "error"],
    ["func f(_ x: some A & B!) {}", "error"],
    ["typealias A = any B & C?", "error"],
    ["let a = [any A & B?]()", "error"],
  ]);
});

test("Three dots after a type mark a variadic parameter or a range operator in an expression", () => {
  assertStatements([
    ["func f(a: A ...) {}", "function_declaration"],
    ["func f(a: A\n...) {}", "function_declaration"],
    ["let a = b as A ... c", "constant_declaration"],
    ["let a = b as A\n... c", "constant_declaration"],
    ["let a = b as A? ... c", "constant_declaration"],
    ["let a: A\n...b", "constant_declaration", "prefix_expression"],
    ["let a: A ...", "error"],
    ["let a: A\n....b", "constant_declaration", "prefix_expression"],
    ["let a = b as A ..< c", "constant_declaration"],
    ["let a = b as A\n...+ c", "constant_declaration"],
    ["let a = (b as A) ... c", "constant_declaration"],
    ["let a: A\n..<b", "constant_declaration", "prefix_expression"],
    ["let a = f<A> ... c", "constant_declaration"],
    ["let a: some A...", "constant_declaration"],
    ["var a: some A ... { b }", "variable_declaration"],
    ["var a: some A... { didSet {} }", "variable_declaration"],
    ["let a: [some A]\n...", "constant_declaration"],
    ["let a: G<some A>..., b: B", "constant_declaration"],
    ["var a: inout (some A) -> B... { b }", "variable_declaration"],
    ["let (a, b): (some A, B)...", "constant_declaration"],
    ["let a: [A]...", "error"],
    ["let a: () throws(some A) -> B...", "error"],
    ["let a: `some`...", "error"],
    ["let a: [some A]... = b", "error"],
    ["let a: some A\n...b", "error"],
  ]);
});

test("A member on the line after the mark of a boxed type belongs to that type", () => {
  assertStatements([
    ["a\nlet b: any C?\n.D", "identifier", "constant_declaration"],
    ["a\nlet b: some C?\n.D!", "identifier", "constant_declaration"],
    ["a\nfunc f() -> any C?\n.D {}", "identifier", "function_declaration"],
    ["a\nlet b = c as any C?\n.D", "identifier", "constant_declaration"],
    ["a\nlet b: any C?\n.d()", "error"],
  ]);
});

test("A composition takes type names after the ampersand and prefixes before the first type", () => {
  assertStatements([
    ["typealias T = A & any", "typealias_declaration"],
    ["typealias T = A & /*gap*/ some", "typealias_declaration"],
    ["typealias T = A & any B", "error"],
    ["typealias T = A & some B", "error"],
    ["typealias T = G<A & some>", "typealias_declaration"],
    ["f<A & some>(x)", "infix_expression"],
    ["f<A & B>(x)", "call_expression"],
    ["typealias T = any A & B", "typealias_declaration"],
    ["typealias T = A & `any`", "typealias_declaration"],
    ["typealias T = A & M.some", "typealias_declaration"],
    ["let x = a & any", "constant_declaration"],
  ]);
});

test("The target of each ends before an ampersand", () => {
  assertStatements([
    ["let a: each A & B", "error"],
    ["let a: A & each B", "error"],
    ["let a: (each A) & B", "constant_declaration"],
    ["func f<each T>(_ x: repeat each T & P) {}", "error"],
    ["f<each T & P>(x)", "error"],
    ["x as each T& 1", "error"],
    ["x as each T &1", "error"],
    ["() -> each T & 1", "error"],
  ]);
  const parser = createParser();
  for (const [source, kind, ...parts] of [
    ["x as each T & 1", "infix_expression", "x", "each T", "1"],
    ["x as? each T.A? & 1", "infix_expression", "x", "each T.A?", "1"],
    ["x is each (A, B) & 1", "infix_expression", "x", "each (A, B)", "1"],
    ["x as each ~A & 1", "infix_expression", "x", "each ~A", "1"],
    ["x as () -> each T & 1", "infix_expression", "x", "() -> each T", "1"],
    ["x as @A each T & 1", "infix_expression", "x", "@A each T", "1"],
    ["() -> each T & P", "composition_type", "each T", "P"],
    ["[(repeat P & each T) -> A]()", "composition_type", "P", "each T"],
    ["\\[each T & P].a", "composition_type", "each T", "P"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [node] = root.descendantsOfType(kind);
    assert.deepEqual(
      node?.namedChildren
        .filter((child) => child?.type !== "infix_operator")
        .map((child) => child?.text),
      parts,
      source,
    );
  }
});

test("Only a bound name can omit its value in a condition", () => {
  assertStatements([
    ["if let a: A, var b {}", "if_statement"],
    ["if let self {}", "if_statement"],
    ["if let (self, a) = b {}", "if_statement"],
    ["if let $a {}", "if_statement"],
    ["while let ($a, _) = b, var `$c` = d {}", "while_statement"],
    ["if let $0 = a {}", "error"],
    ["if let (a) {}", "error"],
    ["if let _ {}", "error"],
    ["if case let a: A {}", "if_statement"],
    ["if case let a? {}", "error"],
    ["if case let a as A {}", "error"],
    ["if case .a {}", "error"],
    ["let (self, a) = b", "error"],
    ["switch a { case .b(let self), let self?: c }", "switch_statement"],
  ]);
});

test("A borrowing binding takes one name on its line inside a case pattern or a condition", () => {
  assertStatements([
    ["switch a { case borrowing b where c: b }", "switch_statement"],
    [
      "switch a { case (borrowing b, _), .c(d: borrowing self): e }",
      "switch_statement",
    ],
    ["switch a { case let (borrowing b, c): b }", "switch_statement"],
    ["switch a { case b(borrowing c): c }", "switch_statement"],
    ["if case borrowing a {}", "if_statement"],
    ["if case let borrowing a: A = b {}", "if_statement"],
    ["if let borrowing a = b, var borrowing `c` {}", "if_statement"],
    ["guard let (borrowing a, $b) = c else {}", "guard_statement"],
    ["for case borrowing a in b {}", "for_statement"],
    ["do {} catch borrowing a {}", "do_statement"],
    ["if let borrowing {}", "if_statement"],
    [
      "switch a { case borrowing, borrowing(b), borrowing.c: d }",
      "switch_statement",
    ],
    ["switch a { case borrowing\nb: c }", "error"],
    ["switch a { case borrowing b?: c }", "error"],
    ["switch a { case borrowing b as B: c }", "error"],
    ["switch a { case borrowing b.c: d }", "error"],
    ["switch a { case borrowing _: b }", "error"],
    ["let borrowing a = b", "error"],
    ["for borrowing a in b {}", "error"],
    ["if borrowing a = b {}", "error"],
  ]);
});

test("await cannot be a name in a condition or a compilation condition", () => {
  assertStatements([
    ["if await a {}", "if_statement"],
    ["if a, await b {}", "if_statement"],
    ["let await = a", "constant_declaration"],
    ["if let await = a {}", "error"],
    ["guard let await else {}", "error"],
    ["while case let await = a {}", "error"],
    ["if case await = a {}", "error"],
    ["#if await\n#endif", "error"],
    ["#if !A || await\n#endif", "error"],
    ["#if !await || !await\n#endif", "conditional_compilation_block"],
  ]);
});

test("The end of a case pattern separates patterns from expressions", () => {
  const parser = createParser();
  function patternType(source) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [item] = root.descendantsOfType("case_item");
    return item.childForFieldName("pattern")?.type;
  }
  for (const [pattern, type] of [
    ["a?", "optional_pattern"],
    ["a??", "optional_pattern"],
    ["a?!", "postfix_expression"],
    ["a?++", "postfix_expression"],
    ["a?.?", "postfix_expression"],
    ["a?.b", "member_expression"],
    ["a? ./**/b", "member_expression"],
    ["a?\n./**/b", "member_expression"],
    ["a?(b)", "call_expression"],
    ["a? (b)", "call_expression"],
    ["a? { b }", "trailing_closure_call"],
    ["a?\n#if A\n.b\n#endif\n", "postfix_compilation_expression"],
    ["a? == b", "infix_expression"],
    ["(a?)", "tuple_pattern"],
    ["(a?).b", "member_expression"],
    ["(a, b?).0", "member_expression"],
    ["a(b?)", "enum_case_pattern"],
    ["a(b?)(c)", "call_expression"],
    ["(a, b)", "tuple_pattern"],
    ["(a, b) as C", "type_casting_pattern"],
    ["a as C", "infix_expression"],
    ["a as B as C", "infix_expression"],
    ["_ as C", "type_casting_pattern"],
    ["let (1 as Int).hashValue", "value_binding_pattern"],
    ["let .some(1) as Int? as Int?", "value_binding_pattern"],
    ["let a.b", "value_binding_pattern"],
    ["let -1", "value_binding_pattern"],
    ["let is A", "value_binding_pattern"],
  ])
    assert.equal(patternType(`switch x { case ${pattern}: y }`), type);
  for (const [clause, type] of [
    ["catch a? { b }", "optional_pattern"],
    ["catch a? { b } {}", "trailing_closure_call"],
    ["catch a? { b }.c {}", "member_expression"],
    ["catch a? { b }\n.c", "optional_pattern"],
  ])
    assert.equal(patternType(`do {} ${clause}`), type);
  for (const invalid of ["is A as B", "let let a", "let is A as B"])
    assert.equal(
      parser.parse(`switch x { case ${invalid}: y }`).rootNode.hasError,
      true,
      invalid,
    );
});

test("A binding prefers patterns and takes any other form as an expression", () => {
  const parser = createParser();
  for (const [pattern, type] of [
    ["a", "identifier"],
    ["self", "identifier"],
    ["a?", "optional_pattern"],
    ["self?", "optional_pattern"],
    ["a as B", "type_casting_pattern"],
    ["(a, b)", "tuple_pattern"],
    [".a(b)", "enum_case_pattern"],
    ["a(b)", "enum_case_pattern"],
    ["a!", "postfix_expression"],
    ["self?.a", "member_expression"],
    ["(a, b).0", "member_expression"],
    ["(a as B).c", "member_expression"],
    ["a(b + 1)", "call_expression"],
    ["self(a)", "call_expression"],
    ["self[a]", "subscript_expression"],
    ["a as? B", "infix_expression"],
    ["a as B as C", "infix_expression"],
    ["a as B + c", "infix_expression"],
    ["a ? b : c", "conditional_expression"],
    ["-a", "prefix_expression"],
    ["&a", "prefix_expression"],
    ["[a]", "array_literal"],
    ["M::a", "module_qualified_name"],
  ]) {
    const root = parser.parse(`if case let ${pattern} = value {}`).rootNode;
    assert.equal(root.hasError, false, pattern);
    const [binding] = root.descendantsOfType("value_binding_pattern");
    assert.deepEqual(
      binding.namedChildren.map((node) => node.type),
      [type],
      pattern,
    );
  }
});

test("The pattern of a case condition ends before the equal sign", () => {
  const parser = createParser();
  for (const [pattern, type] of [
    ["a", "identifier"],
    ["(a).b", "member_expression"],
    ["1...2", "infix_expression"],
    ["A.b<c>", "infix_expression"],
    ["a as? B", "infix_expression"],
    ["_ as B", "type_casting_pattern"],
    ["is B", "type_casting_pattern"],
    ["a ? b : c", "conditional_expression"],
    ["try a", "try_expression"],
    ["repeat each a", "ownership_expression"],
    ["(a = b)", "tuple_pattern"],
  ]) {
    const root = parser.parse(`if case ${pattern} = value {}`).rootNode;
    assert.equal(root.hasError, false, pattern);
    const [condition] = root.descendantsOfType("case_condition");
    assert.equal(condition.childForFieldName("pattern")?.type, type, pattern);
    assert.equal(condition.childForFieldName("value")?.text, "value", pattern);
  }
  assertStatements([
    ["if case a=b {}", "if_statement"],
    ["if case a = b = c {}", "if_statement"],
    ["if case a =b {}", "error"],
    ["if case a= b {}", "error"],
  ]);
});

test("A binding pattern contains no other let or var", () => {
  assertStatements([
    ["switch a { case (let b, var c): d }", "switch_statement"],
    ["switch a { case (let (b, c), .d(var e)): f }", "switch_statement"],
    [
      "switch a { case let (b, { let c = 1; return c }()): d }",
      "switch_statement",
    ],
    ["switch a { case let (b, var c): d }", "error"],
    ["switch a { case let (let b)?: c }", "error"],
    ["if case var .a(let b) = c {}", "error"],
    ["for case let (a, .b(let c)) in d {}", "error"],
    ["do {} catch let a(b, let c) {}", "error"],
    ["let (var a, b) = c", "error"],
  ]);
});

test("A call in a pattern is an enum case when an argument can only be a pattern", () => {
  const parser = createParser();
  for (const [type, patterns] of [
    [
      "enum_case_pattern",
      [
        "a(let b)",
        "a(1, b: var c)",
        "a(is B)",
        "a(_)",
        "a(b?)",
        "a((b, _))",
        "a(b(let c))",
        "a(b, (c(d?), e))",
        "a(let b)?",
        "a(let b) as C",
        "(a(let b), 1)",
        "let a(b)",
        "let a(b.c, d)",
        "let a(b as C)?",
        "let a(b?)",
        "let a(_)",
        "let a(b, -)",
      ],
    ],
    [
      "call_expression",
      [
        "a()",
        "a()?",
        "a(1)",
        "a(b)?",
        "a(.b)",
        "a((b, c))",
        "a(b?.c)",
        "a(b) as C",
        "let a()",
        "let a(1)",
        "let a(b.c)",
        "let a(-)",
      ],
    ],
  ])
    for (const pattern of patterns) {
      const root = parser.parse(`switch x { case ${pattern}: y }`).rootNode;
      assert.equal(root.hasError, false, pattern);
      const [call] = root.descendantsOfType([
        "call_expression",
        "enum_case_pattern",
      ]);
      assert.equal(call.type, type, pattern);
    }
  for (const invalid of [
    "a\n(let b)",
    "a<B>(let c)",
    "a(let b).c",
    "a(let b)(c)",
    "a(let b) + c",
    "[a(let b)]",
    "self(let a)",
    "self.a(let b)",
  ])
    assert.equal(
      parser.parse(`switch x { case ${invalid}: y }`).rootNode.hasError,
      true,
      invalid,
    );
});

test("Casts in a binding start at the pattern being cast", () => {
  const parser = createParser();
  for (const [pattern, castText, operand] of [
    ["var self as T", "self as T", "identifier"],
    ["let (a, b) as (A, B)", "(a, b) as (A, B)", "tuple_pattern"],
    ["let (a as Int) as Any", "(a as Int) as Any", "tuple_pattern"],
    ["var .some(x) as T?", ".some(x) as T?", "enum_case_pattern"],
    ["let x? as T?", "x? as T?", "optional_pattern"],
    ["let .some(x as T)", "x as T", "identifier"],
    ["var (self as T, _)", "self as T", "identifier"],
  ]) {
    const root = parser.parse(`if case ${pattern} = value {}`).rootNode;
    assert.equal(root.hasError, false, pattern);
    const [binding] = root.descendantsOfType("value_binding_pattern");
    assert.equal(binding.text, pattern);
    const [cast] = binding.descendantsOfType("type_casting_pattern");
    assert.equal(cast.text, castText);
    assert.equal(cast.firstNamedChild?.type, operand, pattern);
  }
});

test("A body can consist of a conditional value with a keyword before it or a cast after it", () => {
  assertStatements([
    [
      "func f() throws -> A { try if a { b } else { c } }",
      "function_declaration",
    ],
    [
      "func f() async -> A { await switch a { default: b }; }",
      "function_declaration",
    ],
    [
      "let x = { a in try await if a { b } else { c } as A }",
      "constant_declaration",
    ],
    ["var x: A { unsafe if a { b } else { c } }", "variable_declaration"],
    [
      "var x: A { get throws { try if a { b } else { c } } }",
      "variable_declaration",
    ],
    [
      "struct S { subscript(a: A) -> B { unsafe if a { b } else { c } } }",
      "struct_declaration",
    ],
    [
      "struct S { var x: A { borrow { unsafe if a { b } else { c } } } }",
      "struct_declaration",
    ],
    [
      "func f() -> A {\n#if B\nunsafe if a { b } else { c }\n#else\nd\n#endif\n}",
      "function_declaration",
    ],
    [
      'func f() -> A {\n#warning("a")\nunsafe if a { b } else { c }\n#if B\nlet d = e\n#endif\n}',
      "function_declaration",
    ],
    [
      "func f() -> A {\n#if B\nd\n#endif\na\nunsafe if a { b } else { c }\n}",
      "error",
    ],
    ["func f() -> A { let a = b; unsafe if a { b } else { c } }", "error"],
    ["func f() -> A { if a { b } else { c } as A }", "function_declaration"],
    [
      "let x = { switch a { case b: c; default: d } as A }",
      "constant_declaration",
    ],
    ["func f() -> A { if a { b } else { c } as A as B }", "error"],
    ["func f() -> A { d; if a { b } else { c } as A }", "error"],
    ["func f() { if a { b } else { c } as A }", "error"],
    ["func f() throws { try if a { b } else { c } }", "error"],
    ["struct S { init() { unsafe if a { b } else { c } } }", "error"],
    ["do { unsafe if a { b } else { c } }", "error"],
    ["unsafe if a { b } else { c }", "error"],
  ]);
});

test("A value branch is one value or statements that end in throw or fallthrough", () => {
  assertStatements([
    ["if ok { a(); b() }", "if_statement"],
    ["let x = unsafe if true { 1 }", "error"],
    ["let x = if true { 1 } else { 2 }", "constant_declaration"],
    ["let x = (if true { 1 } else { 2 })", "error"],
    ["let x = if a { (@B C).self } else { d }", "constant_declaration"],
    ["let x = if a { @B C } else { d }", "error"],
    ["let x = if true { print(1); 2 } else { 0 }", "error"],
    ["let x = if ok { a } else { throw b }", "constant_declaration"],
    ["let x = if ok { a } else { b(); throw c }", "constant_declaration"],
    [
      "let x = if ok { if a { b }; throw c } else { d }",
      "constant_declaration",
    ],
    ["let x = if ok { throw a; b } else { c }", "error"],
    ["let x = if ok { a(); return } else { b }", "error"],
    ["let x = if ok { a } else { b } as T as U", "constant_declaration"],
    [
      "let x = if ok { if a { b } else { c } as T } else { d }",
      "constant_declaration",
    ],
    ["let x = if ok { if a { b } else { c } as T as U } else { d }", "error"],
    ["let x = if ok { a } else { b } as? T", "error"],
    ["x = if ok { a } else { b }", "infix_expression"],
    ["let x = [switch 1 { default: 1 }]", "error"],
    ["func f(_ x: Never) { switch x {} }", "function_declaration"],
    [
      "enum E {}\nfunc f(_ x: E) { let y = switch x {} }",
      "enum_declaration",
      "function_declaration",
    ],
    ["if let a = if ok { x } else { nil } { print(a) }", "if_statement"],
    ["let x = switch 1 { default: 1 }", "constant_declaration"],
    ["let x = switch 1 { default: a(); b() }", "error"],
    [
      "let x = switch 1 { case 1: a(); fallthrough; default: b }",
      "constant_declaration",
    ],
    [
      'let x = if ok {\n#warning("a")\n1\n#warning("b")\n} else { 2 }',
      "constant_declaration",
    ],
    [
      "let x = if ok {\n#if A\n1\n#else\nthrow b\n#endif\n} else { 2 }",
      "constant_declaration",
    ],
    [
      "let x = switch 1 {\ndefault:\n#if swift(>=7)\na b\n#elseif A\n1\n#endif\n}",
      "constant_declaration",
    ],
    [
      'let x = if ok { 1\n#if A\n#warning("a")\n#endif\n} else { 2 }',
      "constant_declaration",
    ],
    [
      "let x = if ok {\n#if A\n1\n2\n#else\n3\n#endif\n} else { 2 }",
      "constant_declaration",
    ],
    [
      "let x = switch 1 {\n#if A\ncase 1: a(); return\n#endif\ndefault: 2\n}",
      "constant_declaration",
    ],
    [
      "let x = if ok {\n1\n#if A\nlet a = b\n#endif\n} else { 2 }",
      "constant_declaration",
    ],
    [
      "let x = if ok { throw a\n#if A\nlet b = c\n#endif\n} else { 2 }",
      "constant_declaration",
    ],
    ['let x = if ok { a(); b()\n#warning("c")\n} else { 2 }', "error"],
    [
      "let x = if ok {\n#if A\na()\n#endif\nthrow b\n} else { c }",
      "constant_declaration",
    ],
    [
      "let x = if ok {\n#if A\nlet a = b\n#endif\n1\n} else { 2 }",
      "constant_declaration",
    ],
    [
      "let x = if ok { a()\n#if A\nthrow b\n#else\nthrow c\n#endif\n} else { d }",
      "constant_declaration",
    ],
    [
      "func f() -> T { return switch x { case 1: a; default: b } }",
      "function_declaration",
    ],
    ["switch x { default: a(); b() }", "switch_statement"],
  ]);
});

test("A conditional value can be assigned only by a whole statement or a whole value", () => {
  const value = "if a { 1 } else { 2 }";
  assertStatements([
    [`x = ${value}`, "infix_expression"],
    [`x[0]!.y = ${value} as T`, "infix_expression"],
    [`unsafe x = ${value}`, "infix_expression"],
    [`let y: Void = x = ${value}`, "constant_declaration"],
    [`f { [y = x = ${value}] in y }`, "trailing_closure_call"],
    [`func f() { return x = ${value} }`, "function_declaration"],
    [`x = if a { y = ${value} } else { () }`, "infix_expression"],
    [`(x = ${value})`, "error"],
    [`f(x = ${value})`, "error"],
    [`[x = ${value}]`, "error"],
    [`"\\(x = ${value})"`, "error"],
    [`x = y = ${value}`, "error"],
    [`x + y = ${value}`, "error"],
    [`try x = ${value}`, "error"],
    [`if x = ${value} {}`, "error"],
    ["x = y = switch a { default: 1 }", "error"],
  ]);
});

test("Observers, coroutine yields and borrowing accessors constrain the property body", () => {
  assertStatements([
    ["struct S { var x: Int { get { 0 } willSet {} } }", "error"],
    [
      "struct S { var x: Int { get { 0 } set {} _modify { fatalError() } } }",
      "struct_declaration",
    ],
    ["struct S { var x: (Int, Int) { _read { yield (1, 2) } } }", "error"],
    [
      "struct S { var x: (Int, Int) { _read { yield ((1, 2)) } } }",
      "struct_declaration",
    ],
    ["var v: T { _read { yield () } }", "error"],
    [
      "var v: T { _read { let n = if ok { yield a; throw b } else { c } } }",
      "variable_declaration",
    ],
    ["var v: T { _read { let n = if ok { yield(a) } else { b } } }", "error"],
    [
      "struct S { var v = 0; var x: Int { borrow { return v } consuming mutate { return &v } } }",
      "struct_declaration",
    ],
  ]);
});

test("One token behind yielding stands for the getter", () => {
  const struct = (body, expected) => [
    `struct S { var a: A { ${body} } }`,
    expected,
  ];
  assertStatements([
    struct("yielding get { b }", "struct_declaration"),
    struct("yielding\nget async { b }", "struct_declaration"),
    struct("@B mutating yielding get { b }", "struct_declaration"),
    struct("yielding c { b }", "struct_declaration"),
    struct("yielding\nset async { b }", "struct_declaration"),
    struct("yielding c { b } set { d }", "struct_declaration"),
    struct("yielding `borrow` { b }", "struct_declaration"),
    struct("yielding 1 { b }", "struct_declaration"),
    struct('yielding "a" async { b }', "struct_declaration"),
    struct("yielding ( { b }", "struct_declaration"),
    struct("yielding + { b }", "struct_declaration"),
    struct("get { b } yielding c { d }", "error"),
    struct("yielding mutating get { b }", "error"),
    struct("yielding borrow { b }", "error"),
    struct("yielding mutate { b }", "error"),
    struct("yielding c.d { b }", "error"),
    struct("yielding 1 2 { b }", "error"),
    struct("yielding () { b }", "error"),
    struct("yielding #a { b }", "error"),
    struct("yielding", "error"),
    struct("yielding()", "error"),
    struct("yielding { b }", "error"),
    ["protocol P { var a: A { yielding get set } }", "protocol_declaration"],
    ["protocol P { var a: A { yielding b set } }", "protocol_declaration"],
    ["protocol P { var a: A { yielding mutate } }", "error"],
    ["let yielding = a", "constant_declaration"],
  ]);
});

test("An accessor name is never a call at the start of a property or subscript body", () => {
  const property = (body, expected) => [
    `struct S { var a: A {\n${body}\n} }`,
    expected,
  ];
  const skipped = "#if swift(>=7)\n@B\n#endif\n";
  assertStatements([
    property("mutating\nget { b }", "struct_declaration"),
    property("mutating\nget", "error"),
    property("mutating\nget()", "error"),
    property("mutating\n`get`()", "struct_declaration"),
    property("b\nget()", "struct_declaration"),
    property("set = b", "error"),
    property(`${skipped}yielding get { b }`, "struct_declaration"),
    property(`${skipped}yielding()`, "error"),
    ["struct S { subscript(a: A) -> B {\nmutating\nset\n} }", "error"],
    [`func f() {\n${skipped}get()\n}`, "function_declaration"],
    [`func f() {\n${skipped}set = b\n}`, "function_declaration"],
  ]);
});

test("A variadic parameter takes no default and labels its successor", () => {
  assertStatements([
    ["let x: A...", "error"],
    ["let x: (Int...)", "error"],
    ["typealias T = (Int, Int...)", "error"],
    ["typealias T = (Int, Int...) -> Int", "typealias_declaration"],
    ["typealias T = (Int..., Int...) -> Int", "error"],
    ["typealias T = (inout Int...) -> Int", "typealias_declaration"],
    ["typealias T = (Int..., Int) -> Int", "typealias_declaration"],
    ["typealias T = ((Int...), Int) -> Int", "typealias_declaration"],
    ["let x: (_ a: ((Int...))) -> Int", "constant_declaration"],
    ["typealias T = ((Int...), Int...) -> Int", "error"],
    ["typealias T = ((_: Int...)) -> Int", "error"],
    ["typealias T = ((Int...))", "error"],
    ["typealias T = ((Int...)..., Int) -> Int", "typealias_declaration"],
    ["func f(_ x: (Int...)) {}", "error"],
    ["func f(_ x: ((Int...,))...) {}", "function_declaration"],
    ["func f(_ x: (_: Int...)...) {}", "error"],
    [
      "struct S { subscript(x: (Int...)...) -> Int { 0 } }",
      "struct_declaration",
    ],
    ["let f = { (a: (Int...)...) in }", "constant_declaration"],
    ["func f(_ x: inout Int...) {}", "function_declaration"],
    ["func f(_ x: Int... = []) {}", "error"],
    ["func f(_ x: Int...) {}", "function_declaration"],
    ["func f(_ x: Int..., _ y: Int) {}", "error"],
    ["func f(_ x: Int..., y: Int...) {}", "function_declaration"],
    ["func f(_ x: Int..., y: Int, _ z: Int) {}", "function_declaration"],
    ["protocol P { func f(_ x: Int..., _ y: Int) }", "error"],
    ["struct S { subscript(x: Int..., y: Int) -> Int { 0 } }", "error"],
    [
      "struct S { subscript(x: Int..., y y: Int) -> Int { 0 } }",
      "struct_declaration",
    ],
    ["let f = { (a: Int..., b: Int) in b }", "constant_declaration"],
    ["func f(_ x: repeat each T, y: Int) {}", "function_declaration"],
    ["func f(_ x: repeat each T, _ y: Int) {}", "error"],
    ["func f(_ x: Int..., _ y: repeat each T) {}", "error"],
    ["struct S { subscript(x: repeat each T, y: Int) -> Int { 0 } }", "error"],
    ["let f = { (a: repeat each T, b: Int) in b }", "constant_declaration"],
  ]);
});

test("A variadic macro parameter may have a default and an unlabeled successor", () => {
  assertStatements([
    ["macro m(_ x: Int..., _ y: Int) = #n", "macro_declaration"],
    ["macro m(_ x: repeat each T, _ y: Int) = #n", "macro_declaration"],
    ["macro m(_ x: Int... = [], y: Int...) = #n", "macro_declaration"],
    ["macro m(_ x: repeat each T = a) = #n", "error"],
  ]);
});

test("A single element forms a tuple only as a pack expansion", () => {
  assertStatements([
    ["(_: 1)", "parenthesized_expression"],
    ["(1,)", "parenthesized_expression"],
    ["(_: +,)", "parenthesized_expression"],
    ["(try repeat a) { b }", "trailing_closure_call"],
    ["(repeat a)", "tuple_expression"],
    ["(_: repeat a,)", "tuple_expression"],
    ["(repeat a) { b }", "error"],
    ["(label: repeat a)", "tuple_expression"],
    ["(label: repeat a,)", "tuple_expression"],
    ["(label: 1)", "error"],
    ["(label: 1,)", "error"],
    ["(label: try repeat a)", "error"],
    ["()", "tuple_expression"],
    ["(_: 1, label: 2,)", "tuple_expression"],
  ]);
});

test("Parameters of a function type take labels only where an expression can start", () => {
  assertStatements([
    ["[(a: A, B, c: inout C) -> D]()", "call_expression"],
    ["[((a: @escaping () -> A) async -> B) -> C]()", "call_expression"],
    ["((a: A) -> B).self", "member_expression"],
    ["let x: (a: A) -> B", "error"],
    ["[@C (a: A) -> B]()", "error"],
    ["[((a: A)) -> B]()", "error"],
    ["[(_ a: A) -> B]()", "error"],
    ["[(a: A...) -> B]()", "error"],
  ]);
});

test("Types inside an expression follow its rules up to a generic argument", () => {
  assertStatements([
    ["[([A,]) -> [B: C,]]()", "call_expression"],
    ["\\[A,].b", "key_path_expression"],
    ["\\([A: B,]?).c", "key_path_expression"],
    ["\\[(a: A) -> B].c", "key_path_expression"],
    ["[(A<(_ b: B, C...) -> D>) -> E]()", "call_expression"],
    ["let a: [A,]", "error"],
    ["[(A<[B,]>) -> C]()", "error"],
    ["[([2 of [A,]]) -> B]()", "error"],
    ["\\[(_ a: A) -> B].c", "error"],
    ["[(A<(b: B) -> C>) -> D]()", "error"],
    ["[(some A?) -> B]()", "error"],
    ["\\[some A].b", "error"],
  ]);
});

test("A tuple type with a single element omits its label", () => {
  assertStatements([
    ["typealias T = (label: Int)", "error"],
    ["typealias T = (_: Int)", "typealias_declaration"],
  ]);
});

test("Isolation can occur on either side of ownership or sending", () => {
  const fn = "function_declaration";
  const alias = "typealias_declaration";
  assertStatements([
    ["func f(_ x: inout /*gap*/ isolated A) {}", fn],
    ["func f(_ x: borrowing nonisolated(nonsending) () async -> Void) {}", fn],
    [
      "func f(_ x: nonisolated(nonsending) consuming @escaping () async -> Void) {}",
      fn,
    ],
    ["func f(_ x: __shared sending A) {}", fn],
    ["func f(_ x: sending isolated A) {}", fn],
    ["func f() -> nonisolated(nonsending) sending () async -> Void {}", fn],
    ["typealias F = (isolated inout A) -> Void", alias],
    [
      "typealias F = (nonisolated(nonsending) inout () async -> Void) -> Void",
      alias,
    ],
    ["typealias F = (consuming sending isolated A) -> Void", alias],
    ["let f = { (x: isolated inout A) in }", "constant_declaration"],
    [
      "struct S { subscript(x: isolated sending A) -> Int { 0 } }",
      "struct_declaration",
    ],
    ["func f(_ x: borrowing sending A) {}", "error"],
    ["func f(_ x: borrowing isolated sending A) {}", "error"],
    ["func f(_ x: sending isolated consuming A) {}", "error"],
    ["func f(_ x: inout isolated borrowing A) {}", "error"],
    ["func f(_ x: isolated inout isolated A) {}", "error"],
    ["typealias F = (sending isolated sending A) -> Void", "error"],
    [
      "typealias F = nonisolated(nonsending) nonisolated(nonsending) () async -> Void",
      "error",
    ],
    ["let f = { (x: borrowing sending A) in }", "error"],
    [
      "func f(_ x: @Sendable nonisolated(nonsending) () async -> Void) {}",
      "error",
    ],
  ]);
});

test("Specifiers combine before the type of a parameter or result", () => {
  const fn = "function_declaration";
  assertStatements([
    ["func f(_ x: isolated _const inout sending A = A()) {}", fn],
    ["func f(_ x: isolated inout A...) {}", fn],
    [
      "struct S { subscript(x: inout isolated A) -> Int { 0 } }",
      "struct_declaration",
    ],
    ["func f() -> sending isolated A {}", "error"],
    ["func f<T>(_ x: T) -> sending where T: A {}", fn],
    ["func f<T>(_ x: T) -> _const where T: A {}", fn],
    [
      "protocol P { func f() -> sending\nfunc g() -> sending }",
      "protocol_declaration",
    ],
    ["let x = [(inout isolated A) -> Int]()", "constant_declaration"],
    ["let x = [(isolated inout A) -> Int]()", "error"],
    [
      "let x = [(nonisolated(nonsending) inout () async -> Void) -> Int]()",
      "error",
    ],
    [
      "let x = [(nonisolated(nonsending) sending @escaping () async -> Void) -> Int]()",
      "constant_declaration",
    ],
    [
      "let x = [() -> nonisolated(nonsending) sending () async -> Void]()",
      "constant_declaration",
    ],
    ["let x = [nonisolated(nonsending) sending () async -> Void]()", "error"],
  ]);
});

test("A tilde after a contextual specifier has to be a prefix operator", () => {
  const fn = "function_declaration";
  assertStatements([
    ["func f(a: isolated ~A) {}", fn],
    ["func f(a: isolated\n~A) {}", fn],
    ["func f(a: isolated~A) {}", "error"],
    ["func f(a: isolated ~ A) {}", "error"],
    ["func f(a: isolated ~/**/A) {}", "error"],
    ["func f(a: inout~A) {}", fn],
    ["func f(a: inout ~ A) {}", fn],
    ["func f(a: inout sending~A) {}", "error"],
    ["func f(a: nonisolated(nonsending)~A) {}", fn],
    ["let a: _const ~A = b", "constant_declaration"],
    ["let a: _const~A = b", "error"],
    ["let a = [(inout ~A) -> B]()", "constant_declaration"],
    ["let a = [(inout~A) -> B]()", "error"],
    ["[nonisolated(nonsending) ~A]()", "call_expression"],
    ["[() -> nonisolated(nonsending) ~A]()", "call_expression"],
    ["[() -> nonisolated(nonsending)~A]()", "error"],
    ["[nonisolated(nonsending)~A]", "array_literal"],
    ["a = nonisolated(nonsending) sending ~ b", "infix_expression"],
    ["a<any ~A>(b)", "call_expression"],
    ["a<any~A>(b)", "infix_expression"],
  ]);
});

test("An inline array counts with a type or an integer whose sign touches it", () => {
  const forms = (array, valid) => [
    [`let a: ${array}`, valid ? "constant_declaration" : "error"],
    [`let a = ${array}()`, valid ? "constant_declaration" : "error"],
  ];
  assertStatements([
    ...forms("[3 of A]", true),
    ...forms("[-3 of A]", true),
    ...forms("[- 3 of A]", false),
    ...forms("[A.B of C]", true),
    ...forms("[(A) of B]", true),
    ...forms("[_ of A]", true),
    ...forms("[[3 of A] of B]", true),
    ...forms("[3 of\nA]", true),
    ...forms("[3\nof A]", false),
    ...forms("[A of\nB]", true),
    ...forms("[A\nof B]", false),
    ...forms("[A\n/* b */ of B]", false),
    ["let a = [b + c of A]()", "error"],
    ["let a = [of]", "constant_declaration"],
    ["let a = [b: of]", "constant_declaration"],
  ]);
});

test("A name spelled of can stand on the line below an attribute, a specifier or `_`", () => {
  assertStatements([
    ["func f(@A\nof b: C) {}", "function_declaration"],
    ["func f(a: borrowing\nof) {}", "function_declaration"],
    ["let a: @A\nof", "constant_declaration"],
    ["let a: [@A\nof of B]", "constant_declaration"],
    ["let a: (_\nof: A) -> B", "constant_declaration"],
  ]);
});

test("A generic parameter is constrained by a named, boxed or suppressed type", () => {
  const parameter = (constraint, expected) => [
    `func f<T: ${constraint}>() {}`,
    expected,
  ];
  assertStatements([
    parameter("A.B<C>", "function_declaration"),
    parameter("~A & B", "function_declaration"),
    parameter("any A", "function_declaration"),
    parameter("A?", "function_declaration"),
    parameter("@A B", "error"),
    parameter("(A)", "error"),
    parameter("[A]", "error"),
    parameter("() -> A", "error"),
    parameter("Self", "error"),
    parameter("_", "error"),
  ]);
});

test("A capture without a name binds only self", () => {
  const capture = (item, expected) => [`f { [${item}] in }`, expected];
  assertStatements([
    capture("self", "trailing_closure_call"),
    capture("self = a", "trailing_closure_call"),
    capture("weak self = a", "trailing_closure_call"),
    capture("unowned(unsafe) self", "trailing_closure_call"),
    capture("weak weak", "trailing_closure_call"),
    capture("weak", "error"),
    capture("unowned", "error"),
    capture("weak = a", "error"),
  ]);
});

test("Projected names are references that no declaration introduces", () => {
  assertStatements([
    ["import $A", "import_declaration"],
    ["import A.$b", "import_declaration"],
    ["let a: $A", "constant_declaration"],
    ["let a = ($b: c, d)", "constant_declaration"],
    ["f($a: b)", "call_expression"],
    ["f { $a in b }", "trailing_closure_call"],
    ["a: while b { continue $a }", "labeled_statement"],
    ["precedencegroup A { higherThan: $B }", "precedencegroup_declaration"],
    ["infix operator +: $A", "operator_declaration"],
    ["let $a = b", "error"],
    ["func f(a $b: A) {}", "error"],
    ["enum E { case a($b: C) }", "error"],
    ["let a: ($b: C, d: E)", "error"],
    ["let a: ($b: C) -> D", "error"],
    ["$a: while b {}", "error"],
    ["precedencegroup $A {}", "error"],
  ]);
});

test("Any type position can name a member type called self", () => {
  assertStatements([
    ["let a: A.self.B", "constant_declaration"],
    ["let a: any P.self", "constant_declaration"],
    ["func f() -> [A.self] {}", "function_declaration"],
    ["class A: B.self {}", "class_declaration"],
    ["extension A.self {}", "extension_declaration"],
    ["a as B.self", "infix_expression"],
    ["let a: self", "error"],
  ]);
});

test("Async is a result type name after the arrow and an effect before it", () => {
  assertStatements([
    ["func f() -> async {}", "function_declaration"],
    ["func f() -> await {}", "error"],
    ["func f() ->\nasync {}", "function_declaration"],
    ["func f() ->\nawait {}", "function_declaration"],
    ["let a: () -> async.B", "constant_declaration"],
    ["let a: () -> async Int", "error"],
    ["let a: () async -> B", "constant_declaration"],
    ["let a: () -> asyncB", "constant_declaration"],
    ["func f() -> `async` {}", "function_declaration"],
    ["func f() -> [async] {}", "function_declaration"],
    ["struct S { subscript(a: A) -> async { b } }", "struct_declaration"],
    ["f { () -> async in a }", "trailing_closure_call"],
    ["macro m() -> async", "macro_declaration"],
  ]);
});

test("Only a single unlabeled type passes parameter modifiers through parentheses", () => {
  const fn = "function_declaration";
  assertStatements([
    ["func f(_ x: ((inout /*gap*/ Int,))) {}", fn],
    ["func f(_ x: (consuming Int), y: (isolated inout A)) {}", fn],
    ["func f(_ x: (@escaping () -> Void), y: (@autoclosure () -> Int)) {}", fn],
    ["func f(_ x: (inout (Int, Int))) {}", fn],
    ["struct S { init(_ x: (inout Int)) {} }", "struct_declaration"],
    ["let f = { (x: (inout Int)) in x += 1 }", "constant_declaration"],
    ["typealias F = (_ x: (inout Int), Int) -> Void", "typealias_declaration"],
    ["let _ = [((inout _const Int)) -> Void]()", "constant_declaration"],
    ["let _ = [((borrowing Int)) -> Void]()", "error"],
    ["func f(_ x: (_: inout Int)) {}", "error"],
    ["func f(_ x: (value: inout Int)) {}", "error"],
    ["func f(_ x: (inout Int, Int)) {}", "error"],
    ["func f(_ x: (inout Int)?) {}", "error"],
    ["func f(_ x: [(inout Int)]) {}", "error"],
    ["typealias T = (inout Int)", "error"],
    ["func f(_ x: (inout Int) -> (inout Int)) {}", "error"],
  ]);
});

test("Specifiers stand on both sides of an attribute or a parenthesis", () => {
  const fn = "function_declaration";
  assertStatements([
    ["func f(_ x: (_const inout Int) = 1) {}", fn],
    ["func f(_ x: (inout Int) -> Void = { _ in }) {}", fn],
    ["func f(_ x: (inout Int)...) {}", fn],
    ["func f(_ x: (inout borrowing Int)) {}", "error"],
    ["func f(_ x: inout (sending (inout Int))) {}", fn],
    ["func f(_ x: @escaping (inout @autoclosure () -> Void)) {}", fn],
    ["func f(_ x: @escaping inout () -> Void) {}", "error"],
    [
      "struct S { subscript(x: (inout Int)) -> Int { 0 } }",
      "struct_declaration",
    ],
    ["func f() -> @A (sending Int) { 1 }", fn],
    ["func f() -> (isolated A) {}", "error"],
    [
      "typealias F = () -> (sending @escaping () -> Void)",
      "typealias_declaration",
    ],
  ]);
});

test("The inout parameter modifier and prefix ampersand have separate syntax", () => {
  assertStatements([
    ["let x: inout Int", "error"],
    ["func f() -> inout Int { 1 }", "error"],
    ["func f(_ x: inout @Sendable () -> Void) {}", "function_declaration"],
    ["func f(_ y: inout Int) { inout x = &y }", "error"],
    ["func f(_ y: inout Int) { let x = &y }", "function_declaration"],
    ["func f(_ y: inout Int) { return &y }", "function_declaration"],
    ["func f(_ y: inout Int) { &y }", "function_declaration"],
    [
      "struct S { var x: Int { borrow { a } mutate { f()\n&a } } }",
      "struct_declaration",
    ],
    [
      "struct S { var x: Int { borrow { a } mutate { if b { return unsafe &a }; unsafe &c } } }",
      "struct_declaration",
    ],
    [
      "struct S { var x: Int { _read { yield a } _modify { yield unsafe &a } } }",
      "struct_declaration",
    ],
    [
      "struct S { var x: Int { borrow { return a } mutate { if flag { return &a } else { return &b } } } }",
      "struct_declaration",
    ],
    [
      "struct S { var x: Int { borrow { return a } mutate { let f = { return &a }; return &b } } }",
      "struct_declaration",
    ],
    [
      "func f(_ x: inout Int) { x += 1 }; func g(_ x: inout Int) { f(&x) }",
      "function_declaration",
      "function_declaration",
    ],
    ["f(x: &y)", "call_expression"],
    ['"\\(&y, x: &y)"', "string_literal"],
    ["f((&y))", "call_expression"],
    ["f(unsafe &y)", "call_expression"],
    ["f((&.y))", "call_expression"],
    ["let x = a & b", "constant_declaration"],
  ]);
});

test("A prefix ampersand takes an adjacent operand in expressions and patterns", () => {
  assertStatements([
    ["guard &a == b else { return }", "guard_statement"],
    ["f(a, &b == c)", "call_expression"],
    ["x = a == &b ? c : d", "conditional_expression"],
    ["x = &a", "infix_expression"],
    ["x = (&a) == b", "infix_expression"],
    ["x = &a as T", "infix_expression"],
    ["x = a ? &b : c", "conditional_expression"],
    ["let x = [&a]", "constant_declaration"],
    ["let x = &", "error"],
    ["x = a == & b", "error"],
    ["f(&a as T)", "call_expression"],
    ["f(&a = b)", "call_expression"],
    ["f(&a ? b : c)", "call_expression"],
    ["if case &a = b {}", "if_statement"],
    ["do {} catch &a {}", "do_statement"],
    ["if case let .a(&b.c) = d {}", "if_statement"],
    ["if case &a as T as U = b {}", "if_statement"],
  ]);
});

test("A prefix ampersand keeps postfix operations inside its operand", () => {
  assertStatements([
    ["x = &`a b`.0 - y", "infix_expression"],
    ["x = &self.a!.b[c, d](e) - y", "infix_expression"],
    ["x = &(a).b { c }.d - y", "infix_expression"],
    ["x = &A::B<[C]>.d - y", "infix_expression"],
    ["x = &a // b\n  .c\n  - y", "infix_expression"],
    ["x = &1.5 - y", "infix_expression"],
    ['x = &#"a"#.b - y', "infix_expression"],
    ["x = &#a<B>(c) { d } - y", "infix_expression"],
    ["x = &\\A.b[c] - y", "infix_expression"],
    ["x = &a .+. b", "infix_expression"],
    ["x = &a</b", "infix_expression"],
    ["f(&a < b, c > 1)", "call_expression"],
    ["x = &a -b", "error"],
    ["x = &a+", "infix_expression"],
    ["x = &#a", "infix_expression"],
    ["x = &a\n-b", "infix_expression", "prefix_expression"],
    ["x = &A<B>\ny", "infix_expression", "identifier"],
  ]);
});

test("Subscript arguments accept prefix ampersands with and without labels", () => {
  assertStatements([
    ["a[&b]", "subscript_expression"],
    ["a[b: &c]", "subscript_expression"],
    ["let k = \\A.[&b]", "constant_declaration"],
    ["a[f(&b), &b == c]", "subscript_expression"],
  ]);
});

test("Field lookups do not reach the fields of nested nodes", () => {
  const parser = createParser();
  for (const [source, type, field, expected] of [
    ["extension A { func f() {} }", "extension_declaration", "member"],
    ["protocol P { func f(a: A) }", "parameter_clause", "name"],
    ["let a = (b: c, d: e)", "tuple_expression", "label"],
    ["#if a\nb\n#endif", "conditional_compilation_block", "condition"],
    ["a() { b } { c }", "trailing_closure_call", "closure", "{ c }"],
  ]) {
    const [node] = parser.parse(source).rootNode.descendantsOfType(type);
    assert.equal(node.childForFieldName(field)?.text, expected, source);
  }
});
