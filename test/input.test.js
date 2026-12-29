import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildParser, createTreeSitter } from "../scripts/tree-sitter.js";
import { snapshot } from "./support/cst.js";
import { createParser } from "./support/parser.js";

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
    const expectedTree = snapshot(parser.parse(source).rootNode);
    for (let bufferSize = 2; bufferSize <= index + 2; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.deepEqual(
        snapshot(root),
        expectedTree,
        JSON.stringify({ source, bufferSize }),
      );
      assert.equal(root.hasError, false, source);
      assert.equal(root.descendantForIndex(index).text, expected, source);
    }
  }
});
