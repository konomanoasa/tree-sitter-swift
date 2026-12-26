import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildParser,
  createTreeSitter,
  root as repository,
} from "../scripts/tree-sitter.js";
import { createParser } from "./support/parser.js";

const nodeTypes = JSON.parse(
  readFileSync(join(repository, "src/node-types.json"), "utf8"),
);

test("Nodes that always have a child without a field require one in the node types", () => {
  for (const name of [
    "condition_list",
    "constant_declaration",
    "parenthesized_expression",
  ]) {
    const node = nodeTypes.find((entry) => entry.type === name && entry.named);
    assert.equal(node.children.required, true, name);
  }
});

test("Node types distinguish required and optional single fields across syntax variants", () => {
  const required = {
    accessor_declaration: { body: false },
    await_expression: { operand: true },
    capture_item: { name: true, value: false },
    case_condition: { pattern: true, type_annotation: false, value: false },
    closure_parameter: { type_annotation: false },
    closure_signature: { parameters: false, result: false },
    for_statement: { pattern: true, type_annotation: false },
    generic_parameter: { type_annotation: false },
    generic_requirement: { left: true, right: true },
    inline_array_expression: { count: true, element: true },
    inline_array_type: { count: true, element: true },
    key_path_component: { member: false },
    labeled_closure: { closure: true },
    macro_declaration: { result: false },
    macro_expansion: { arguments: false },
    optional_binding_condition: { type_annotation: false },
    ownership_expression: { operand: true },
    parameter: { type_annotation: true, default_value: false },
    return_statement: { value: false },
    string_interpolation: { label: false, value: false },
    throw_statement: { value: true },
    try_expression: { operand: true },
    tuple_type_element: { default_value: false },
    yield_statement: { value: true },
  };
  for (const [name, fields] of Object.entries(required)) {
    const node = nodeTypes.find((entry) => entry.type === name && entry.named);
    for (const [field, expected] of Object.entries(fields)) {
      assert.equal(node.fields[field].required, expected, `${name}.${field}`);
      assert.equal(node.fields[field].multiple, false, `${name}.${field}`);
    }
  }
});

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

test("A grouped parameter's type field belongs only to its tuple element", () => {
  const parser = createParser();
  const source = "typealias F = ((inout Int), _ x: (sending Int)) -> Void";
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false);
  for (const tuple of root.descendantsOfType("tuple_type")) {
    assert.equal(tuple.childForFieldName("type"), null, tuple.text);
  }
  assert.deepEqual(
    root
      .descendantsOfType("tuple_type_element")
      .map((element) => element.childForFieldName("type")?.text),
    ["(inout Int)", "inout Int", "(sending Int)", "sending Int"],
  );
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

test("The text field of a quoted name belongs only to its identifier", () => {
  const parser = createParser();
  for (const [source, name] of [
    ["@available(`swift` 5.0) func f() {}", "swift"],
    ["@inline(`never`) func f() {}", "never"],
    ["func f<`T`>() {}", "T"],
    ["var x: `M`::A", "M"],
    ["#if `os`(iOS)\n#endif", "os"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const holders = [];
    const visit = (node) => {
      const text = node.childForFieldName("text");
      if (text) holders.push([node.type, text.text]);
      node.namedChildren.forEach(visit);
    };
    visit(root);
    assert.deepEqual(holders, [["identifier", name]], source);
  }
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

test("A cast of a prefix ampersand stays a pattern in a case condition", () => {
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

test("Swift rejects decoding failures even inside inactive code", () => {
  using runner = createTreeSitter();
  const library = buildParser(runner);
  const file = join(runner.directory, "input.swift");
  const parser = createParser();
  for (const [before, after] of [
    ["#!a", "b\n"],
    ["//a", "b\n"],
    ["/*a", "b*/"],
    ['let x = "a', 'b"'],
    ["let \x60a", "b\x60 = 1"],
    ["let x = /a", "b/"],
    ["let x = #/a", "b/#"],
    ['#if compiler(>=99)\nlet x = "a', 'b"\n#endif\n'],
    ["#if compiler(>=99)\n//a", "b\n#endif\n"],
  ]) {
    writeFileSync(
      file,
      Buffer.concat([
        Buffer.from(before),
        Buffer.from([0xff]),
        Buffer.from(after),
      ]),
    );
    const result = runner.run([
      "parse",
      "--encoding",
      "utf8",
      "--lib-path",
      library,
      "--lang-name",
      "swift",
      file,
    ]);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /ERROR|MISSING/);
    for (const unit of ["\uD800", "\uDC00"]) {
      assert.equal(
        parser.parse(`${before}${unit}${after}`).rootNode.hasError,
        true,
        before,
      );
    }
    assert.equal(
      parser.parse(`${before}\uFFFD${after}`).rootNode.hasError,
      false,
      before,
    );
    assert.equal(
      parser.parse(`${before}😀${after}`, null, {
        bufferSize: before.length + 2,
      }).rootNode.hasError,
      false,
      before,
    );
  }
});

test("UTF-16 buffer boundaries preserve the source text of each leaf", () => {
  const parser = createParser();
  for (const [source, expected] of [
    ["let a𝒜b = 1", "a𝒜b"],
    ["let r = /a😀b/", "😀"],
    ["let r = #/(?<a𝒜b>x)/#", "a𝒜b"],
    ["let r = #/(?<🅰>a)/#", "🅰"],
    ["let r = #/\\k<a𝒜b>/#", "a𝒜b"],
    ["let r = #/\\x41\u{e0100}+/#", "1\u{e0100}"],
    ["let r = #/\\Q\\E\u{e0100}\\E/#", "E\u{e0100}"],
    ["let r = #/(?(R\u{e0100})b)/#", "R\u{e0100}"],
    ["let r = #/(?<R\u{1f3fc}>x)(?(R\u{1f3fc})b)/#", "R\u{1f3fc}"],
    ["let r = #/👩🏽‍💻+/#", "👩🏽‍💻"],
  ]) {
    const index = source.search(/[\ud800-\udbff]/);
    for (let bufferSize = 2; bufferSize <= index + 2; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.equal(root.hasError, false, source);
      assert.equal(root.descendantForIndex(index).text, expected, source);
    }
  }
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
