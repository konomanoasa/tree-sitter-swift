import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

function snapshot(node) {
  return [
    node.type,
    node.isNamed,
    node.isMissing,
    node.startIndex,
    node.endIndex,
    node.startPosition,
    node.endPosition,
    node.children.map((child, index) => [
      node.fieldNameForChild(index),
      snapshot(child),
    ]),
  ];
}

function point(source, index) {
  const lines = source.slice(0, index).split("\n");
  return { row: lines.length - 1, column: lines.at(-1).length };
}

function checkHistory(initial, edits) {
  const parser = createParser();
  let source = initial;
  let tree = parser.parse(source);
  assert.equal(tree.rootNode.hasError, false, source);
  for (const { startIndex, deleteCount, insert, hasError } of edits) {
    const next =
      source.slice(0, startIndex) +
      insert +
      source.slice(startIndex + deleteCount);
    tree.edit({
      startIndex,
      oldEndIndex: startIndex + deleteCount,
      newEndIndex: startIndex + insert.length,
      startPosition: point(source, startIndex),
      oldEndPosition: point(source, startIndex + deleteCount),
      newEndPosition: point(next, startIndex + insert.length),
    });
    tree = parser.parse(next, tree);
    const fresh = parser.parse(next);
    assert.equal(tree.rootNode.hasError, hasError, next);
    assert.equal(fresh.rootNode.hasError, hasError, next);
    const comparison = hasError ? parser.parse(next) : tree;
    assert.deepEqual(snapshot(comparison.rootNode), snapshot(fresh.rootNode));
    source = next;
  }
  return tree.rootNode;
}

test("A second colon changes an argument label into a module selector", () => {
  const root = checkHistory("f(M:x)", [
    { startIndex: 4, deleteCount: 0, insert: ":", hasError: false },
    { startIndex: 5, deleteCount: 0, insert: "\n", hasError: true },
    { startIndex: 5, deleteCount: 1, insert: "", hasError: false },
    { startIndex: 4, deleteCount: 1, insert: "", hasError: false },
    { startIndex: 4, deleteCount: 0, insert: ":", hasError: false },
  ]);
  const [name] = root.descendantsOfType("module_qualified_name");
  const selector = name.firstNamedChild;
  assert.equal(selector?.type, "module_selector");
  assert.equal(selector?.childForFieldName("name")?.text, "M");
  assert.equal(selector?.lastChild?.type, "::");
  assert.equal(name.childForFieldName("name")?.text, "x");
});

test("Changing both hash counts restores the extended regex and its byte range", () => {
  const source = "let r = #/a/b/#";
  const root = checkHistory(source, [
    { startIndex: 8, deleteCount: 0, insert: "#", hasError: true },
    {
      startIndex: source.length + 1,
      deleteCount: 0,
      insert: "#",
      hasError: false,
    },
  ]);
  assert.equal(root.descendantsOfType("regex_close")[0].text, "/##");
});

test("Changing a lone CR to CRLF or LF checks indentation and restoring CR preserves the text", () => {
  const source = 'let text = """\n  abc\r xyz\n  """';
  const startIndex = source.indexOf("\r");
  const root = checkHistory(source, [
    {
      startIndex: startIndex + 1,
      deleteCount: 0,
      insert: "\n",
      hasError: true,
    },
    { startIndex, deleteCount: 1, insert: "", hasError: true },
    { startIndex, deleteCount: 1, insert: "\r", hasError: false },
  ]);
  assert.equal(
    root.descendantsOfType("string_content")[0].text,
    "\n  abc\r xyz\n  ",
  );
});

test("Editing indentation across an interpolation revalidates the closing quotes", () => {
  const source = 'let text = """\n  start \\(n)\n  end\n  """';
  const startIndex = source.indexOf("  end");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 1, insert: "\t", hasError: true },
    { startIndex, deleteCount: 1, insert: " ", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("string_interpolation")[0].text, "\\(n)");
});

for (const [name, source, delimiter, leaf] of [
  ["regex group", "let r = #/(?x:a|b)/#\nlet z = 1", ")", "regex_group"],
  [
    "string interpolation",
    'let s = #"a \\#(n)"#\nlet z = 1',
    ")",
    "string_interpolation",
  ],
  ["nested comment", "/* α /* β */ γ */\nlet z = 1", "*/", "block_comment"],
]) {
  test(`Removing and restoring a closing delimiter restores the ${name}`, () => {
    const startIndex = source.indexOf(delimiter);
    const root = checkHistory(source, [
      { startIndex, deleteCount: delimiter.length, insert: "", hasError: true },
      { startIndex, deleteCount: 0, insert: delimiter, hasError: false },
    ]);
    assert.equal(root.descendantsOfType(leaf).length, 1);
  });
}

test("Editing a type argument into an expression changes both angle brackets to comparisons", () => {
  const source = "let v = a < b > (c)";
  const root = checkHistory(source, [
    {
      startIndex: source.indexOf("b") + 1,
      deleteCount: 0,
      insert: " + 1",
      hasError: false,
    },
  ]);
  assert.deepEqual(
    root.descendantsOfType("infix_operator").map((n) => n.text),
    ["<", "+", ">"],
  );
  assert.equal(root.descendantsOfType("specialized_expression").length, 0);
});

test("Deleting and restoring a regex delimiter reclassifies a slash-prefixed operator", () => {
  const source = "let r = /-x/";
  const root = checkHistory(source, [
    {
      startIndex: source.length - 1,
      deleteCount: 1,
      insert: "",
      hasError: false,
    },
    {
      startIndex: source.length - 1,
      deleteCount: 0,
      insert: "/",
      hasError: false,
    },
  ]);
  assert.equal(root.descendantsOfType("regex_literal")[0].text, "/-x/");
});

test("Text beyond an operator moves its end before a regex or a generic clause", () => {
  const regex = checkHistory("let r = +/a", [
    { startIndex: 11, deleteCount: 0, insert: "/", hasError: false },
    { startIndex: 11, deleteCount: 1, insert: "", hasError: false },
    { startIndex: 11, deleteCount: 0, insert: " b/", hasError: false },
  ]);
  assert.equal(regex.descendantsOfType("prefix_operator")[0].text, "+");
  assert.equal(regex.descendantsOfType("regex_literal")[0].text, "/a b/");

  const name = checkHistory("func +< (a: T) {}", [
    { startIndex: 8, deleteCount: 0, insert: "T>", hasError: false },
    { startIndex: 8, deleteCount: 2, insert: "", hasError: false },
  ]);
  assert.equal(name.descendantsOfType("operator_name")[0].text, "+<");
});

test("A CRLF inside a block comment controls separation of Unicode bindings", () => {
  const source = "let π = 1 /*a\r\nb*/let β = 2";
  const startIndex = source.indexOf("\r");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 2, insert: "", hasError: true },
    { startIndex, deleteCount: 0, insert: "\r\n", hasError: false },
  ]);
  assert.deepEqual(
    root.namedChildren.map((n) => n.text),
    ["let π = 1", "/*a\r\nb*/", "let β = 2"],
  );
});

test("Inserting extended mode changes the quantifier operand from space to a", () => {
  const root = checkHistory("#/a +/#", [
    { startIndex: 2, deleteCount: 0, insert: "(?x)", hasError: false },
  ]);
  const quantification = root.descendantsOfType("regex_quantification")[0];
  assert.equal(quantification.childForFieldName("operand")?.text, "a");
  assert.equal(
    quantification.descendantsOfType("regex_whitespace")[0].text,
    " ",
  );
});

test("An edit can complete a reserved regex spelling after several literal angles", () => {
  const source = "#/(<{a)<{tail/#";
  const startIndex = source.indexOf("/#");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "}>", hasError: true },
    { startIndex, deleteCount: 2, insert: "", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("regex_group").length, 1);
});

test("Replacing LF with CR preserves infix whitespace at the start of a line", () => {
  const root = checkHistory("a\n+ 2", [
    { startIndex: 1, deleteCount: 1, insert: "\r", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("infix_operator")[0].text, "+");
});

test("The next line can disambiguate specialization and comparison", () => {
  const prefix = "let result = f<Int>\n";
  const source = `${prefix}(1)`;
  const root = checkHistory(source, [
    {
      startIndex: prefix.length,
      deleteCount: 3,
      insert: "let n = 1",
      hasError: false,
    },
  ]);
  assert.equal(
    root.descendantsOfType("specialized_expression")[0].text,
    "f<Int>",
  );
});

test("A token scanned again still depends on the text that decided it", () => {
  for (const [source, replaced, startIndex, deleteCount, insert, expected] of [
    ["a.b(c)\n", 6, 5, 0, ":", "a.b(c:)\n"],
    ["a<any>(c)\n", 6, 3, 0, "m", "a<amny>(c)\n"],
    ["a { b }\nnext {}\n", 14, 12, 0, ":", "a { b }\nnext: {}\n"],
    [
      "class B { @objc class A {} }\n",
      24,
      22,
      2,
      "func a() ",
      "class B { @objc class func a() {} }\n",
    ],
    ["f {}\n_ = {}\n", 8, 7, 1, ":", "f {}\n_ : {}\n"],
    ["return\nmacro a()\n", 15, 13, 0, ".", "return\nmacro .a()\n"],
    ["b\n#if !A\n!.c\n#endif\n", 10, 9, 1, "", "b\n#if !A\n.c\n#endif\n"],
    [
      "while case let a { b }\n",
      22,
      20,
      2,
      " in c } = d {}",
      "while case let a { b in c } = d {}\n",
    ],
  ]) {
    const root = checkHistory(source, [
      {
        startIndex: replaced,
        deleteCount: 1,
        insert: source[replaced],
        hasError: false,
      },
      { startIndex, deleteCount, insert, hasError: false },
    ]);
    assert.equal(root.text, expected);
  }
});

test("Editing a separator or a name changes the syntax on both sides", () => {
  for (const [source, removed] of [
    ["guard let x = a, let y = b else {}", "let "],
    ["if let x, y == b {}", "="],
    ["guard a { b }.ok else {}", ".ok"],
    ["return -1", " "],
    ["@A(b, c) func f() {}", ","],
    ["typealias T = A & anyThing", "Thing"],
  ]) {
    const startIndex = source.lastIndexOf(removed);
    checkHistory(source, [
      { startIndex, deleteCount: removed.length, insert: "", hasError: true },
      { startIndex, deleteCount: 0, insert: removed, hasError: false },
    ]);
  }
});

test("A source location reset depends on the most recent setting across edits", () => {
  const setting = '#sourceLocation(file: "x", line: 1)\n';
  const source = `${setting}let a = "x"\n#sourceLocation()\n`;
  checkHistory(source, [
    { startIndex: 0, deleteCount: setting.length, insert: "", hasError: true },
    { startIndex: 0, deleteCount: 0, insert: setting, hasError: false },
  ]);
});

test("Deleting a newline after a comment restores the specialized call", () => {
  const source = "f<T>/*call*/\n(1)";
  const root = checkHistory(source, [
    {
      startIndex: source.indexOf("\n"),
      deleteCount: 1,
      insert: "",
      hasError: false,
    },
  ]);
  assert.equal(
    root.descendantsOfType("specialized_expression")[0].text,
    "f<T>",
  );
});

test("Removing a tuple element lets the remaining expression take a trailing closure", () => {
  const root = checkHistory("(_: f, g)", [
    { startIndex: 6, deleteCount: 2, insert: "", hasError: false },
    { startIndex: 7, deleteCount: 0, insert: " {}", hasError: false },
    { startIndex: 5, deleteCount: 1, insert: "", hasError: false },
    { startIndex: 5, deleteCount: 0, insert: ", g", hasError: true },
    { startIndex: 5, deleteCount: 3, insert: "", hasError: false },
  ]);
  const call = root.firstNamedChild;
  assert.equal(call?.type, "trailing_closure_call");
  const callee = call.childForFieldName("function");
  assert.equal(callee?.type, "parenthesized_expression");
  assert.equal(callee.text, "(_: f)");
});

test("Editing the outer binding reclassifies self inside a nested case pattern", () => {
  const source = "if case .some((self, _)) = pair {}";
  const startIndex = source.indexOf(".some");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "let ", hasError: false },
    { startIndex, deleteCount: 4, insert: "", hasError: false },
    { startIndex, deleteCount: 0, insert: "var ", hasError: false },
  ]);
  const [element] = root.descendantsOfType("tuple_pattern_element");
  const pattern = element.childForFieldName("pattern");
  assert.equal(pattern?.type, "identifier");
  assert.equal(pattern?.text, "self");
});

test("Editing a binding and its parentheses changes the extent of a case cast", () => {
  const source = "if case x as T = value {}";
  const startIndex = source.indexOf("x");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "let ", hasError: false },
    { startIndex, deleteCount: 5, insert: "(let x)", hasError: false },
    { startIndex, deleteCount: 7, insert: "x", hasError: false },
    { startIndex, deleteCount: 0, insert: "var ", hasError: false },
  ]);
  const [binding] = root.descendantsOfType("value_binding_pattern");
  assert.equal(binding.text, "var x as T");
  assert.equal(binding.firstNamedChild?.type, "type_casting_pattern");
  assert.equal(binding.firstNamedChild?.text, "x as T");
});

test("Changing an accessor reclassifies yield calls inside nested branches", () => {
  const source = "var v: T { get { if ok { yield(x) } } }";
  const startIndex = source.indexOf("get");
  const read = { startIndex, deleteCount: 3, insert: "_read", hasError: false };
  const root = checkHistory(source, [
    read,
    { startIndex, deleteCount: 5, insert: "get", hasError: false },
    read,
  ]);
  assert.equal(root.descendantsOfType("yield_statement")[0].text, "yield(x)");
  assert.equal(root.descendantsOfType("call_expression").length, 0);
});

test("Completing yield on the next line ends the return statement in a read accessor", () => {
  const source = "var v: T { _read { return\nyieldValue(x) } }";
  const startIndex = source.indexOf("\n");
  const root = checkHistory(source, [
    {
      startIndex: source.indexOf("Value"),
      deleteCount: 5,
      insert: "",
      hasError: false,
    },
    { startIndex, deleteCount: 1, insert: " ", hasError: true },
    { startIndex, deleteCount: 1, insert: "\r\n", hasError: false },
  ]);
  assert.deepEqual(
    root
      .descendantsOfType("code_block")[0]
      .namedChildren.map((node) => [node.type, node.text]),
    [
      ["return_statement", "return"],
      ["yield_statement", "yield(x)"],
    ],
  );
});

test("Repairing a truncated yield value restores its operator and accessor", () => {
  const source = "var v: T { get { return x } _modify { yield &x } }";
  const startIndex = source.indexOf(" &x");
  const root = checkHistory(source, [
    {
      startIndex,
      deleteCount: source.length - startIndex,
      insert: "",
      hasError: true,
    },
    { startIndex, deleteCount: 0, insert: "&x } }", hasError: true },
    { startIndex, deleteCount: 0, insert: " ", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("yield_statement")[0].text, "yield &x");
});

test("Adding a type after _const changes a type name into a modifier", () => {
  const source = "func f(x: _const) {}";
  const startIndex = source.indexOf(")");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: " Int", hasError: false },
    { startIndex, deleteCount: 4, insert: "", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("type_identifier")[0].text, "_const");
});

test("Editing static changes whether a member can bind a compile-time constant", () => {
  const source = "struct S { _const static let n = 1 }";
  const startIndex = source.indexOf("static");
  checkHistory(source, [
    { startIndex, deleteCount: 7, insert: "", hasError: true },
    { startIndex, deleteCount: 0, insert: "static ", hasError: false },
  ]);
});

test("Editing a setter access level rechecks the entire modifier list", () => {
  const source = "public /* level */\nprivate(set) var value: T";
  const startIndex = source.indexOf("(set)");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 5, insert: "", hasError: true },
    { startIndex, deleteCount: 0, insert: "(set)", hasError: false },
  ]);
  assert.deepEqual(
    root.descendantsOfType("declaration_modifier").map((node) => node.text),
    ["public", "private(set)"],
  );
});

test("A conditional member follows changes to its enclosing type", () => {
  const source = "class C {\n#if enabled\nclass func run() {}\n#endif\n}";
  checkHistory(source, [
    { startIndex: 0, deleteCount: 5, insert: "struct", hasError: true },
    { startIndex: 0, deleteCount: 6, insert: "class", hasError: false },
  ]);
});

test("A property changes between member and local scope with the same accessor text", () => {
  checkHistory("struct S { var v: T { borrow { return x } } }", [
    { startIndex: 0, deleteCount: 8, insert: "func f()", hasError: true },
    { startIndex: 0, deleteCount: 8, insert: "struct S", hasError: false },
  ]);
});

test("Only a callable initializer can keep a trailing closure with borrow", () => {
  const source = "struct S { var v: T = f { borrow {} } }";
  const startIndex = source.indexOf("f");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 1, insert: "1", hasError: true },
    { startIndex, deleteCount: 1, insert: "f", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("accessor_block").length, 0);
  assert.equal(
    root.descendantsOfType("trailing_closure_call")[0].text,
    "f { borrow {} }",
  );
});

test("Removing an attribute qualifier exposes the modifier name", () => {
  checkHistory("@Module.open(x) var x: T", [
    { startIndex: 1, deleteCount: 7, insert: "", hasError: true },
    { startIndex: 1, deleteCount: 0, insert: "Module.", hasError: false },
  ]);
});

test("A class escape can precede a trailing hyphen or subtraction but cannot start a range", () => {
  const source = String.raw`let r = #/[\d-]/#`;
  const startIndex = source.indexOf("]");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "a", hasError: true },
    { startIndex, deleteCount: 0, insert: "-", hasError: false },
    { startIndex, deleteCount: 1, insert: "", hasError: true },
    { startIndex, deleteCount: 1, insert: "", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("regex_character")[0].text, "-");
});

test("Changing a range endpoint revalidates its escape and restores the field", () => {
  const source = String.raw`#/[a-\u{7A}]/#`;
  const startIndex = source.indexOf("u{7A}");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 5, insert: "w", hasError: true },
    { startIndex, deleteCount: 1, insert: "u{7A}", hasError: false },
    {
      startIndex: startIndex + 4,
      deleteCount: 0,
      insert: " 41",
      hasError: true,
    },
    { startIndex: startIndex + 4, deleteCount: 3, insert: "", hasError: false },
  ]);
  const range = root.descendantsOfType("regex_class_range")[0];
  assert.equal(range.childForFieldName("end")?.text, String.raw`\u{7A}`);
});

test("Changing between a struct and a function adds or removes member fields inside a branch", () => {
  const body = " {\n#if A\nlet a = 1; let b = 2\n#endif\n}";
  for (const { from, to, field } of [
    { from: "struct S", to: "func f()", field: null },
    { from: "func f()", to: "struct S", field: "member" },
  ]) {
    const root = checkHistory(from + body, [
      { startIndex: 0, deleteCount: from.length, insert: to, hasError: false },
    ]);
    const branch = root.descendantsOfType("if_directive")[0];
    assert.deepEqual(
      branch.children.map((child, index) => [
        child.text,
        branch.fieldNameForChild(index) ?? null,
      ]),
      [
        ["#if", null],
        ["A", "condition"],
        ["let a = 1", field],
        [";", null],
        ["let b = 2", field],
      ],
    );
  }
});

test("Resuming at EOF keeps member fields off conditional branch separators", () => {
  const parser = createParser();
  const memberCount = 44;
  const source =
    "struct S {\n#if A\n" +
    "let a=1; /*c*/ ".repeat(memberCount) +
    "\n#endif\n}";
  function checkMembers(tree, stage) {
    const root = tree.rootNode;
    assert.equal(root.hasError, false, stage);
    const body = root.namedChild(0).childForFieldName("body");
    const branch = body.childForFieldName("member").namedChild(0);
    assert.deepEqual(
      branch.childrenForFieldName("member").map((node) => node.type),
      Array(memberCount).fill("constant_declaration"),
      stage,
    );
  }
  checkMembers(parser.parse(source), "fresh");
  const eof = Buffer.byteLength(source, "utf16le");
  assert.equal(
    parser.parse(source, null, {
      progressCallback: (offset) => offset === eof,
    }),
    null,
  );
  const resumed = parser.parse(source);
  checkMembers(resumed, "resumed");
  resumed.edit({
    startIndex: 0,
    oldEndIndex: 0,
    newEndIndex: 1,
    startPosition: { row: 0, column: 0 },
    oldEndPosition: { row: 0, column: 0 },
    newEndPosition: { row: 0, column: 1 },
  });
  const next = ` ${source}`;
  checkMembers(parser.parse(next, resumed), "reused");
  checkMembers(parser.parse(next), "fresh after edit");
});

test("Editing a version switches the parsed branch and restores it after an error", () => {
  const source = "#if compiler(>=6.4.5)\nlet x =\n#else\nlet y = 1\n#endif";
  const startIndex = source.indexOf("5");
  const equals = source.indexOf("=\n");
  assert.ok(startIndex >= 0 && equals >= 0);
  const root = checkHistory(source, [
    { startIndex, deleteCount: 1, insert: "4", hasError: true },
    { startIndex, deleteCount: 1, insert: "5", hasError: false },
    {
      startIndex: equals + 1,
      deleteCount: 0,
      insert: " 0",
      hasError: false,
    },
    { startIndex, deleteCount: 1, insert: "4", hasError: false },
  ]);
  assert.deepEqual(
    root.descendantsOfType("inactive_code").map((node) => node.text),
    ["let y = 1"],
  );
  assert.deepEqual(
    root.descendantsOfType("constant_declaration").map((node) => node.text),
    ["let x = 0"],
  );
});

test("Changing an outer guard revisits unchanged inner clauses and the following declaration", () => {
  const source =
    "#if false\n#if swift(>=6)\nlet a = 1\n#else\nlet b = 2\n#endif\n#endif\nlet c = 3";
  const root = checkHistory(source, [
    { startIndex: 4, deleteCount: 5, insert: "true", hasError: false },
    { startIndex: 4, deleteCount: 4, insert: "false", hasError: false },
  ]);
  assert.deepEqual(
    root.descendantsOfType("inactive_code").map((node) => node.text),
    ["let a = 1", "let b = 2"],
  );
  assert.equal(root.lastNamedChild?.text, "let c = 3");
});

test("Restoring a missing endif at EOF returns the declaration to the if branch", () => {
  const source = "#if A\nlet a = 1\n#endif";
  const startIndex = source.indexOf("#endif");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 6, insert: "", hasError: true },
    { startIndex, deleteCount: 0, insert: "#endif", hasError: false },
  ]);
  const declaration = root.descendantsOfType("if_directive")[0].lastNamedChild;
  assert.equal(declaration?.type, "constant_declaration");
  assert.equal(declaration?.text, "let a = 1");
});

test("A type after sending invalidates an unescaped attribute name", () => {
  const source = "@sending func f() {}";
  const startIndex = source.indexOf(" ");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "(T)", hasError: true },
    { startIndex, deleteCount: 3, insert: "", hasError: false },
    { startIndex, deleteCount: 0, insert: " /*gap*/ (T)", hasError: true },
    { startIndex, deleteCount: 12, insert: "", hasError: false },
  ]);
  const attribute = root.descendantsOfType("attribute")[0];
  assert.equal(attribute.childForFieldName("name")?.type, "type_identifier");
});

test("The arrow after a parenthesized expression starts a function type", () => {
  const source = "let x = [(Int)]";
  const startIndex = source.indexOf("]");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: " -> Int", hasError: false },
    { startIndex, deleteCount: 7, insert: "", hasError: false },
    { startIndex, deleteCount: 0, insert: " async -> Int", hasError: false },
  ]);
  const [type] = root.descendantsOfType("function_type");
  assert.equal(type.childForFieldName("parameters")?.text, "(Int)");
  assert.equal(type.childForFieldName("result")?.text, "Int");
});

test("Removing and restoring else changes the validity of an if initializer", () => {
  const source = "let x = if ok { 1 } else { 2 }";
  const startIndex = source.indexOf(" else");
  const root = checkHistory(source, [
    {
      startIndex,
      deleteCount: source.length - startIndex,
      insert: "",
      hasError: true,
    },
    { startIndex, deleteCount: 0, insert: " else { 3 }", hasError: false },
  ]);
  const [branch] = root.descendantsOfType("if_expression");
  assert.equal(branch.childForFieldName("alternative")?.text, "{ 3 }");
});

test("Escaping sending switches a numeric argument between an argument and an invalid type", () => {
  const root = checkHistory("@`sending`(1) var x: T", [
    { startIndex: 1, deleteCount: 9, insert: "sending", hasError: true },
    { startIndex: 1, deleteCount: 7, insert: "`sending`", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("attribute_arguments")[0].text, "(1)");
});

test("Editing only the suffix at EOF switches unsafe between an identifier, call and keyword", () => {
  const root = checkHistory("unsafe", [
    { startIndex: 6, deleteCount: 0, insert: "(x)", hasError: false },
    { startIndex: 6, deleteCount: 0, insert: " ", hasError: false },
    { startIndex: 6, deleteCount: 1, insert: "\n", hasError: false },
    { startIndex: 6, deleteCount: 1, insert: "/*gap*/", hasError: false },
    { startIndex: 6, deleteCount: 10, insert: ";", hasError: true },
    { startIndex: 6, deleteCount: 1, insert: " get {}", hasError: false },
  ]);
  const expression = root.firstNamedChild;
  assert.equal(expression?.type, "unsafe_expression");
  assert.equal(expression.childForFieldName("operand")?.text, "get {}");
});

test("Inserting and deleting if changes the role of the brace after unsafe", () => {
  const root = checkHistory("unsafe {}", [
    { startIndex: 0, deleteCount: 0, insert: "if ", hasError: false },
    { startIndex: 9, deleteCount: 0, insert: " ready()", hasError: false },
    { startIndex: 9, deleteCount: 8, insert: "", hasError: false },
    { startIndex: 0, deleteCount: 3, insert: "", hasError: false },
  ]);
  assert.equal(
    root.descendantsOfType("unsafe_expression")[0].childForFieldName("operand")
      ?.type,
    "closure_expression",
  );
});

test("An exponent turns a hexadecimal member access into a float and back", () => {
  const source = "let x = 0x1.face";
  const startIndex = source.length;
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "p2", hasError: false },
    { startIndex, deleteCount: 2, insert: "", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("member_expression")[0].text, "0x1.face");
});

test("Editing a decimal exponent preserves the integer after removing the exponent", () => {
  const source = "let x = 12";
  const startIndex = source.length;
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "e-3", hasError: false },
    { startIndex: startIndex + 2, deleteCount: 1, insert: "", hasError: true },
    { startIndex, deleteCount: 2, insert: "", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("integer_literal")[0].text, "12");
});

test("An edit leaves the next statement on the same line reusable", () => {
  const source = "f(a); g(b)\n";
  const tree = createParser().parse(source);
  tree.edit({
    startIndex: 2,
    oldEndIndex: 3,
    newEndIndex: 4,
    startPosition: point(source, 2),
    oldEndPosition: point(source, 3),
    newEndPosition: point(source, 4),
  });
  assert.deepEqual(
    tree.rootNode.namedChildren.map((statement) => statement.hasChanges),
    [true, false],
  );
});

test("changing the hash count removes and restores a Unicode escape and nested interpolation", () => {
  const source = String.raw`#"a\#u{41}\#(f("b\(x)"))"#`;
  const root = checkHistory(source, [
    { startIndex: 0, deleteCount: 1, insert: "##", hasError: true },
    {
      startIndex: source.length + 1,
      deleteCount: 0,
      insert: "#",
      hasError: false,
    },
    {
      startIndex: source.length + 1,
      deleteCount: 1,
      insert: "",
      hasError: true,
    },
    { startIndex: 0, deleteCount: 2, insert: "#", hasError: false },
  ]);
  assert.deepEqual(
    root.descendantsOfType("interpolation_prefix").map((n) => n.text),
    ["\\#", "\\"],
  );
});

test("changing an underscore run and a nested comment retains the next binding", () => {
  checkHistory("let a = 0xCAFE /* x */\nlet b = 1", [
    { startIndex: 12, deleteCount: 0, insert: "__", hasError: false },
    { startIndex: 20, deleteCount: 1, insert: "/*x*/", hasError: false },
    { startIndex: 20, deleteCount: 5, insert: "x", hasError: false },
    { startIndex: 12, deleteCount: 2, insert: "", hasError: false },
  ]);
});
