import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-swift";
import Parser from "tree-sitter";
import { createTreeSitter, root } from "../scripts/tree-sitter.js";
import { createParser } from "./support/parser.js";

const query = new Parser.Query(language, language.HIGHLIGHTS_QUERY);

function highlight(source) {
  const tree = createParser().parse(source);
  assert.equal(tree.rootNode.hasError, false);
  const captures = query.captures(tree.rootNode);
  for (const { node } of captures) assert.equal(node.childCount, 0, node.type);
  return captures;
}

function finalCaptures(source) {
  const captures = new Map();
  for (const { node, name } of highlight(source))
    captures.set(node.startIndex, [node.text, name]);
  return [...captures.values()];
}

test("Module selectors preserve the roles of selected names", () => {
  const captures = finalCaptures(
    "@A::available(x: B::v) let x: C::T = D::make<E::U>().F::run()\n#G::log(H::read())",
  );
  assert.deepEqual(
    captures.filter(([text]) => /^[A-H]$|^::$/.test(text)),
    [..."ABCDEFGH"].flatMap((name) => [
      [name, "module"],
      ["::", "punctuation.delimiter"],
    ]),
  );
  assert.deepEqual(
    captures.filter(([text]) =>
      ["available", "v", "T", "make", "U", "run", "log", "read"].includes(text),
    ),
    [
      ["available", "attribute"],
      ["v", "variable"],
      ["T", "type"],
      ["make", "function.call"],
      ["U", "type"],
      ["run", "function.method.call"],
      ["log", "function.macro"],
      ["read", "function.call"],
    ],
  );
});

test("Division, regex delimiters and an internal quantifier have separate captures", () => {
  const source = 'let n = a / b\nlet r = #/[a-z]+/#\nlet s = try Regex("a+")';
  const captures = highlight(source);
  assert.deepEqual(
    captures
      .filter((c) => ["/", "#/", "/#", "+", "a+"].includes(c.node.text))
      .map((c) => [c.node.text, c.name]),
    [
      ["/", "operator"],
      ["#/", "punctuation.delimiter"],
      ["+", "operator"],
      ["/#", "punctuation.delimiter"],
      ["a+", "string"],
    ],
  );
});

test("Contextual modifiers, captures and boolean literals highlight only their leaves", () => {
  const captures = highlight(
    "public final class Box { private(set) var enabled = true }\nlet r = #/(?<word>[a-z]+)(?i:x)\\k<word>/#",
  );
  assert.deepEqual(
    captures
      .filter(({ name }) => name === "keyword.modifier")
      .map(({ node }) => node.text),
    ["public", "final", "private", "set", "i"],
  );
  assert.deepEqual(
    captures
      .filter(({ name }) => name === "label")
      .map(({ node }) => node.text),
    ["word", "word"],
  );
});

test("Regex class escapes, character escapes and numeric references retain separate captures", () => {
  const captures = highlight(String.raw`#/(?:a)(b)\1\d[\D]\n/#`);
  assert.deepEqual(
    captures
      .filter(({ name }) =>
        [
          "punctuation.special",
          "character.special",
          "string.special.symbol",
          "string.escape",
        ].includes(name),
      )
      .map(({ name, node }) => [node.text, name]),
    [
      ["?", "punctuation.special"],
      ["\\", "string.special.symbol"],
      ["1", "string.special.symbol"],
      ["\\d", "character.special"],
      ["\\D", "character.special"],
      ["\\n", "string.escape"],
    ],
  );
});

test("A regex escape and a qualified attribute name have separate captures", () => {
  const source = String.raw`#/a +\{(?x: b  c)/#
@Module.Mark func f() {}`;
  const captures = highlight(source);
  assert.deepEqual(
    captures
      .filter((c) => ["attribute", "string.escape"].includes(c.name))
      .map((c) => [c.name, c.node.text]),
    [
      ["string.escape", "\\{"],
      ["attribute", "Mark"],
    ],
  );
});

test("Accessor keywords are highlighted only in accessor position", () => {
  const captures = highlight(
    "struct S { var item: Int { borrowing borrow { return storage } mutating mutate { return &storage } }\nvar next: Int { yielding get { 1 } } }\nlet mutate = item",
  );
  assert.deepEqual(
    captures
      .filter((c) => c.name === "keyword.modifier")
      .map((c) => c.node.text),
    ["borrowing", "mutating", "yielding"],
  );
  assert.deepEqual(
    captures
      .filter((c) => c.name === "keyword.function")
      .map((c) => c.node.text),
    ["borrow", "mutate", "get"],
  );
  assert.deepEqual(
    captures
      .filter((c) => c.name === "variable" && c.node.text === "mutate")
      .map((c) => c.node.text),
    ["mutate"],
  );
});

test("Generic and implicit calls, closure parameters and interpolation labels have distinct roles", () => {
  const captures = highlight(String.raw`let a = build<T>(value)
let b = obj.map<Int> { n in n }
let c = .some(42)
let d = "\(radix /*gap*/: value, fmt: style)\(value)"
let e = obj
#if DEBUG
.run /*gap*/ { x, y in x }
.pick<T>(value)
.items[0]()
#endif`);
  assert.deepEqual(
    captures
      .filter(({ name }) =>
        [
          "function.call",
          "function.method.call",
          "variable.parameter",
          "label",
        ].includes(name),
      )
      .map(({ node, name }) => [node.text, name]),
    [
      ["build", "function.call"],
      ["map", "function.method.call"],
      ["n", "variable.parameter"],
      ["some", "function.method.call"],
      ["radix", "label"],
      ["fmt", "label"],
      ["run", "function.method.call"],
      ["x", "variable.parameter"],
      ["y", "variable.parameter"],
      ["pick", "function.method.call"],
    ],
  );
});

test("Only yield statements in accessor scope receive the return capture", () => {
  const captures = highlight(`yield(x)
var v: T {
  _read {
    yield(x)
    let a = yield(x)
    if ok { yield(x) } else { yield(y) }
    let f = { [n = yield(x)] in yield(n) }
    defer { yield(x) }
    obj.yield(x)
  }
}`);
  assert.deepEqual(
    captures
      .filter(
        ({ node, name }) =>
          node.text === "yield" &&
          ["keyword.return", "function.call", "function.method.call"].includes(
            name,
          ),
      )
      .map(({ name }) => name),
    [
      "function.call",
      "keyword.return",
      "function.call",
      "keyword.return",
      "keyword.return",
      "function.call",
      "function.call",
      "function.call",
      "function.method.call",
    ],
  );
});

test("The CLI accepts the Swift highlight query and its capture names", () => {
  using runner = createTreeSitter();
  const sample = join(runner.directory, "sample.swift");
  const captures = join(runner.directory, "captures.txt");
  const settings = JSON.parse(
    readFileSync(join(root, ".tsqueryrc.json"), "utf8"),
  );
  writeFileSync(
    captures,
    `${Object.keys(settings.valid_captures.highlights).join("\n")}\n`,
  );
  writeFileSync(sample, "let r = #/[a-z]+/#\n");
  const result = runner.run([
    "highlight",
    "--check",
    "--captures-path",
    captures,
    "--scope",
    "source.swift",
    "--config-path",
    runner.configPath,
    sample,
  ]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /Non-standard highlight captures/);
});

test("Conditional members retain their binding captures without affecting local declarations", () => {
  const captures = highlight(`#if A
let global = 0
#endif
struct S {
  let plain = 1
  #if B
  var first = global, second = 2
  #elseif C
  #if D
  let nested = 3
  #endif
  #else
  var other: Int
  #endif
  func f() {
    #if E
    let local = 4
    struct Inner {
      #if F
      let inner = 5
      #endif
    }
    #endif
  }
}`);
  assert.deepEqual(
    captures
      .filter((c) => c.name === "variable.member")
      .map((c) => c.node.text),
    ["plain", "first", "second", "nested", "other", "inner"],
  );
  assert.deepEqual(
    captures
      .filter((c) => ["global", "local"].includes(c.node.text))
      .map((c) => [c.node.text, c.name]),
    [
      ["global", "variable"],
      ["global", "variable"],
      ["local", "variable"],
    ],
  );
});

test("Functions, methods and operator declarations retain their roles across conditional branches", () => {
  const source = [
    "func global<T>(_ value: T) {}",
    "struct Box {",
    "  func run() { func local() {} }",
    "  #if ACTIVE",
    "  func `repeat`() {}",
    "  #else",
    "  func other() {}",
    "  #endif",
    "  static func + (lhs: Box, rhs: Box) -> Box { lhs }",
    "}",
  ].join("\n");
  assert.deepEqual(
    finalCaptures(source).filter(([text]) =>
      ["global", "T", "run", "local", "repeat", "other", "+"].includes(text),
    ),
    [
      ["global", "function"],
      ["T", "type.definition"],
      ["T", "type"],
      ["run", "function.method"],
      ["local", "function"],
      ["repeat", "function.method"],
      ["other", "function.method"],
      ["+", "operator"],
    ],
  );
});

test("Loop delimiters, jumps and the closure separator have distinct roles", () => {
  const source =
    "for x in xs { if ok { continue }; break }\nlet f = { y in y }";
  assert.deepEqual(
    finalCaptures(source).filter(([text]) =>
      ["for", "in", "continue", "break"].includes(text),
    ),
    [
      ["for", "keyword.repeat"],
      ["in", "keyword.repeat"],
      ["continue", "keyword"],
      ["break", "keyword"],
      ["in", "keyword"],
    ],
  );
});

test("Pack expansion, ownership operators, loops and calls distinguish contextual keywords", () => {
  const captures = finalCaptures(`let a = copy x
let b = consume y
let c = (repeat each xs)
typealias Tuple = (repeat each T)
repeat {} while ok
copy(x)
consume(y)
each(z)`);
  assert.deepEqual(
    captures.filter(([text]) =>
      ["copy", "consume", "repeat", "each"].includes(text),
    ),
    [
      ["copy", "keyword.operator"],
      ["consume", "keyword.operator"],
      ["repeat", "keyword.modifier"],
      ["each", "keyword.modifier"],
      ["repeat", "keyword.modifier"],
      ["each", "keyword.modifier"],
      ["repeat", "keyword.repeat"],
      ["copy", "function.call"],
      ["consume", "function.call"],
      ["each", "function.call"],
    ],
  );
});

test("Property names in every type body use the member capture in conditional branches", () => {
  for (const kind of [
    "struct",
    "class",
    "actor",
    "enum",
    "extension",
    "protocol",
  ]) {
    const body = kind === "protocol" ? "{ get }" : "{ 1 }";
    const captures = highlight(`${kind} S {
#if A
var value: Int ${body}
#endif
}`);
    assert.equal(
      captures.findLast((c) => c.node.text === "value")?.name,
      "variable.member",
      kind,
    );
  }
});

test("Parameter modifiers distinguish isolated as a type name from isolated before inout", () => {
  const source =
    "func f(x: inout isolated, y: isolated inout A, z: nonisolated(nonsending) borrowing () async -> Void) {}";
  const captures = highlight(source);
  assert.deepEqual(
    captures
      .filter(({ name }) => name === "keyword.modifier")
      .map(({ node }) => node.text),
    ["inout", "isolated", "inout", "nonisolated", "nonsending", "borrowing"],
  );
  const start = source.indexOf("isolated");
  assert.equal(
    captures.findLast(({ node }) => node.startIndex === start)?.name,
    "type",
  );
});

test("Inheritance highlights isolated as a type name or a modifier", () => {
  const captures = finalCaptures(
    "struct S: isolated, isolated nonisolated P {}",
  );
  assert.deepEqual(
    captures.filter(([text]) =>
      ["isolated", "nonisolated", "P"].includes(text),
    ),
    [
      ["isolated", "type"],
      ["isolated", "keyword.modifier"],
      ["nonisolated", "keyword.modifier"],
      ["P", "type"],
    ],
  );
});

test("Sending distinguishes attribute names, type modifiers and argument values", () => {
  const captures = highlight(
    "@sending func plain() {}\n@A(source) func wrapped(_ x: sending T) {}",
  );
  assert.deepEqual(
    captures
      .filter(
        ({ node, name }) =>
          node.text === "sending" &&
          ["attribute", "keyword.modifier"].includes(name),
      )
      .map((c) => c.name),
    ["attribute", "keyword.modifier"],
  );
  assert.equal(captures.findLast((c) => c.node.text === "T")?.name, "type");
  assert.equal(
    captures.findLast((c) => c.node.text === "source")?.name,
    "variable",
  );
});

test("Type prefixes in attribute names are modifiers", () => {
  const captures = highlight("@each(T) @some P @any Q func f() {}");
  assert.deepEqual(
    captures
      .filter((c) => c.name === "keyword.modifier")
      .map((c) => c.node.text),
    ["each", "some", "any"],
  );
});

test("Keyword tuple labels preserve the leaves for nil, super and fallthrough outside the type", () => {
  const captures =
    highlight(`typealias Tuple = (nil: T, super: T, fallthrough: T)\nfunc f() {
    switch super.x { case 1: fallthrough; default: return nil }
  }`);
  assert.deepEqual(
    captures
      .filter(({ node }) => ["nil", "super", "fallthrough"].includes(node.text))
      .map(({ node, name }) => [node.type, name]),
    [
      ["identifier", "variable"],
      ["identifier", "variable"],
      ["identifier", "variable"],
      ["super_expression", "variable.builtin"],
      ["fallthrough_statement", "keyword"],
      ["nil_literal", "constant.builtin"],
    ],
  );
});

test("Unsafe distinguishes expression and loop modifiers from ordinary names", () => {
  const captures = highlight(`let unsafe = 1
unsafe(x)
if unsafe {}
unsafe get {}
for unsafe x in unsafe items {}
@unsafe func f() {}`);
  const roles = new Map();
  for (const { node, name } of captures) {
    if (node.text === "unsafe") roles.set(node.startIndex, name);
  }
  assert.deepEqual(
    [...roles.values()],
    [
      "variable",
      "function.call",
      "variable",
      "keyword.modifier",
      "keyword.modifier",
      "keyword.modifier",
      "attribute",
    ],
  );
});

test("Version guards keep directive captures and leave skipped text unclassified", () => {
  const source =
    "#if compiler(>=7)\nlet x = 1 // future\n#else\nlet y = 2\n#endif";
  const captures = finalCaptures(source);
  assert.deepEqual(
    captures.filter(
      ([text, name]) =>
        name === "keyword.directive" ||
        name === "number" ||
        ["x", "y"].includes(text) ||
        name === "comment",
    ),
    [
      ["#if", "keyword.directive"],
      ["7", "number"],
      ["#else", "keyword.directive"],
      ["y", "variable"],
      ["2", "number"],
      ["#endif", "keyword.directive"],
    ],
  );
});

test("Versions in compilation conditions and availability checks use the number capture", () => {
  assert.deepEqual(
    highlight(`#if swift(>=6.4.1) && canImport(A, _version: 1.2)
#endif
if #available(iOS 13.1, *) {}
@available(macOS 12.0.1, *) func f() {}`)
      .filter(
        ({ node, name }) =>
          node.parent?.type === "version" && name === "number",
      )
      .map(({ node }) => node.text),
    [
      "6",
      ".",
      "4",
      ".",
      "1",
      "1",
      ".",
      "2",
      "13",
      ".",
      "1",
      "12",
      ".",
      "0",
      ".",
      "1",
    ],
  );
});

test("Source locations have labels and availability conditions have a wildcard operator", () => {
  const captures = finalCaptures(`#sourceLocation(file: "x", line: 1)
if #available(iOS 13, *) {}
#sourceLocation()
let file = line`);
  assert.deepEqual(
    captures.filter(([text]) => ["file", "line", "*"].includes(text)),
    [
      ["file", "label"],
      ["line", "label"],
      ["*", "operator"],
      ["file", "variable"],
      ["line", "variable"],
    ],
  );
});

test("Placeholders and ignored regex spaces stay uncolored while digit separators are numeric", () => {
  const source = `func f(_ x: T) {}
let _: _ = 1_2
_ = f(_: 3)
let r = #/(?x) a/#`;
  assert.deepEqual(
    highlight(source)
      .filter(
        ({ node }) =>
          node.text === "_" || node.type === "regex_verbose_whitespace",
      )
      .map(({ node, name }) => [node.startIndex, name]),
    [[source.indexOf("1_2") + 1, "number"]],
  );
});

test("Number captures distinguish a fractional point from a member dot", () => {
  const roles = new Map();
  for (const { node, name } of highlight(
    "let a = [0xCA_FE, 0x1.fp+2, 1E-3, 1.foo]",
  )) {
    if (["number", "number.float"].includes(name) || node.text === ".") {
      roles.set(node.startIndex, [node.text, name]);
    }
  }
  assert.deepEqual(
    [...roles.values()],
    [
      ["0x", "number"],
      ["CA", "number"],
      ["_", "number"],
      ["FE", "number"],
      ["0x", "number.float"],
      ["1", "number.float"],
      [".", "number.float"],
      ["f", "number.float"],
      ["p", "number.float"],
      ["+", "number.float"],
      ["2", "number.float"],
      ["1", "number.float"],
      ["E", "number.float"],
      ["-", "number.float"],
      ["3", "number.float"],
      ["1", "number"],
      [".", "punctuation.delimiter"],
    ],
  );
});

test("_const has a modifier capture only on declarations and types", () => {
  const captures = finalCaptures(
    "_const let _const = 1\nfunc f(_const x: _const Int) {}\nf(_const: _const)",
  );
  assert.deepEqual(
    captures.filter(([text]) => text === "_const"),
    [
      ["_const", "keyword.modifier"],
      ["_const", "variable"],
      ["_const", "variable.parameter"],
      ["_const", "keyword.modifier"],
      ["_const", "label"],
      ["_const", "variable"],
    ],
  );
});

test("Modifiers of types, captures, packs and operator declarations use the modifier capture", () => {
  assert.deepEqual(
    finalCaptures(`infix operator +++
func f<each T>(a: inout A, b: borrowing B, c: consuming C) {}
let g = { [weak a, unowned(safe) b, unowned(unsafe) c] in a }`)
      .filter(([, name]) => name === "keyword.modifier")
      .map(([text]) => text),
    [
      "infix",
      "each",
      "inout",
      "borrowing",
      "consuming",
      "weak",
      "unowned",
      "safe",
      "unowned",
      "unsafe",
    ],
  );
});

test("Declared operators, the conditional operator and key path postfixes use the operator capture", () => {
  assert.deepEqual(
    finalCaptures(String.raw`postfix operator +++
let a = b ? c : d
let e = \.f?.g!`)
      .filter(([, name]) => name === "operator")
      .map(([text]) => text),
    ["+++", "=", "?", "=", "?", "!"],
  );
});

test("A key path distinguishes module names, members and tuple indices from captured self", () => {
  const captures = finalCaptures(
    "let f = { [weak self] in \\T.M::`prop`.0.self }",
  );
  assert.deepEqual(
    captures.filter(([text]) => ["M", "prop", "0", "self"].includes(text)),
    [
      ["self", "variable.builtin"],
      ["M", "module"],
      ["prop", "variable.member"],
      ["0", "number"],
      ["self", "variable.member"],
    ],
  );
});

test("Metatype suffixes differ from identically spelled member names", () => {
  const captures = finalCaptures(`typealias M = P.Protocol
typealias N = T.Type
let x = obj.Type
let y = obj.Protocol`);
  assert.deepEqual(
    captures.filter(([text]) => ["Type", "Protocol"].includes(text)),
    [
      ["Protocol", "type.builtin"],
      ["Type", "type.builtin"],
      ["Type", "variable.member"],
      ["Protocol", "variable.member"],
    ],
  );
});

test("Type constraints, integer arguments and optional markers use operator captures", () => {
  for (const { source, expected } of [
    { source: "typealias A = P & ~Q", expected: ["=", "&", "~"] },
    {
      source: "extension A where T == B<-1>, V == -2 {}",
      expected: ["==", "-", "==", "-"],
    },
    { source: "typealias X = [-4 of Int]", expected: ["=", "-"] },
    { source: "let z = [N of -1]", expected: ["=", "-"] },
    { source: "struct S { init?(_ x: T!) {} }", expected: ["?", "!"] },
    { source: "struct S { init!(_ x: T?) {} }", expected: ["!", "?"] },
    { source: "if case let v? = x {}", expected: ["?", "="] },
  ]) {
    assert.deepEqual(
      finalCaptures(source)
        .filter(([, name]) => name === "operator")
        .map(([text]) => text),
      expected,
      source,
    );
  }
});

test("Swift introducers, attribute tokens and variadic markers have special punctuation captures", () => {
  const captures = finalCaptures(String.raw`@A... func f(_ xs: Int...) {}
let k = \T.x
#run()
@attached(member, @ # \ (@ # \)) macro M()`);
  assert.deepEqual(
    captures
      .filter(([, name]) => name === "punctuation.special")
      .map(([text]) => text),
    ["@", "...", "...", "\\", "#", "@", "@", "#", "\\", "@", "#", "\\"],
  );
});

test("Precedence attributes and associativity values differ from ordinary identifiers", () => {
  const captures =
    finalCaptures(`precedencegroup P { assignment: true higherThan: A lowerThan: B associativity: left }
precedencegroup Q { associativity: right }
precedencegroup R { associativity: none }
let left = assignment`);
  assert.deepEqual(
    captures.filter(([text]) =>
      [
        "assignment",
        "higherThan",
        "lowerThan",
        "associativity",
        "left",
        "right",
        "none",
      ].includes(text),
    ),
    [
      ["assignment", "keyword"],
      ["higherThan", "keyword"],
      ["lowerThan", "keyword"],
      ["associativity", "keyword"],
      ["left", "constant.builtin"],
      ["associativity", "keyword"],
      ["right", "constant.builtin"],
      ["associativity", "keyword"],
      ["none", "constant.builtin"],
      ["left", "variable"],
      ["assignment", "variable"],
    ],
  );
});

test("Statement and pattern labels use the label capture at every reference", () => {
  assert.deepEqual(
    finalCaptures(`a: for b in c { if b { break a }; continue a }
if case .d(e: let f) = g {}
let (h: i, j) = k`)
      .filter(([, name]) => name === "label")
      .map(([text]) => text),
    ["a", "a", "a", "e", "h"],
  );
});

test("borrowing is a modifier in a binding and a variable as a name", () => {
  assert.deepEqual(
    finalCaptures("if let borrowing a = b, case borrowing = c {}").filter(
      ([text]) => ["let", "borrowing", "a"].includes(text),
    ),
    [
      ["let", "keyword"],
      ["borrowing", "keyword.modifier"],
      ["a", "variable"],
      ["borrowing", "variable"],
    ],
  );
});

test("Labels of built-in attribute arguments use the label capture", () => {
  assert.deepEqual(
    finalCaptures(`@available(iOS, deprecated: 1, message: "a") func b() {}
@backDeployed(before: iOS 1) func c() {}
@attached(member, names: named(d(e:))) macro f()`)
      .filter(([, name]) => name === "label")
      .map(([text]) => text),
    ["deprecated", "message", "before", "names", "e"],
  );
});

test("A primary associated type refers to a type instead of defining one", () => {
  assert.deepEqual(
    finalCaptures("protocol P<A>: B { associatedtype A }").filter(([text]) =>
      ["P", "<", "A", ">", "B"].includes(text),
    ),
    [
      ["P", "type.definition"],
      ["<", "punctuation.bracket"],
      ["A", "type"],
      [">", "punctuation.bracket"],
      ["B", "type"],
      ["A", "type.definition"],
    ],
  );
});

test("An import path names modules before the declaration of the given kind", () => {
  assert.deepEqual(
    finalCaptures(`import A.B
import struct C.D
import protocol E::F
import func G.h
import var I.j`).filter(([text]) => /^[A-Ihj]$/.test(text)),
    [
      ["A", "module"],
      ["B", "module"],
      ["C", "module"],
      ["D", "type"],
      ["E", "module"],
      ["F", "type"],
      ["G", "module"],
      ["h", "variable"],
      ["I", "module"],
      ["j", "variable"],
    ],
  );
});

test("Enum case names use the constant capture in declarations and patterns", () => {
  assert.deepEqual(
    finalCaptures(`enum E { case a, b(Int) }
switch c { case .a: .a; case E.b(let d)?: d; default: d }`).filter(([text]) =>
      ["a", "b"].includes(text),
    ),
    [
      ["a", "constant"],
      ["b", "constant"],
      ["a", "constant"],
      ["a", "variable.member"],
      ["b", "constant"],
    ],
  );
});

test("Argument names refer to a method unless the reference is called", () => {
  assert.deepEqual(
    finalCaptures(`a.b(c:)
.b(c:)
a.b(c:)(1)
d(c:)
d(c:)(1)`).filter(([text]) => ["b", "d"].includes(text)),
    [
      ["b", "function.method"],
      ["b", "function.method"],
      ["b", "function.method.call"],
      ["d", "variable"],
      ["d", "function.call"],
    ],
  );
});

test("Error handling has its own keyword capture and other introducers do not", () => {
  assert.deepEqual(
    finalCaptures(`do { try a } catch { throw b }
defer {}
prefix operator +
precedencegroup P {}`).filter(([, name]) =>
      ["keyword", "keyword.exception"].includes(name),
    ),
    [
      ["do", "keyword.exception"],
      ["try", "keyword.exception"],
      ["catch", "keyword.exception"],
      ["throw", "keyword.exception"],
      ["defer", "keyword"],
      ["operator", "keyword"],
      ["precedencegroup", "keyword"],
    ],
  );
});

test("Case patterns highlight bound self as a variable and references as builtins", () => {
  assert.deepEqual(
    finalCaptures(`if case let (self, a) = pair { use(self) }
for case var .some(self) in values {}
switch pair {
case (self?, let a): break
case let (self as T, a): break
case let (self.value, b): break
}`).filter(([text]) => text === "self"),
    [
      ["self", "variable"],
      ["self", "variable.builtin"],
      ["self", "variable"],
      ["self", "variable.builtin"],
      ["self", "variable"],
      ["self", "variable.builtin"],
    ],
  );
});

test("Case keywords distinguish branches and conditions from declarations and loops", () => {
  assert.deepEqual(
    finalCaptures(`enum A { case b }
for case let c? in d {}
if case .e = f {}
switch g { case h: i; @unknown default: j }`).filter(([text]) =>
      ["case", "unknown"].includes(text),
    ),
    [
      ["case", "keyword"],
      ["case", "keyword"],
      ["case", "keyword.conditional"],
      ["case", "keyword.conditional"],
      ["unknown", "attribute"],
    ],
  );
});

test("Captured self and accessor parameters differ from ordinary references", () => {
  assert.deepEqual(
    finalCaptures(`let a = { [weak self] in self }
var b: C { get { d } set(e) { e } }
struct F { var g: C { yielding h { i } } }`).filter(([text]) =>
      ["self", "e", "h"].includes(text),
    ),
    [
      ["self", "variable.builtin"],
      ["self", "variable.builtin"],
      ["e", "variable.parameter"],
      ["e", "variable"],
      ["h", "variable"],
    ],
  );
});

test("Default values of parameters are references rather than parameter names", () => {
  assert.deepEqual(
    finalCaptures(
      "func f(a b: C = d, `e`: F = `g`) {}\nenum H { case i(j: K = l) }",
    ).filter(([text]) => /^[a-gjl]$/.test(text)),
    [
      ["f", "function"],
      ["a", "variable.parameter"],
      ["b", "variable.parameter"],
      ["d", "variable"],
      ["e", "variable.parameter"],
      ["g", "variable"],
      ["j", "variable"],
      ["l", "variable"],
    ],
  );
});

test("Regex literals, operators, numeric escapes and property values have leaf captures", () => {
  const captures = finalCaptures(
    "#/.[^a-中\\b]-\\b\\x41\\u{42 43}\\p{^L}[:^^L:][:sc=Latin:]\\g<n>/#",
  );
  assert.deepEqual(captures.slice(1, -1), [
    [".", "character.special"],
    ["[", "punctuation.bracket"],
    ["^", "operator"],
    ["a", "string.regexp"],
    ["-", "operator"],
    ["中", "string.regexp"],
    ["\\b", "string.escape"],
    ["]", "punctuation.bracket"],
    ["-", "string.regexp"],
    ["\\b", "operator"],
    ["\\x", "string.escape"],
    ["41", "string.escape"],
    ["\\u", "string.escape"],
    ["{", "punctuation.bracket"],
    ["42", "string.escape"],
    ["43", "string.escape"],
    ["}", "punctuation.bracket"],
    ["\\p", "character.special"],
    ["{", "punctuation.bracket"],
    ["^L", "character.special"],
    ["}", "punctuation.bracket"],
    ["[", "punctuation.bracket"],
    [":", "punctuation.delimiter"],
    ["^", "operator"],
    ["^L", "character.special"],
    [":", "punctuation.delimiter"],
    ["]", "punctuation.bracket"],
    ["[", "punctuation.bracket"],
    [":", "punctuation.delimiter"],
    ["sc", "character.special"],
    ["=", "punctuation.delimiter"],
    ["Latin", "character.special"],
    [":", "punctuation.delimiter"],
    ["]", "punctuation.bracket"],
    ["\\g", "punctuation.special"],
    ["<", "punctuation.bracket"],
    ["n", "label"],
    [">", "punctuation.bracket"],
  ]);
});

test("A flag value, a callout tag and a subpattern number keep their own role", () => {
  const captures = finalCaptures("#/(?y{w})(*run[tag]{123})(?&n)(?+1)/#");
  assert.deepEqual(
    captures.filter(([text]) => /[a-z0-9&+]/.test(text)),
    [
      ["y", "keyword.modifier"],
      ["w", "keyword.modifier"],
      ["run", "label"],
      ["tag", "label"],
      ["123", "string"],
      ["&", "operator"],
      ["n", "label"],
      ["+", "operator"],
      ["1", "string.special.symbol"],
    ],
  );
});

test("Regex option assignments differ from comparisons in version conditions", () => {
  const captures = finalCaptures(
    "#/(*UTF)(*LIMIT_MATCH=42)(?(DEFINE)a)(?R)(?(VERSION=1.0)b)/#",
  );
  assert.deepEqual(
    captures.filter(
      ([text]) => !["#/", "/#", "(", ")", "?", "*", "a", "b"].includes(text),
    ),
    [
      ["UTF", "keyword.modifier"],
      ["LIMIT_MATCH", "keyword.modifier"],
      ["=", "punctuation.delimiter"],
      ["42", "number"],
      ["DEFINE", "keyword"],
      ["R", "keyword"],
      ["VERSION", "keyword"],
      ["=", "operator"],
      ["1", "number"],
      [".", "punctuation.delimiter"],
      ["0", "number"],
    ],
  );
});

test("Regex callout delimiters, text, arguments and direction have distinct roles", () => {
  for (const open of ["'", '"', "`", "^", "%", "#", "$", "{"]) {
    const close = open === "{" ? "}" : open;
    const captures = finalCaptures(`#/(?C${open}text${close})/#`);
    assert.deepEqual(
      captures.filter(([text]) => [open, "text", close].includes(text)),
      [
        [open, "punctuation.bracket"],
        ["text", "string"],
        [close, "punctuation.bracket"],
      ],
    );
  }
  assert.deepEqual(
    finalCaptures(
      "#/(?{one}<)(?{two}>)(?{three}X)(*run{123,arg})(*MARK:end)/#",
    ).filter(([, name]) => name === "operator" || name === "string"),
    [
      ["one", "string"],
      ["<", "operator"],
      ["two", "string"],
      [">", "operator"],
      ["three", "string"],
      ["X", "operator"],
      ["123", "string"],
      ["arg", "string"],
      ["end", "string"],
    ],
  );
});

test("Only a complete condition keyword is highlighted as a keyword", () => {
  assert.deepEqual(
    finalCaptures("#/(?<Ŕ>a)(?(R)b)(?(R\u0301)c)(?(R\u0e33)d)\\K/#").filter(
      ([text]) => text.startsWith("R") || text === "\\K",
    ),
    [
      ["R", "keyword"],
      ["R\u0301", "label"],
      ["R\u0e33", "string.regexp"],
      ["\\K", "operator"],
    ],
  );
});

test("A bare condition highlights a prior capture as a label and an unknown name as regex text", () => {
  assert.deepEqual(
    finalCaptures("#/(?<x>a)(?(x+1)b)(?(y)c)/#").filter(([text]) =>
      ["x", "y", "+", "1"].includes(text),
    ),
    [
      ["x", "label"],
      ["x", "label"],
      ["+", "operator"],
      ["1", "number"],
      ["y", "string.regexp"],
    ],
  );
});

test("Regex introducers, separators and condition operators have separate captures", () => {
  assert.deepEqual(
    finalCaptures(
      String.raw`#/(?(<a>)b)(?(R&a)b)(?(VERSION>=1.2)b)(?C1)(?{a})(*a)(*MARK:a)(?~a)(?~|a|b)(*pla:a)(?i:a)\N/#`,
    ).filter(([text]) => !/^[()ab]$|#/.test(text)),
    [
      ["?", "punctuation.special"],
      ["<", "punctuation.bracket"],
      [">", "punctuation.bracket"],
      ["?", "punctuation.special"],
      ["R", "keyword"],
      ["&", "operator"],
      ["?", "punctuation.special"],
      ["VERSION", "keyword"],
      [">=", "operator"],
      ["1", "number"],
      [".", "punctuation.delimiter"],
      ["2", "number"],
      ["?C", "punctuation.special"],
      ["1", "number"],
      ["?", "punctuation.special"],
      ["{", "punctuation.bracket"],
      ["}", "punctuation.bracket"],
      ["*", "punctuation.special"],
      ["*", "punctuation.special"],
      ["MARK", "keyword"],
      [":", "punctuation.delimiter"],
      ["?", "punctuation.special"],
      ["~", "punctuation.special"],
      ["?", "punctuation.special"],
      ["~", "punctuation.special"],
      ["|", "punctuation.special"],
      ["|", "punctuation.delimiter"],
      ["*", "punctuation.special"],
      ["pla", "keyword"],
      [":", "punctuation.delimiter"],
      ["?", "punctuation.special"],
      ["i", "keyword.modifier"],
      [":", "punctuation.delimiter"],
      ["\\N", "character.special"],
    ],
  );
});

test("quoted regex characters and comment text have independent delimiters", () => {
  assert.deepEqual(finalCaptures(String.raw`#/\Qab\E(?#abc)/#`), [
    ["#/", "punctuation.delimiter"],
    ["\\Q", "punctuation.special"],
    ["a", "string.regexp"],
    ["b", "string.regexp"],
    ["\\E", "punctuation.special"],
    ["(", "punctuation.bracket"],
    ["?", "punctuation.special"],
    ["#", "comment"],
    ["abc", "comment"],
    [")", "punctuation.bracket"],
    ["/#", "punctuation.delimiter"],
  ]);
});

test("nested comments and numeric separators have leaf captures", () => {
  const spans = highlight("/*a/*b*/c*/ let x = 1.2_3e4_5 // end")
    .filter(({ node, name }) => name === "comment" || node.text === "_")
    .map(({ node, name }) => [node.text, name]);
  assert.deepEqual(spans, [
    ["/*", "comment"],
    ["a", "comment"],
    ["/*", "comment"],
    ["b", "comment"],
    ["*/", "comment"],
    ["c", "comment"],
    ["*/", "comment"],
    ["_", "number.float"],
    ["_", "number.float"],
    ["//", "comment"],
    [" end", "comment"],
  ]);
});
