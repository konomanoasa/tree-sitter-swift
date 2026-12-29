import assert from "node:assert/strict";
import Parser from "tree-sitter";
import language from "../../bindings/node/index.js";

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

export function assertStatements(cases) {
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
