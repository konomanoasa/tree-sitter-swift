import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

function assertStatements(cases) {
  const parser = createParser();
  for (const [source, ...expected] of cases) {
    const root = parser.parse(source).rootNode;
    assert.deepEqual(
      root.hasError ? ["error"] : root.namedChildren.map((node) => node.type),
      expected,
      JSON.stringify(source),
    );
  }
}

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
    ["if case A::B.C::foo = x {}", "if_statement"],
    ["let v = #M::default()", "constant_declaration"],
    ["let v = x\n#if FLAG\n.M::run()\n#endif", "constant_declaration"],
    ["@M::available(x: N::f()) func f() {}", "function_declaration"],
    ["@A.M::B(x: N::v) struct S {}", "struct_declaration"],
  ]);
});

test("A binding pattern permits selected members and types but binds simple names", () => {
  assertStatements([
    ["switch x { case let .M::a(v as N::T): break }", "switch_expression"],
    ["if case let .M::a(y) = x { f(y) }", "if_statement"],
    [
      "var x: T { _read { switch v { case let .M::a(y): yield N::f(y) } } }",
      "variable_declaration",
    ],
    ["switch x { case let M::name: break }", "error"],
    ["switch x { case let .a(M::name): break }", "error"],
    ["switch x { case var (v, M::name): break }", "error"],
    ["switch x { case let (if a { M::b } else { c }): break }", "error"],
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
  const root = createParser().parse(String.raw`#/a +\{(?x: b  c)/#`).rootNode;
  assert.equal(root.hasError, false);
  const leaves = root.descendantsOfType([
    "regex_character",
    "regex_escape",
    "regex_whitespace",
  ]);
  assert.deepEqual(
    leaves.map((n) => [n.type, n.text, n.startIndex, n.endIndex]),
    [
      ["regex_character", "a", 2, 3],
      ["regex_character", " ", 3, 4],
      ["regex_escape", "\\{", 5, 7],
      ["regex_whitespace", " ", 11, 12],
      ["regex_character", "b", 12, 13],
      ["regex_whitespace", "  ", 13, 15],
      ["regex_character", "c", 15, 16],
    ],
  );
  assert.equal(
    root
      .descendantsOfType("regex_quantification")[0]
      .childForFieldName("operand")?.text,
    " ",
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
      root.descendantsOfType("regex_escape").map((node) => node.text),
      [`\\${end}`, `\\${end}`],
    );
  }
});

test("Regex group names and references use Swift's Unicode 17 letters, marks and numbers", () => {
  const parser = createParser();
  const name = "\u{16ea0}\u0301\u00b2";
  const source = `#/(?<${name}>a)\\k<${name}>/#`;
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root.descendantsOfType("regex_reference_name").map((n) => n.text),
    [name, name],
  );
  for (const invalid of ["\u0301", "\u00b2", "\u{34200}"]) {
    assert.equal(
      parser.parse(`#/(?<${invalid}>a)/#`).rootNode.hasError,
      true,
      invalid,
    );
  }
});

test("Regex counts, open bounds and modifiers retain their roles", () => {
  const root = createParser().parse("#/a{2}b{3,}c{,4}d{5,6}?e++/#").rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root.descendantsOfType("regex_quantifier").map((node) =>
      node.children.flatMap((child, i) => {
        const name = node.fieldNameForChild(i);
        return name && !["opening", "closing"].includes(name)
          ? [[name, child.text]]
          : [];
      }),
    ),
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
});

test("A detached attribute argument does not swallow the function declaration", () => {
  const root = createParser().parse("@A/*gap*/(x) func f() {}").rootNode;
  assert.equal(root.hasError, true);
  assert.equal(root.lastNamedChild?.type, "function_declaration");
  assert.equal(root.lastNamedChild?.text, "func f() {}");
  assert.equal(root.lastNamedChild?.hasError, false);
});

test("A lone CR skips content indentation but still starts a closing delimiter line", () => {
  assertStatements([
    ['"""\r\tx\r  """', "string_literal"],
    ['"""\n  a\\\r x\n  """', "string_literal"],
    ['"""\n  a\\\r  """', "error"],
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
});

test("Unclosed strings and conditional blocks leave the following statements intact", () => {
  const parser = createParser();
  for (const source of [
    'let a = "b\nlet c = d',
    'let a = "b\\\nlet c = d',
    'f("\\(b"\nlet c = d',
    'let a = """\n  b\n c\n  """\nlet c = d',
    'let a = """\n b"""\nlet c = d',
    "func f() {\n#if a\n  g()\n}\nlet c = d",
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, true, JSON.stringify(source));
    assert.equal(
      root.lastNamedChild?.text,
      "let c = d",
      JSON.stringify(source),
    );
    assert.equal(root.lastNamedChild?.hasError, false, JSON.stringify(source));
  }
});

test("Custom attribute names respect type prefixes and composition boundaries", () => {
  const parser = createParser();
  for (const [source, type, text] of [
    ["@each(T)(1) func f() {}", "pack_type", "each(T)"],
    ["@some P & Q(1) func f() {}", "opaque_type", "some P & Q"],
    ["@any [T](1) func f() {}", "existential_type", "any [T]"],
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
    "@sending T & any P func f() {}",
    "@sending any P & Q(1) func f() {}",
    "@sending(Int) func f() {}",
    "@sending /*type*/ Box<T> func f() {}",
  ]) {
    assert.equal(parser.parse(source).rootNode.hasError, true, source);
  }
});

test("Custom attributes take comma-separated expression arguments", () => {
  assertStatements([
    ["@A(b, label: f(c),) func f() {}", "function_declaration"],
    ["@A(b c) func f() {}", "error"],
    ["@M.A(b: f(x y)) func f() {}", "error"],
    ["@A<T>(,x) func f() {}", "error"],
    ["@M::A(x:) func f() {}", "error"],
    ["@A({ x y }) func f() {}", "error"],
    ["@noescape func f() {}", "error"],
    ["func f(_ fn: @`noescape` () -> Void) {}", "error"],
    ["@Module.noescape func f() {}", "function_declaration"],
  ]);
});

test("Built-in attributes constrain their argument names and values", () => {
  assertStatements([
    ["@inline(__always) func f() {}", "function_declaration"],
    ["@inline func f() {}", "error"],
    ["@inline(always,) func f() {}", "error"],
    ["@inline(bad) func f() {}", "error"],
    [
      'typealias T = @convention(c, cType: "void (*)(void)") () -> Void',
      "typealias_declaration",
    ],
    ["typealias T = @convention(c, bogus) () -> Void", "error"],
    ["@available(iOS 14, macOS 12.0.1, *) func f() {}", "function_declaration"],
    ["@available(swift 6) func f() {}", "function_declaration"],
    [
      '@available(*, deprecated, message: "old") func f() {}',
      "function_declaration",
    ],
    ["@available(iOS 14) func f() {}", "error"],
    ["@available(iOS 14, *,) func f() {}", "error"],
    ["@available(*, deprecated, junk) func f() {}", "error"],
    ["@available(*, unavailable, deprecated) func f() {}", "error"],
    ['@available(*, message: "\\(x)") func f() {}', "error"],
  ]);
});

test("Type attributes distinguish inheritance, parameter and result positions", () => {
  assertStatements([
    ["struct S: @unchecked Sendable {}", "struct_declaration"],
    ["struct S: @preconcurrency P {}", "struct_declaration"],
    ["@preconcurrency func f() {}", "function_declaration"],
    ["func f(_ x: @unchecked () -> Void) {}", "error"],
    ["func f(_ x: @preconcurrency () -> Void) {}", "error"],
    ["typealias T = @retroactive P", "error"],
    ["typealias T = @nonisolated P", "error"],
    ["func f(_ x: @Sendable @escaping () -> Void) {}", "function_declaration"],
    ["typealias F = (@escaping () -> Int) -> Void", "typealias_declaration"],
    ["typealias F = @escaping () -> Int", "error"],
    ["func f() -> @autoclosure () -> Int {}", "error"],
    ["enum E { case a(@autoclosure () -> Int) }", "enum_declaration"],
    ["enum E { case a(@escaping () -> Int) }", "error"],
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
  for (const source of ["a\v+b", "a\f+b", "a + b", "a + b"]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, JSON.stringify(source));
    assert.equal(root.firstNamedChild?.type, "infix_expression", source);
  }
  for (const source of ["a +\vb", "a +b", "let x =\f1"]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, true, JSON.stringify(source));
  }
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

test("Regex literals limit control characters to tabs in leading spaces or multiline bodies", () => {
  const parser = createParser();
  for (const [source, hasError] of [
    ["#/ \ta/#", false],
    ["#/\na\tb\n/#", false],
    ["#/a\tb/#", true],
    ["/a\tb/", true],
    ["/a\u0001b/", true],
    ["#/\\\u007f/#", true],
  ]) {
    assert.equal(
      parser.parse(`let r = ${source}`).rootNode.hasError,
      hasError,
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
    ["a<b>c", "infix_expression"],
    ["1<c>(d)", "infix_expression"],
    [".a<b>(c)", "infix_expression"],
    ["a.self<b>(c)", "infix_expression"],
  ]);
});

test("The first token of a line continues or ends the statement above it", () => {
  assertStatements([
    ["a\n(b)", "identifier", "parenthesized_expression"],
    ["a\n[b]", "identifier", "array_literal"],
    ["a\n{ b }", "trailing_closure_call"],
    ["a { b }\nc: { d }", "trailing_closure_call"],
    ["a\n./**/b", "member_expression"],
    ["a\n+ b", "infix_expression"],
    ["a\n+b", "identifier", "prefix_expression"],
    ["a\n? b : c", "conditional_expression"],
    ["a\nas B", "infix_expression"],
    ["a\nasB", "identifier", "identifier"],
    ["try\na", "try_expression"],
    ["consume\na", "identifier", "identifier"],
    ["if a { b }\n./**/c", "if_statement", "implicit_member_expression"],
    ["let a: B\n.C", "constant_declaration"],
    ["let a: some\nB", "constant_declaration"],
    ["let a: B\n?", "error"],
    ["func f() throws\n(E) {}", "function_declaration"],
    ["do throws(E) { a }", "error"],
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
    ["$a(b:)", "call_expression"],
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
      ...Array(5).fill("closure_signature"),
      "tuple_expression",
      "array_literal",
      "postfix_expression",
    ],
  );
});

test("Only the first component of a key path can omit its name", () => {
  assertStatements([
    ["\\A[b]", "key_path_expression"],
    ["\\A.?.b", "key_path_expression"],
    ["\\[A].[b]?.c", "key_path_expression"],
    ["\\A.b.c(d:)", "key_path_expression"],
    ["\\A.b.[c]", "error"],
    ["\\A", "error"],
  ]);
});

test("Version comparisons determine which clauses need valid syntax", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if false\nlet x =\n#endif", "error"],
    ["#if swift(>=6.4.4)\nlet x =\n#endif", "error"],
    ["#if swift(>=6.4.5)\nlet x =\n#endif", block],
    ["#if compiler(<6.4.4)\nlet x =\n#endif", block],
    ["#if compiler(<6.4.5)\nlet x =\n#endif", "error"],
    ["#if swift(>=6.4.4.1)\nlet x =\n#endif", block],
    ["#if !compiler(<7)\nlet x =\n#endif", block],
    ["#if swift(>=7)\n#else\nlet x =\n#endif", "error"],
    ["#if true\n#elseif swift(>=7)\nlet x =\n#endif", "error"],
    ["#if false\n#elseif swift(>=7)\nlet x =\n#endif", block],
    ["#if swift(>=6)\n#elseif true\nlet x =\n#else\n}\n#endif", block],
    ["#if swift(>=7)\n#elseif false\nlet x =\n#endif", "error"],
    ["#if swift(>=6)\n#elseif swift(7)\n#endif", "error"],
    ["#if false\n#if compiler(>=6)\nlet x =\n#endif\n#endif", block],
    ["#if swift(>=7)\n#if X\n#endif", "error"],
    ["#if swift(>=7)\nlet x =\n#endif\nlet y =", "error"],
  ]);
});

test("Version guards account for conjunctions, disjunctions and unknown platform queries", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if DEBUG && swift(>=6)\nlet x =\n#endif", block],
    ["#if DEBUG || swift(>=7)\nlet x =\n#endif", "error"],
    ["#if swift(>=6) || DEBUG\n#else\nlet x =\n#endif", block],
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
    [
      "#if swift(>=7)\n@A\n#else\nfunc g() {}\n#endif\nfunc f() {}",
      "conditional_compilation_block",
      func,
    ],
    ["@A\n#if swift(>=7)\nlet x =\n#endif\nfunc f() {}", func],
    [
      "struct S {\n@A\n#if swift(>=7)\nlet x =\n#endif\nfunc f() {}\n}",
      "error",
    ],
  ]);
});

test("The lexer checks the first literal and finds the next clause past skipped tokens", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ['#if swift(>=7)\n"unterminated\n#endif', "error"],
    ['#if swift(>=7)\nlet x = "unterminated\n#endif', block],
    ['#if swift(>=7)\n"\\q"\n#endif', "error"],
    ["#if swift(>=7)\nlet x = #/\n#endif", block],
  ]);
});

test("Skipped source does not change line control or create empty leaves", () => {
  const block = "conditional_compilation_block";
  const location = "source_location_directive";
  assertStatements([
    [
      '#if swift(>=7)\n#sourceLocation(file: "x", line: 1)\n#endif\n#sourceLocation()\n',
      "error",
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
    ["#if swift(>=5.9.1.2) // a\n#endif", block],
    ["#if canImport(A.B, _version: 1.2.3.4)\n#endif", block],
    ["#if A /*\n*/ a\n#endif", block],
    ["#if/**/A\na #endif", block],
    ["#if A &&\nB\n#endif", "error"],
    ["#if A + B\n#endif", "error"],
    ["#if !/**/A\n#endif", "error"],
    ["#if A a\n#endif", "error"],
    ["#if A\n#endif a", "error"],
    ["#if A\n#endif /* b */ a", "error"],
    ["#if A\n#endif /* b */\na", block, "identifier"],
    ["#ifA\n#endif", "error"],
  ]);
});

test("Compilation predicates each have a fixed argument shape", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if os(macOS,) && arch(arm64)\n#endif", block],
    ["#if hasFeature(A) || hasAttribute(main)\n#endif", block],
    ["#if canImport(A.B, _underlyingVersion: 2)\n#endif", block],
    ["#if X(Y)\n#endif", "error"],
    ["#if os(iOS, macOS)\n#endif", "error"],
    ['#if os("macOS")\n#endif', "error"],
    ["#if arch(a.b)\n#endif", "error"],
    ["#if canImport(A, wrong: 1.0)\n#endif", "error"],
    ["#if canImport(A, `_version`: 1.2)\n#endif", "error"],
    ["#if `canImport`(A, `_underlyingVersion`: 2)\n#endif", "error"],
    ["#if swift(6.0)\n#endif", "error"],
    ["#if compiler(abc)\n#endif", "error"],
  ]);
});

test("Source locations take a static file, a positive line number and a single reset", () => {
  const location = "source_location_directive";
  const set = '#sourceLocation(file: "x", line: 1)\n';
  const reset = "#sourceLocation()";
  assertStatements([
    [set, location],
    [set + reset, location, location],
    [reset, "error"],
    [`${set}${set}${reset}\n${reset}`, "error"],
    [set.trimEnd(), "error"],
    [`${set.trimEnd()} // comment\n`, "error"],
    ['#sourceLocation(file: "\\(name)", line: 1)\n', "error"],
    ['#sourceLocation(file: #"x"#, line: 1)\n', "error"],
    ['#sourceLocation(file: "x", line: 0)\n', "error"],
    ['#sourceLocation(file: "x", line: 0b0_0)\n', "error"],
    ['#sourceLocation(file: "x", line: 0xffff_ffff)\n', location],
    ['#sourceLocation(file: "x", line: 4294967296)\n', "error"],
  ]);
});

test("Availability lists differ in their trailing comma", () => {
  assertStatements([
    ["if #available(iOS 13.1.2, *) {}", "if_statement"],
    ["if #available(iOS 13.1.2.3, *) {}", "error"],
    ["if #available(iOS 13, *,) {}", "error"],
    ["if #unavailable(iOS 13,) {}", "if_statement"],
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
    ["import A\n.b", "import_declaration", "implicit_member_expression"],
    ["import class A.B", "import_declaration"],
    ["import A .B", "error"],
    ["import A. B", "error"],
    ["import class A", "error"],
    ["import actor A.B", "error"],
  ]);
});

test("Operators and precedence groups are declared at file scope", () => {
  assertStatements([
    ["prefix\noperator +++", "operator_declaration"],
    ["#if A\ninfix operator +++: A\n#endif", "conditional_compilation_block"],
    [
      "precedencegroup A { higherThan: B associativity: left }",
      "precedencegroup_declaration",
    ],
    ["precedencegroup A { higherThan: B; }", "error"],
    ["postfix operator +++: A", "error"],
    ["infix operator +++: A, B", "error"],
    ["struct S { infix operator +++ }", "error"],
    ["func f() { precedencegroup A {} }", "error"],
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
    ["a\n#if A\n.b\n(c)\n#endif", "error"],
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

test("A directive can follow a switch case without statements", () => {
  const cases = (body) => `switch a {\n${body}\n}`;
  assertStatements([
    [cases("#if A\ncase .a:\n#else\ndefault:\n#endif"), "switch_expression"],
    [cases("case .a:\n#if A\ncase .b: c\n#endif"), "switch_expression"],
    [cases('#if A\n#error("b")\n#endif\ncase .a: b'), "switch_expression"],
    [cases("#if A\ncase .a:\ncase .b: c\n#endif"), "error"],
    [cases("case .a:"), "error"],
    [cases("case .a: break\ndefault: break"), "switch_expression"],
    [cases("default: break\ncase .a: break"), "error"],
    [cases("default: break\ndefault: break"), "error"],
    [
      cases("#if A\ndefault: break\n#else\ncase .a: break\n#endif"),
      "switch_expression",
    ],
    [cases('#line("b")\ncase .a: b'), "error"],
  ]);
});

test("Enum payloads take defaults while raw values stay literal", () => {
  assertStatements([
    ["enum E { case a(_ x: Int = 1) }", "enum_declaration"],
    ["enum E { case a(Int...) }", "error"],
    ["enum E { case a(nonisolated(nonsending) Int) }", "error"],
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
    ["class C { class #m }", "error"],
    ["struct S { private(set) prefix postfix #m }", "struct_declaration"],
    ["isolated nonisolated infix #m", "macro_expansion"],
    ["func f() { static async #m }", "function_declaration"],
    ["func f() { private #m }", "error"],
    ["struct S { async async #m }", "error"],
    ["macro m() = #n where A: B", "macro_declaration"],
    ["macro m() where A: B = #n", "error"],
  ]);
});

test("Protocols restrict their inheritance clause and requirements", () => {
  assertStatements([
    ["protocol P<A, B,>: class, C {}", "protocol_declaration"],
    ["protocol P<A: B> {}", "error"],
    ["protocol P: A, class {}", "error"],
    ["class C: class {}", "error"],
    ["struct S: @A nonisolated B & C {}", "struct_declaration"],
    ["struct S: nonisolated @A B {}", "error"],
    ["protocol P { func f(a: A) }", "protocol_declaration"],
    ["protocol P { func f() {} }", "error"],
    ["protocol P { init(a: A = b) }", "error"],
    ["protocol P { subscript(a: A = b) -> A { get } }", "error"],
    ["protocol P { var a: A }", "error"],
  ]);
});

test("Type specifiers and integer requirements have fixed positions", () => {
  assertStatements([
    ["func f(a: inout @A B) {}", "function_declaration"],
    ["func f(a: @A inout B) {}", "error"],
    ["func f(a: repeat @A B) {}", "function_declaration"],
    ["func f<Self>() {}", "function_declaration"],
    ["func f<each>() {}", "error"],
    ["@rethrows protocol P {}", "protocol_declaration"],
    ["func f(a: @A repeat B) {}", "error"],
    ["func f() where 3 == A, B == -1 {}", "function_declaration"],
    ["func f() where A: 3 {}", "error"],
  ]);
});

test("A conditional block before a declaration needs an attribute in some branch", () => {
  const block = "conditional_compilation_block";
  assertStatements([
    ["#if A\n@B\n#endif\nvar a: A", "variable_declaration"],
    ["#if A\n#else\n@B\n#endif\n@C func f() {}", "function_declaration"],
    ["func f(\n#if A\n@B\n#endif\na: A) {}", "function_declaration"],
    ["#if A\n#endif\nvar a: A", block, "variable_declaration"],
    ["#if A\n@B var a: A\n#endif", block],
  ]);
});

test("The first word in a brace after an initial value selects its role", () => {
  const members = (source) => [`struct S { ${source} }`, "struct_declaration"];
  assertStatements([
    members("var a: A = 1 { didSet {} }"),
    members("var a: A = 1\n{ willSet(b) {} }"),
    members("var a: A = 1\n{ @B init(c) {} get { d } }"),
    members("var a: A = b\n{ c }"),
    ["struct S { var a: A = b as C { d } }", "error"],
    ["struct S { var x: Int = 1 { get { 0 } } }", "error"],
    ["struct S { var a: A = b as C\n{ d } }", "error"],
    ["struct S { var a: A = 1\n{ b } }", "error"],
    ["struct S { var a: A { get { b } init {} } = 1 }", "error"],
  ]);
});

test("Reserved punctuation cannot name an operator", () => {
  assertStatements([
    ["func ??(a: A) {}", "function_declaration"],
    ["func ?(a: A) {}", "error"],
    ["func =(a: A) {}", "error"],
    ["infix operator ?=", "operator_declaration"],
    ["infix operator ?", "error"],
    ["prefix operator =", "error"],
    ["prefix operator &", "error"],
    ["prefix operator <", "error"],
    ["prefix operator <<", "operator_declaration"],
    ["postfix operator >", "error"],
    ["postfix operator !+", "error"],
    ["postfix operator ??", "error"],
    ["postfix operator >>", "operator_declaration"],
    ["infix operator ??", "operator_declaration"],
    [
      "precedencegroup P { assignment: true higherThan: A, B associativity: left lowerThan: C }",
      "precedencegroup_declaration",
    ],
    [
      "precedencegroup P { higherThan: A assignment: true higherThan: B }",
      "error",
    ],
    ["precedencegroup P { assignment: false assignment: true }", "error"],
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
    ["return\v-1", "error"],
    ["throw!x", "error"],
    ["if!x {}", "error"],
    ["for x in-1 {}", "error"],
    ["switch x { case-1: break }", "error"],
    ["let n = try?-1", "error"],
    ["let n = try!f()", "constant_declaration"],
    ["let n = await-1", "error"],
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
    ["return\na: for b in c {}", "return_statement", "labeled_statement"],
    ["return\nrepeat {} while a", "return_statement", "repeat_while_statement"],
    ["break\na", "break_statement", "identifier"],
    ["throw\na", "throw_statement"],
  ]);
});

test("Modifier words are names unless a declaration follows them", () => {
  assertStatements([
    ["weak\nactor", "identifier", "identifier"],
    ["weak\nactor = a", "identifier", "infix_expression"],
    ["weak\nactor\nself.a()", "identifier", "identifier", "call_expression"],
    ["weak\nactor\nA {}", "actor_declaration"],
    [
      "weak\nmacro\nlet a = b",
      "identifier",
      "identifier",
      "constant_declaration",
    ],
    ["weak\nmacro\na()", "macro_declaration"],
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
  ]);
});

test("Declaration modifiers constrain access to self and the setter", () => {
  assertStatements([
    ["struct S { mutating nonmutating func f() {} }", "error"],
    ["struct S { consuming borrowing func f() {} }", "error"],
    ["struct S { isolated nonisolated func f() {} }", "error"],
    ["struct S { public private(set) func f() {} }", "error"],
    ["struct S { public private(set) var x: Int }", "struct_declaration"],
    ["struct S { prefix postfix var x: Int }", "error"],
    ["class S { async var x: Int }", "error"],
  ]);
});

test("_const requires initialized names or a static property requirement", () => {
  assertStatements([
    ["public _const\nlet x: Int = 1, y = 2", "constant_declaration"],
    ["func f() { _const let x = compute() }", "function_declaration"],
    ["struct S { static _const let (_, x) = (1, 2) }", "struct_declaration"],
    ["protocol P { _const static var x: Int { get } }", "protocol_declaration"],
    ["_const let _: Int", "constant_declaration"],
    ["_const var (_, _) = (1, 2)", "variable_declaration"],
    ["_const #members()", "macro_expansion"],
    ["_const let x = 1, y: Int", "error"],
    ["_const var (_, x) = (1, 2)", "error"],
    ["_const var x = 1", "error"],
    ["_const func f() {}", "error"],
    ["_const\n_const let x = 1", "error"],
    ["@_const let x = 1", "error"],
    ["struct S { _const let x = 1 }", "error"],
    ["struct S { static _const let _ = 1 }", "error"],
    ["struct S { static _const var x: Int { 1 } }", "error"],
    ["protocol P { _const var x: Int { get } }", "error"],
  ]);
});

test("_const precedes a type without taking the place of an argument name", () => {
  assertStatements([
    ["let x: _const Int = 0", "constant_declaration"],
    ["typealias T = [_const Int]", "typealias_declaration"],
    ["typealias F = (_ x: _const Int) -> Void", "typealias_declaration"],
    ["typealias F = (_const [Int]) -> Void", "typealias_declaration"],
    ["typealias F = (_const Int) -> Void", "error"],
    ["enum E { case a(x: _const Int) }", "enum_declaration"],
    ["enum E { case a(_const Int) }", "error"],
    ["func f(_const _ x: Int) {}", "error"],
    ["func f(_ x: _const @escaping () -> Void) {}", "function_declaration"],
    ["func f(_ x: @escaping _const () -> Void) {}", "error"],
    [
      "func f(_ x: _const borrowing Int!) -> _const sending Int { 0 }",
      "function_declaration",
    ],
    [
      "func f(x: _const inout Int = 1, y: inout _const Int = 2) {}",
      "function_declaration",
    ],
    ["func f(x: _const inout Int...) {}", "error"],
    ["typealias T = _const inout Int", "error"],
    [
      "typealias T = _const\nfunc f() {}",
      "typealias_declaration",
      "function_declaration",
    ],
    ["f<(_ x: _const Int) -> Void>()", "call_expression"],
    ["f<_const Int>()", "error"],
    ["[(_const Int) -> Int]()", "error"],
    ["[() -> [_const Int]]()", "error"],
    ["[(inout _const Int) -> Int]()", "call_expression"],
    ["[@Sendable (_: _const Int) -> _const Int]()", "call_expression"],
  ]);
});

test("Only inferred contexts admit type placeholders inside a modified type", () => {
  assertStatements([
    ["func f(x: _const _) {}", "error"],
    ["func f(x: [_]) {}", "error"],
    ["func f() -> _const Array<_> { [1] }", "error"],
    ["func f(x: _const some Equatable) {}", "function_declaration"],
    ["let x: _const _ = 1", "constant_declaration"],
    ["let f = { (x: _const [_]) in x + [1] }", "constant_declaration"],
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
    ["struct S { var x: Int { didSet {} } }", "struct_declaration"],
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
    ["if a { b }\n{ c }", "if_statement"],
    ["if a { b }\n, c { d }", "if_statement"],
    ["for a in b { c }\nwhere d { e }", "for_statement"],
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
    ["let x = [(Int) -> (Int) -> Int]()", "constant_declaration"],
    ["let x = [(@escaping () -> Int) -> Void]()", "constant_declaration"],
    [
      "let x = [(_: @Sendable @autoclosure () -> Int) -> A]()",
      "constant_declaration",
    ],
    ["let x = [@escaping () -> Int]()", "error"],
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
    ["f(a + repeat b)", "error"],
    ["f(-repeat b)", "error"],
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

test("Type aliases and enum payloads exclude opaque types at any depth", () => {
  assertStatements([
    ["typealias T = some P", "error"],
    ["typealias T = (Int) -> [some P]", "error"],
    ["typealias T = Result<some P, Error>", "error"],
    ["enum E { case x(some P) }", "error"],
    ["typealias T = some", "error"],
    ["typealias T = any some", "typealias_declaration"],
    ["typealias T = M.some", "typealias_declaration"],
    ["typealias T = [any P]", "typealias_declaration"],
    ["func f(_ x: some P) -> [some P] { [x] }", "function_declaration"],
  ]);
});

test("A composition allows some and any only before its first type", () => {
  assertStatements([
    ["typealias T = A & any", "error"],
    ["typealias T = A & /*gap*/ some", "error"],
    ["typealias T = any A & B", "typealias_declaration"],
    ["typealias T = A & `any`", "typealias_declaration"],
    ["typealias T = A & M.some", "typealias_declaration"],
    ["let x = a & any", "constant_declaration"],
  ]);
});

test("Only a bound name can omit its value in a condition", () => {
  assertStatements([
    ["if let a: A, var b {}", "if_statement"],
    ["if let self {}", "if_statement"],
    ["if let (self, a) = b {}", "if_statement"],
    ["if let (a) {}", "error"],
    ["if let _ {}", "error"],
    ["if case let a: A {}", "if_statement"],
    ["if case let a? {}", "error"],
    ["if case let a as A {}", "error"],
    ["if case .a {}", "error"],
    ["let (self, a) = b", "error"],
    ["switch a { case .b(let self), let self?: c }", "switch_expression"],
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
    ["a? { b }", "trailing_closure_call"],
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
  for (const invalid of [
    "is A as B",
    "let let a",
    "let is A as B",
    "let a as Int as Any",
    "let .some(a) as Int? as Int?",
    "let .some(a as? Int)",
    "var (a as! Int, _)",
    "let a as Int + 1",
    "let (a as Int).hashValue",
  ])
    assert.equal(
      parser.parse(`switch x { case ${invalid}: y }`).rootNode.hasError,
      true,
      invalid,
    );
});

test("A name in a binding can be a postfix base but cannot stand for an expression operand", () => {
  assertStatements([
    ["if case let self(1) = value {}", "if_statement"],
    ["if case let self(x) = value {}", "error"],
    ["if case let self[0] = value {}", "if_statement"],
    ["if case let self[x] = value {}", "error"],
    ["if case let f(x.hashValue) = value {}", "if_statement"],
    ["if case let f(x as Int) = value {}", "error"],
    ["if case let (a, x as Int + 1) = value {}", "error"],
  ]);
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

test("Value branches require a single expression or throw, and if needs else", () => {
  assertStatements([
    ["if ok { a(); b() }", "if_statement"],
    ["let x = unsafe if true { 1 }", "error"],
    ["let x = if true { 1 } else { 2 }", "constant_declaration"],
    ["let x = (if true { 1 } else { 2 })", "error"],
    ["let x = if true { print(1); 2 } else { 0 }", "error"],
    ["let x = if ok { a } else { throw b }", "constant_declaration"],
    ["let x = if ok { a } else { b } as T", "constant_declaration"],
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
      "func f() -> T { return switch x { case 1: a; default: b } }",
      "function_declaration",
    ],
    ["switch x { default: a(); b() }", "switch_expression"],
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
    ["var v: T { _read { let n = if ok { yield(a) } else { b } } }", "error"],
    [
      "struct S { var v = 0; var x: Int { borrow { return v } consuming mutate { return &v } } }",
      "error",
    ],
    [
      "struct S { var v = 0; var x: Int { borrow { return v } mutate { return &v } } }",
      "struct_declaration",
    ],
  ]);
});

test("A variadic parameter limits its modifiers, default and successor", () => {
  assertStatements([
    ["let x: A...", "error"],
    ["let x: (Int...)", "error"],
    ["typealias T = (Int, Int...)", "error"],
    ["typealias T = (Int, Int...) -> Int", "typealias_declaration"],
    ["typealias T = (Int..., Int...) -> Int", "error"],
    ["typealias T = (inout Int...) -> Int", "error"],
    ["typealias T = (Int..., Int) -> Int", "typealias_declaration"],
    ["func f(_ x: inout Int...) {}", "error"],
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
    ["let f = { (a: Int..., b: Int) in b }", "error"],
  ]);
});

test("A trailing comma or an underscore label does not create a single-element tuple", () => {
  assertStatements([
    ["(_: 1)", "parenthesized_expression"],
    ["(1,)", "parenthesized_expression"],
    ["(_: +,)", "parenthesized_expression"],
    ["(label: 1)", "error"],
    ["(label: 1,)", "error"],
    ["()", "tuple_expression"],
    ["(_: 1, label: 2,)", "tuple_expression"],
  ]);
});

test("Single-element types omit labels and only declared types may unwrap implicitly", () => {
  assertStatements([
    ["typealias T = (label: Int)", "error"],
    ["typealias T = (_: Int)", "typealias_declaration"],
    ["let x: [Int!]", "error"],
    ["let x: (Int, Int!)", "error"],
    ["typealias T = Int!", "error"],
    ["let x: Int!", "constant_declaration"],
    ["let x: (Int, Int)!", "constant_declaration"],
    ["func f(_ x: Int!) -> Int! { x }", "function_declaration"],
  ]);
});

test("Inout belongs on a parameter and an address needs a matching syntactic context", () => {
  assertStatements([
    ["let x: inout Int", "error"],
    ["func f() -> inout Int { 1 }", "error"],
    ["func f(_ x: inout Int = 1) {}", "error"],
    ["struct S { subscript(i: inout Int) -> Int { i } }", "error"],
    ["func f(_ x: inout @Sendable () -> Void) {}", "function_declaration"],
    ["func f(_ y: inout Int) { inout x = &y }", "error"],
    ["func f(_ y: inout Int) { let x = &y }", "error"],
    ["func f(_ y: inout Int) { return &y }", "error"],
    [
      "struct S { var x: Int { borrow { return a } mutate { if flag { return &a } else { return &b } } } }",
      "struct_declaration",
    ],
    [
      "struct S { var x: Int { borrow { return a } mutate { let f = { return &a }; return &b } } }",
      "error",
    ],
    [
      "func f(_ x: inout Int) { x += 1 }; func g(_ x: inout Int) { f(&x) }",
      "function_declaration",
      "function_declaration",
    ],
    ["f(x: &y)", "call_expression"],
    ["let x = a & b", "constant_declaration"],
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
