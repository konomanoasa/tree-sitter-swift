import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "./support/cst.js";
import { createParser } from "./support/parser.js";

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

test("Adding a label to an interpolation changes the first identifier's field", () => {
  const source = '"\\(x, y: z)"';
  const startIndex = source.indexOf(",");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: ": a", hasError: false },
    { startIndex, deleteCount: 3, insert: "", hasError: false },
  ]);
  const [interpolation] = root.descendantsOfType("string_interpolation");
  assert.equal(interpolation.childForFieldName("label"), null);
  assert.equal(interpolation.childForFieldName("value")?.text, "x");
});

test("Repairing a detached sign restores the whole negative array count", () => {
  const source = "typealias A = [4 of T]";
  const startIndex = source.indexOf("4");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "-", hasError: false },
    { startIndex: startIndex + 1, deleteCount: 0, insert: " ", hasError: true },
    { startIndex: startIndex + 1, deleteCount: 1, insert: "", hasError: false },
  ]);
  const [array] = root.descendantsOfType("inline_array_type");
  assert.equal(array.childForFieldName("count")?.text, "-4");
});

test("A parameter default starts after the type annotation as the signature changes", () => {
  const source = "func f(x: T) {}";
  const startIndex = source.indexOf(")");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: " = t", hasError: false },
    { startIndex, deleteCount: 0, insert: "?", hasError: false },
    {
      startIndex: startIndex + 4,
      deleteCount: 1,
      insert: "nil",
      hasError: false,
    },
  ]);
  const [parameter] = root.descendantsOfType("parameter");
  assert.equal(parameter.childForFieldName("type_annotation")?.text, ": T?");
  assert.equal(parameter.childForFieldName("default_value")?.text, "nil");
});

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

test("A second dot moves the preceding name and comment into the key path root", () => {
  const source = "let k = \\Outer /* gap */.S.a";
  const startIndex = source.lastIndexOf(".");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: ".", hasError: false },
    { startIndex, deleteCount: 2, insert: " .. ", hasError: true },
    { startIndex, deleteCount: 4, insert: "..", hasError: false },
    { startIndex, deleteCount: 1, insert: "", hasError: false },
    { startIndex, deleteCount: 0, insert: ".", hasError: false },
  ]);
  const [path] = root.descendantsOfType("key_path_expression");
  assert.deepEqual(
    path.children.map((child) => [child.type, child.text]),
    [
      ["\\", "\\"],
      ["qualified_type", "Outer /* gap */.S"],
      [".", "."],
      ["key_path_component", ".a"],
    ],
  );
});

test("Editing dots after a subscript changes where the key path ends", () => {
  for (const source of ["\\A[foo(0)].b", "\\A.B[0] /* gap */.b"]) {
    const startIndex = source.lastIndexOf(".");
    checkHistory(source, [
      { startIndex, deleteCount: 1, insert: " .. ", hasError: true },
      { startIndex, deleteCount: 4, insert: ".", hasError: false },
      { startIndex, deleteCount: 1, insert: "...", hasError: true },
      { startIndex, deleteCount: 3, insert: ".", hasError: false },
    ]);
  }
});

test("Editing the text after a closure changes whether the key path keeps it", () => {
  const source = "let x = \\A.b { a } + c";
  const startIndex = source.indexOf(" + c");
  checkHistory(source, [
    { startIndex, deleteCount: 4, insert: "", hasError: true },
    { startIndex, deleteCount: 0, insert: ".c", hasError: false },
    { startIndex, deleteCount: 0, insert: "\n", hasError: true },
    { startIndex, deleteCount: 1, insert: "", hasError: false },
  ]);
});

test("Changing a scoped flag restores capture and whitespace rules after the group", () => {
  const source = "#/(?n:(a) (b)) (c)/#";
  const root = checkHistory(source, [
    { startIndex: 4, deleteCount: 1, insert: "x", hasError: false },
    { startIndex: 4, deleteCount: 1, insert: "nx", hasError: false },
    { startIndex: 4, deleteCount: 2, insert: "n", hasError: false },
  ]);
  assert.deepEqual(
    root
      .descendantsOfType("regex_non_capturing_group")
      .map((node) => node.text),
    ["(a)", "(b)"],
  );
  assert.equal(root.descendantsOfType("regex_capturing_group")[0].text, "(c)");
});

test("An edit can join a grapheme, invalidate a quantifier or change a class operator", () => {
  const root = checkHistory("#/e+[a~~b&&c]/#", [
    { startIndex: 3, deleteCount: 0, insert: "\u0301", hasError: false },
    { startIndex: 5, deleteCount: 0, insert: "\u0301", hasError: true },
    { startIndex: 5, deleteCount: 1, insert: "", hasError: false },
    { startIndex: 7, deleteCount: 2, insert: "-", hasError: false },
  ]);
  assert.equal(
    root.descendantsOfType("regex_repetition")[0].childForFieldName("operand")
      ?.text,
    "e\u0301",
  );
  assert.equal(
    root
      .descendantsOfType("regex_class_intersection")[0]
      .childForFieldName("left")?.text,
    "a-b",
  );
});

test("Renaming a capture reclassifies a later regex condition across a group and an alternative", () => {
  const source = "let r = #/(?:(?<x>a))|(?(x)b|c)/#";
  const name = source.indexOf("x");
  const end = source.lastIndexOf("x") + 1;
  const root = checkHistory(source, [
    { startIndex: name, deleteCount: 1, insert: "y", hasError: false },
    { startIndex: end, deleteCount: 0, insert: "+", hasError: false },
    { startIndex: name, deleteCount: 1, insert: "x", hasError: true },
    { startIndex: end + 1, deleteCount: 0, insert: "2", hasError: false },
    { startIndex: end, deleteCount: 2, insert: "", hasError: false },
  ]);
  const [condition] = root.descendantsOfType("regex_conditional_group");
  assert.equal(
    condition.childForFieldName("condition")?.childForFieldName("name")?.text,
    "x",
  );
});

test("A combining mark changes a recursion condition into a named reference or a group", () => {
  const source = "#/(?<Ŕ>a)(?(R)b)/#";
  const startIndex = source.lastIndexOf("R") + 1;
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "\u0301", hasError: false },
    { startIndex, deleteCount: 1, insert: "\u0300", hasError: false },
    { startIndex, deleteCount: 1, insert: "", hasError: false },
    { startIndex, deleteCount: 0, insert: "\u0301", hasError: false },
  ]);
  const [condition] = root.descendantsOfType("regex_conditional_group");
  assert.equal(
    condition.childForFieldName("condition")?.childForFieldName("name")?.text,
    "R\u0301",
  );
});

test("Shortening a capture name restores the condition after a storage overflow", () => {
  const long = "x".repeat(1021);
  const source = `/(?<x>a)(?(${long})b)/`;
  const startIndex = source.indexOf("x");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 1, insert: long, hasError: true },
    { startIndex, deleteCount: long.length, insert: "x", hasError: false },
  ]);
  const [condition] = root.descendantsOfType("regex_conditional_group");
  assert.equal(condition.childForFieldName("condition")?.text, `(${long})`);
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
  [
    "regex group",
    "let r = #/(?x:a|b)/#\nlet z = 1",
    ")",
    "regex_scoped_flags_group",
  ],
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

test("Editing the last regex character changes the following operator from postfix to infix", () => {
  const root = checkHistory("/a/+ (b)", [
    { startIndex: 2, deleteCount: 0, insert: "*", hasError: false },
    { startIndex: 5, deleteCount: 1, insert: "", hasError: true },
    { startIndex: 2, deleteCount: 1, insert: "", hasError: false },
    { startIndex: 4, deleteCount: 0, insert: " ", hasError: false },
    { startIndex: 2, deleteCount: 0, insert: "*", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("regex_literal")[0].text, "/a*/");
  assert.equal(root.descendantsOfType("infix_operator")[0].text, "+");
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

test("A switch looks past a comment and its closing brace after an edit", () => {
  const source =
    "struct S { var a: Int = switch a + x /*gap*/ { default: 0 } }";
  const subject = source.indexOf("x");
  const start = source.indexOf("default");
  const end = source.lastIndexOf(" }");
  const observers = " { didSet {} }";
  const root = checkHistory(source, [
    { startIndex: end, deleteCount: 0, insert: observers, hasError: true },
    { startIndex: start, deleteCount: 0, insert: "\n", hasError: false },
    { startIndex: start, deleteCount: 1, insert: "", hasError: true },
    { startIndex: subject, deleteCount: 1, insert: "1", hasError: false },
    { startIndex: subject, deleteCount: 1, insert: "x", hasError: true },
    { startIndex: start, deleteCount: 7, insert: "case _", hasError: false },
  ]);
  const [expression] = root.descendantsOfType("switch_expression");
  assert.equal(expression.childForFieldName("value")?.text, "a + x");
  assert.equal(
    root.descendantsOfType("accessor_block")[0].text,
    "{ didSet {} }",
  );
});

test("Completing get two lines below the brace turns statements into an accessor", () => {
  const source = "struct S {\nvar a: A {\nmutating\nge {}\n}\n}";
  const startIndex = source.indexOf("ge") + 2;
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "t", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("accessor_declaration").length, 1);
  checkHistory(source.replace("ge", "get"), [
    { startIndex, deleteCount: 1, insert: "", hasError: false },
  ]);
});

test("Editing a property initializer changes whether get can precede init", () => {
  const source = "struct S { var a: Int = 1 { get { 1 } init {} } }";
  const startIndex = source.indexOf("1");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 1, insert: "f", hasError: true },
    { startIndex, deleteCount: 1, insert: "1", hasError: false },
    {
      startIndex: startIndex + 1,
      deleteCount: 1,
      insert: "\n",
      hasError: true,
    },
    {
      startIndex: startIndex + 1,
      deleteCount: 1,
      insert: " ",
      hasError: false,
    },
  ]);
  const [property] = root.descendantsOfType("variable_declaration");
  assert.deepEqual(
    property.childForFieldName("body")?.namedChildren.map((node) => node.text),
    ["get { 1 }", "init {}"],
  );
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
  const quantification = root.descendantsOfType("regex_repetition")[0];
  assert.equal(quantification.childForFieldName("operand")?.text, "a");
  assert.equal(
    quantification.descendantsOfType("regex_verbose_whitespace")[0].text,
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
  assert.equal(root.descendantsOfType("regex_capturing_group").length, 1);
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
      "func f() {\nif a {}\nelse { b }\n}\n",
      26,
      19,
      5,
      "",
      "func f() {\nif a {}\n{ b }\n}\n",
    ],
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
    ["if #a() /* gap */ {}", "()"],
    ["if #a /* gap */ .ok {}", ".ok"],
    ["return -1", " "],
    ["x = &a.b(c)[d] - e", "a.b(c)[d]"],
    ["@A(b, c) func f() {}", ","],
    ["typealias T = A & any", "any"],
    ["a.operator =b", "operator"],
    ["a.operator // b\n=c", "a."],
    ["#if M::_ + b && c\n#endif", "::_"],
    ["#if M::_(b)\n#endif", "_"],
    ["f { [a = /`/] in b }", "/]"],
    ['"""\n\\(a\n#if A\n.b\n#endif)\n"""', ")"],
    ["let a: some A...", "some "],
    ["@warn_unused_result infix operator +++", "_result"],
  ]) {
    const startIndex = source.lastIndexOf(removed);
    checkHistory(source, [
      { startIndex, deleteCount: removed.length, insert: "", hasError: true },
      { startIndex, deleteCount: 0, insert: removed, hasError: false },
    ]);
  }
});

test("A label after a comment extends the macro before the guard else clause", () => {
  const source = "guard #a {} /* gap */ else {}";
  const startIndex = source.indexOf("else");
  const insert = "else: {} ";
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert, hasError: false },
    { startIndex, deleteCount: insert.length, insert: "", hasError: false },
    { startIndex, deleteCount: 0, insert, hasError: false },
  ]);
  const [label] = root.descendantsOfType("labeled_closure");
  assert.equal(label.childForFieldName("label")?.text, "else");
});

test("Adding an argument clause moves didSet from the macro to the property", () => {
  const source = "var x: Int = #a { didSet {} }";
  const startIndex = source.indexOf(" {");
  const property = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "()", hasError: false },
  ]);
  assert.equal(
    property.descendantsOfType("accessor_block")[0].text,
    "{ didSet {} }",
  );
  const macro = checkHistory(property.text, [
    { startIndex, deleteCount: 2, insert: "", hasError: false },
  ]);
  const [binding] = macro.descendantsOfType("pattern_binding");
  assert.equal(binding.childForFieldName("value")?.text, "#a { didSet {} }");
});

test("A source location reset survives removing and restoring its setting", () => {
  const setting = '#sourceLocation(file: "x", line: 1)\n';
  const source = `${setting}let a = "x"\n#sourceLocation()\n`;
  checkHistory(source, [
    { startIndex: 0, deleteCount: setting.length, insert: "", hasError: false },
    { startIndex: 0, deleteCount: 0, insert: setting, hasError: false },
  ]);
});

test("A source location reset without parentheses follows the end of its line", () => {
  const source = "#sourceLocation /* c */\na";
  const end = source.indexOf("\n");
  checkHistory(source, [
    { startIndex: end, deleteCount: 1, insert: " ", hasError: true },
    { startIndex: end, deleteCount: 1, insert: "()\n", hasError: false },
    { startIndex: end, deleteCount: 2, insert: "", hasError: false },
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

test("Editing the name after borrowing turns a binding into a call and back", () => {
  const source = "switch a { case .b(borrowing c): d }";
  const startIndex = source.indexOf(" c)");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 2, insert: "(c)", hasError: false },
    { startIndex, deleteCount: 3, insert: "\nc", hasError: true },
    { startIndex, deleteCount: 2, insert: " c", hasError: false },
  ]);
  assert.equal(
    root.descendantsOfType("value_binding_pattern")[0].text,
    "borrowing c",
  );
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

test("Qualifying concurrent moves the adjacent parentheses to the attribute in a generic argument", () => {
  const source = "let _ = Array<@concurrent()async->Int>()";
  const name = source.indexOf("concurrent");
  const effects = source.indexOf("async");
  const root = checkHistory(source, [
    { startIndex: name, deleteCount: 0, insert: "M.", hasError: true },
    { startIndex: effects + 2, deleteCount: 0, insert: " ()", hasError: false },
    { startIndex: name, deleteCount: 2, insert: "", hasError: true },
    { startIndex: effects, deleteCount: 3, insert: "", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("attribute_arguments").length, 0);
  const [type] = root.descendantsOfType("function_type");
  assert.equal(type.childForFieldName("parameters")?.text, "()");
});

test("Removing a macro leaves the final attribute at the end of its branch", () => {
  const source = "#if A\n@A @B(x) /* gap */\n#m\n#endif\nfunc f() {}";
  const startIndex = source.indexOf("#m");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 3, insert: "", hasError: false },
  ]);
  assert.equal(root.firstNamedChild?.type, "function_declaration");
  const [branch] = root.descendantsOfType("if_directive");
  assert.equal(branch.text, "#if A\n@A @B(x)");
  assert.equal(branch.nextNamedSibling?.text, "/* gap */");
});

test("Editing an ABI initializer after another attribute keeps its member scope", () => {
  const source = "struct S { @A @abi(init?(x: Int)) init?(y: Int) {} }";
  const root = checkHistory(source, [
    {
      startIndex: source.indexOf("?"),
      deleteCount: 1,
      insert: "",
      hasError: false,
    },
  ]);
  const [args] = root.descendantsOfType("attribute_arguments");
  assert.equal(args.text, "(init(x: Int))");
});

test("Renaming an attribute rechecks the signature of each occurrence", () => {
  const source = "@abi(func old()) @MainActor @A() func f() {}";
  const startIndex = source.indexOf("A()");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 3, insert: "abi(func g())", hasError: false },
    { startIndex: 1, deleteCount: 3, insert: "M.abi", hasError: true },
    { startIndex: 7, deleteCount: 10, insert: "x", hasError: false },
    { startIndex: 1, deleteCount: 5, insert: "abi", hasError: true },
    { startIndex: 1, deleteCount: 3, insert: "A", hasError: false },
  ]);
  assert.equal(
    root.descendantsOfType("attribute_arguments").at(-1)?.text,
    "(func g())",
  );
});

test("Editing a later platform rechecks its version and accepts a repeated alias", () => {
  const source = "if #available(macOS 14, /* platform */ Foo, *) {}";
  const startIndex = source.indexOf("Foo");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 3, insert: "iOS", hasError: true },
    {
      startIndex: startIndex + 3,
      deleteCount: 0,
      insert: " 17",
      hasError: false,
    },
    { startIndex, deleteCount: 3, insert: "OSX", hasError: false },
    { startIndex, deleteCount: 6, insert: "Foo", hasError: false },
  ]);
  assert.deepEqual(
    root.descendantsOfType("availability_argument").map((node) => node.text),
    ["macOS 14", "Foo"],
  );
});

test("A type after an ownership specifier changes isolated from a name to a modifier", () => {
  const source = "func f(x: inout isolated) {}";
  const startIndex = source.indexOf(")");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: " A", hasError: false },
    { startIndex, deleteCount: 2, insert: " borrowing A", hasError: true },
    { startIndex, deleteCount: 12, insert: "", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("type_identifier")[0].text, "isolated");
});

test("Editing an inherited type rechecks isolated before a where clause", () => {
  const source = "struct S<T>: isolated where T: P {}";
  const startIndex = source.indexOf(" where");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: " Q", hasError: false },
    { startIndex, deleteCount: 0, insert: " isolated", hasError: true },
    { startIndex, deleteCount: 9, insert: " nonisolated", hasError: false },
    { startIndex, deleteCount: 14, insert: "", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("type_identifier")[0].text, "isolated");
});

test("Editing the last specifier rechecks the ownership of the whole run", () => {
  const source = "func f(x: isolated inout sending A) {}";
  const startIndex = source.indexOf("sending");
  checkHistory(source, [
    { startIndex, deleteCount: 8, insert: "borrowing ", hasError: true },
    { startIndex, deleteCount: 10, insert: "_const ", hasError: false },
    { startIndex, deleteCount: 7, insert: "", hasError: false },
  ]);
});

test("An arrow turns a grouped inout type or an invalid tuple into function parameters", () => {
  const source = "func f(x: (inout Int)) {}";
  const startIndex = source.indexOf(")");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: ",", hasError: false },
    { startIndex, deleteCount: 1, insert: ", Int", hasError: true },
    {
      startIndex: startIndex + 6,
      deleteCount: 0,
      insert: " -> Void",
      hasError: false,
    },
    { startIndex, deleteCount: 5, insert: "", hasError: false },
    { startIndex: startIndex + 1, deleteCount: 8, insert: "", hasError: false },
  ]);
  assert.equal(root.descendantsOfType("tuple_type")[0].text, "(inout Int)");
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

test("A declaration keyword behind class turns it into a modifier", () => {
  const source = "class final {}";
  const startIndex = source.indexOf("{");
  checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "func f() ", hasError: false },
    { startIndex, deleteCount: 9, insert: "", hasError: false },
  ]);
});

test("Appending a declaration reclassifies the preceding names as modifiers", () => {
  const names = "final\n".repeat(48);
  const declaration = "struct S {}";
  const startIndex = names.length;
  const root = checkHistory(names, [
    { startIndex, deleteCount: 0, insert: declaration, hasError: false },
    {
      startIndex,
      deleteCount: declaration.length,
      insert: "",
      hasError: false,
    },
    { startIndex, deleteCount: 0, insert: declaration, hasError: false },
  ]);
  assert.equal(root.namedChildCount, 1);
  const [item] = root.namedChildren;
  assert.equal(item.type, "struct_declaration");
  assert.equal(item.descendantsOfType("declaration_modifier").length, 48);
});

test("Removing a stray operator before the brace below a condition restores the body", () => {
  for (const source of ["if a()\n{}", "switch a()\n{ case b: c }"]) {
    const startIndex = source.indexOf("{");
    checkHistory(source, [
      { startIndex, deleteCount: 0, insert: "|", hasError: true },
      { startIndex, deleteCount: 1, insert: "", hasError: false },
    ]);
  }
});

test("Editing the next line changes an actor declaration into an expression and back", () => {
  const startIndex = "actor\n".length;
  const root = checkHistory("actor\nA {}", [
    { startIndex, deleteCount: 4, insert: "let a = b", hasError: false },
    { startIndex, deleteCount: 9, insert: "#if A\n#endif", hasError: false },
    { startIndex, deleteCount: 12, insert: "B {}", hasError: false },
  ]);
  const actor = root.firstNamedChild;
  assert.equal(actor?.type, "actor_declaration");
  assert.equal(actor.childForFieldName("name")?.text, "B");
});

test("A name edited across a comment can turn actor into a declaration keyword", () => {
  for (const gap of ["/*gap*/\n", " // gap\n"]) {
    const prefix = `actor${gap}class`;
    const root = checkHistory(`${prefix} C {}`, [
      {
        startIndex: prefix.length,
        deleteCount: 1,
        insert: "",
        hasError: false,
      },
    ]);
    const actor = root.firstNamedChild;
    assert.equal(actor?.type, "actor_declaration");
    assert.equal(actor.childForFieldName("name")?.text, "classC");
  }
});

test("A member edited across a comment reconnects a conditional suffix", () => {
  for (const gap of [" /* gap */\n", "//gap\n"]) {
    const prefix = `final${gap}#if A\n`;
    const startIndex = prefix.length;
    const root = checkHistory(`${prefix}.b\n#endif`, [
      { startIndex, deleteCount: 1, insert: "", hasError: false },
      { startIndex, deleteCount: 0, insert: ".", hasError: false },
    ]);
    const expression = root.firstNamedChild;
    assert.equal(expression?.type, "postfix_compilation_expression");
    assert.equal(expression.childForFieldName("base")?.text, "final");
  }
});

test("Changing a switch case into a declaration attaches the preceding modifier", () => {
  const source = "switch x { case a: lazy\ncase b: c }";
  const startIndex = source.indexOf("case b");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 9, insert: "var y = 1", hasError: false },
    { startIndex, deleteCount: 9, insert: "case b: c", hasError: false },
  ]);
  const cases = root.descendantsOfType("switch_case");
  assert.equal(cases.length, 2);
  assert.equal(cases[0].lastNamedChild?.type, "identifier");
  assert.equal(cases[0].lastNamedChild?.text, "lazy");
});

test("Editing a setter access level preserves each modifier across a line break", () => {
  const source = "public /* level */\nprivate(set) var value: T";
  const startIndex = source.indexOf("(set)");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 5, insert: "", hasError: false },
    { startIndex, deleteCount: 0, insert: "(set", hasError: true },
    {
      startIndex: startIndex + 4,
      deleteCount: 0,
      insert: ")",
      hasError: false,
    },
  ]);
  assert.deepEqual(
    root.descendantsOfType("declaration_modifier").map((node) => node.text),
    ["public", "private(set)"],
  );
});

test("A conditional member follows changes to its enclosing type", () => {
  const source = "enum E {\n#if enabled\ncase a\n#endif\n}";
  checkHistory(source, [
    { startIndex: 0, deleteCount: 4, insert: "struct", hasError: true },
    { startIndex: 0, deleteCount: 6, insert: "enum", hasError: false },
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
  assert.equal(root.descendantsOfType("regex_class_character")[0].text, "-");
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
      hasError: false,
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

test("Editing a guard or operator rechecks untouched calls in the same condition", () => {
  const source =
    "#if swift(>=7) && (A || B || C || D || E || F || G || unknown(A))\n#endif";
  const version = source.indexOf("7");
  const operator = source.indexOf("&&");
  const root = checkHistory(source, [
    { startIndex: version, deleteCount: 1, insert: "6", hasError: true },
    { startIndex: operator, deleteCount: 2, insert: "||", hasError: false },
    { startIndex: version, deleteCount: 1, insert: "7", hasError: true },
    { startIndex: operator, deleteCount: 2, insert: "&&", hasError: false },
  ]);
  assert.deepEqual(
    root.descendantsOfType("call_expression").map((node) => node.text),
    ["swift(>=7)", "unknown(A)"],
  );
});

test("Predicate validation follows an edit to the enclosing branch", () => {
  checkHistory("#if false\n#if unknown(A)\n#endif\n#endif", [
    { startIndex: 4, deleteCount: 5, insert: "true", hasError: true },
    { startIndex: 4, deleteCount: 4, insert: "false", hasError: false },
  ]);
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

test("Only adjacent parentheses add arguments to the sending attribute", () => {
  const source = "@sending func f() {}";
  const startIndex = source.indexOf(" ");
  const root = checkHistory(source, [
    { startIndex, deleteCount: 0, insert: "(T)", hasError: false },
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

test("Escaping the sending attribute name preserves a numeric argument", () => {
  const root = checkHistory("@`sending`(1) var x: T", [
    { startIndex: 1, deleteCount: 9, insert: "sending", hasError: false },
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
