import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-swift";
import Parser from "tree-sitter";

test("Node.js parses an extended Swift regex and exposes its captures and node metadata", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  assert.equal(parser.getLanguage(), language);
  const source = "let r = #/ab+/#";
  const root = parser.parse(source).rootNode;
  assert.equal(root.type, "source_file");
  assert.equal(root.hasError, false);
  assert.equal(root.text, source);
  assert.equal(root.descendantsOfType("regex_literal")[0].text, "#/ab+/#");
  assert.ok(
    language.nodeTypeInfo.some(
      (node) => node.named && node.type === "source_file",
    ),
  );
  const query = new Parser.Query(language, language.HIGHLIGHTS_QUERY);
  assert.deepEqual(
    query
      .captures(root)
      .filter((capture) => capture.name === "string.regexp")
      .map((capture) => capture.node.text),
    ["a", "b"],
  );
});
