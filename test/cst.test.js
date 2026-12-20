import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

test("Recovery stops before the next declaration after a malformed item", () => {
  const parser = createParser();
  for (const invalid of [
    "final @A func f() {}",
    "final\nfinal class C {}",
    "public private var x: T",
    "@package(x) var v: T",
    "@sending var x: T",
    "@sending(1) func bad() {}",
    "unsafe;",
    "let value = M::",
    "let value = unsafe as T",
    "let `a\\b` = 1",
    "var v: T { _read { yield&x } }",
    "let r = #/[\\d-a]/#",
    "let r = #/(?C#a)/#",
    "let r = /\\c/",
  ]) {
    const root = parser.parse(`${invalid}\nlet intact = 123\n`).rootNode;
    assert.equal(root.hasError, true, invalid);
    assert.equal(root.lastNamedChild?.type, "constant_declaration", invalid);
    assert.equal(root.lastNamedChild?.text, "let intact = 123", invalid);
    assert.equal(root.lastNamedChild?.hasError, false, invalid);
  }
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
      source: "#/\\g{-12}\\k<word-1>(?+12)\\01234\\c\\M-a/#",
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
        "\\M-",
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
    "let `any`: `Type` = `two words`\nlet f = { $0 + 1 }\nlet x = $label\n",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(root.descendantsOfType("identifier").map(leaves), [
    ["`", "any", "`"],
    ["`", "Type", "`"],
    ["`", "two words", "`"],
    ["f"],
    ["$0"],
    ["x"],
    ["$label"],
  ]);
});

test("condition and availability versions keep each component and dot", () => {
  const root = createParser().parse(
    "#if compiler(>=10.42)\n#endif\n#if canImport(A, _version: 1.2)\n#endif\nif #available(macOS 13.1, *) {}\n",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(root.descendantsOfType("version").map(leaves), [
    ["10", ".", "42"],
    ["1", ".", "2"],
    ["13", ".", "1"],
  ]);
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
    "typealias F = @convention(`c`) () -> Void",
    "#if `compiler`(>=5.9)\n#endif",
    "#if `os`(macOS)\n#endif",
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
