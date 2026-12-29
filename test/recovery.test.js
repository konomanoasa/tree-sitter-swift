import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { buildParser, createTreeSitter } from "../scripts/tree-sitter.js";

const parseTimeoutMs = 10_000;
const leading = "let before = 0";
const trailing = "let after = 1";

const runner = createTreeSitter();
let library;
before(() => {
  library = buildParser(runner);
});
after(() => runner.close());

function parse(input, ...edits) {
  const result = runner.run(
    [
      "parse",
      "--lib-path",
      library,
      "--lang-name",
      "swift",
      "--encoding",
      "utf8",
      "--cst",
      ...(edits.length ? ["--edits", ...edits] : []),
    ],
    { input, timeout: parseTimeoutMs },
  );
  if (result.error) throw result.error;
  const details = `${JSON.stringify({ input, edits })}\n${result.stderr}${result.stdout}`;
  assert.equal(result.signal, null, details);
  const [tree, diagnostic] = result.stdout.split(/^stdin\t/m);
  const root = tree.match(/^0:0 +-.*$/m);
  assert.ok(root, details);
  const hasError = root[0].includes("•");
  assert.equal(Boolean(diagnostic), hasError, details);
  if (diagnostic) assert.match(diagnostic, /\((?:ERROR|MISSING)\b/, details);
  assert.equal(result.status, hasError ? 1 : 0, details);
  return { tree, hasError };
}

function checkRepair({ left, original, replacement, right, atStart = false }) {
  const start = atStart ? left : `${leading}\n${left}`;
  const end = `${right}\n${trailing}\n`;
  const source = start + original + end;
  const damaged = start + replacement + end;
  const offset = Buffer.byteLength(start);
  const damage = `${offset} ${Buffer.byteLength(original)} ${replacement}`;
  const repair = `${offset} ${Buffer.byteLength(replacement)} ${original}`;
  const clean = parse(source);
  assert.equal(clean.hasError, false, source);
  const broken = parse(damaged);
  assert.equal(broken.hasError, true, damaged);
  assert.deepEqual(parse(damaged), broken, damaged);
  const edited = parse(source, damage);
  assert.equal(edited.hasError, true, damaged);
  assert.deepEqual(parse(source, damage, repair), clean, source);
  return [broken.tree, edited.tree];
}

function checkDeclaration(tree, row, text) {
  const [root, ...lines] = tree.trim().split(/\r?\n/);
  assert.match(root, /•source_file$/, tree);
  // A preceding sibling marked • can shift the name by one column.
  const column = root.indexOf("•source_file") + 2;
  const bounds = new RegExp(`^${row}:0 +- +${row}:${text.length} +$`);
  assert.ok(
    lines.some(
      (line) =>
        bounds.test(line.slice(0, column)) &&
        /^ ?constant_declaration$/.test(line.slice(column)),
    ),
    tree,
  );
}

test("Deleting the shebang marker preserves the following declaration", () => {
  const trees = checkRepair({
    atStart: true,
    left: "#",
    original: "!",
    replacement: "",
    right: " swift",
  });
  for (const tree of trees) checkDeclaration(tree, 1, trailing);
});

for (const [left, original, replacement, right] of [
  ["", "", "final ", "@A func f() {}"],
  ["@A()\n", "func ", "", "f() {}"],
  ["public private(", "set", "bad", ") var x: T"],
  ["@", "A", "package", "(x) var v: T"],
  ["@sending(", "x", ",", ") func bad() {}"],
  ["func f(x: Int", ")", "", " {}"],
  ["struct S { func f() ", "", "@A ", "{} }"],
  ["struct S { let a = ", "1", "", " }"],
  ["struct S {\n  let a:", " A", "", "\n}"],
  ["unsafe", " value", "", ";"],
  ["let value = M::", "x", "", ""],
  ["let value = unsafe ", "x ", "", "as T"],
  ["let `a", "", "\\", "b` = 1"],
  ["var v: T { _read { yield", " ", "", "&x } }"],
  ["if let x, ", "let ", "", "y = b {}"],
  ["let r = #/[", "b", "\\d", "-a]/#"],
  ["let r = #/[", "a", "", "&&b]/#"],
  ["let r = #/\\g{-", "1", "", "}/#"],
  ["let r = #/\\M-\\C-", "a", "", "/#"],
  ["let r = #/(?C#a", "#", "", ")/#"],
  ['let r = #/(?C"', "a", "", '")/#'],
  ["let r = /\\c", "A", "", "/"],
  ["let r = #/[\\Qabc", "\\E]", "", "/# // \\E]/#"],
  ["let r = #/", "x", "", "{1}a/#"],
  ["let r = /a{2}", "b", "", "{3,}/"],
  ['let a = "b', '"', "", ""],
  ['let a = "b', '"', "\\", ""],
  ['f("\\(b', ')")', '"', ""],
  ['f("\\(b', ')"', "\n", ")"],
  ['let a = """\n  b\n ', " ", "", 'c\n  """'],
  ['let a = """\n b', "\n", "", '"""'],
  ['let a = """\n  \\(x)', "\n", "", '"""'],
  ['let a = #"""\n  あ', "\n", '"', '"""#'],
  ["func f() {\nif a {}\n", "", "+", "}"],
  ["let x", " = 0", "", "\n#if A\nb()\n#endif"],
  ["#if A &&", " B", "", "\nlet a = b\n#endif"],
  ["func f() {\n#if a\n  g()\n", "#endif\n", "", "}"],
  ['func f() { #warning("a")', "\n", " ", "}"],
  ['struct S { #error("a") /* c */', "\n", " ", "}"],
  ["func f() { #sourceLocation()", "\n", " ", "y() }"],
  ["enum E { #sourceLocation()", "\n", " ", "case a }"],
  ["enum E { #sourceLocation()", "\n", " ", "#if C\ncase a\n#endif\n}"],
  ["f { #if A", "\n", " ", "()\n#endif\n}"],
  ["func f() {\n#if compiler(>=7)", "\ng()\n#endif", " g()", "\n}"],
  ["f { #if A\nx\n#elseif B", "\n", " ", "()\n#endif\n}"],
  ["f { #if A\nx\n#else", "\n", " ", "y()\n#endif\n}"],
]) {
  const damaged = left + replacement + right;
  test(`Recovery preserves both declarations around ${JSON.stringify(damaged)}`, () => {
    const trees = checkRepair({ left, original, replacement, right });
    for (const tree of trees) {
      checkDeclaration(tree, 0, leading);
      checkDeclaration(tree, damaged.split("\n").length + 1, trailing);
    }
  });
}

for (const [left, original, right] of [
  ["let a = f(1,", " 2)", ""],
  ["let a = [1,", " 2]", ""],
  ["let x = if ok { a } else { throw", " e }", ""],
  ["if ok { f()", " }", ""],
  ['let a = "\\(x', ")", '"'],
  ['let a = """\ntext', '\n"""', ""],
]) {
  const damaged = left + right;
  test(`Recovery preserves the declaration before ${JSON.stringify(damaged)}`, () => {
    const trees = checkRepair({ left, original, replacement: "", right });
    for (const tree of trees) checkDeclaration(tree, 0, leading);
  });
}

for (const [left, original, right] of [
  ["@A(", ")", "\nfunc f() {}"],
  ["+", "\n1", ""],
]) {
  const damaged = left + right;
  test(`Repair restores the original tree after ${JSON.stringify(damaged)}`, () => {
    checkRepair({ left, original, replacement: "", right });
  });
}
