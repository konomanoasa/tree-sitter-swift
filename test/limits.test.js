import { test } from "node:test";
import { assertStatements } from "./support/parser.js";

test("Exhausting capture storage only blocks conditions that need a missing name", () => {
  const long = "x".repeat(4096);
  const captures = `(?<x>a)(?<${long}>b)`;
  assertStatements([
    [`/${captures}(?(x)c)(?(<y>)d)/`, "regex_literal"],
    [`/${captures}(?(${long})c)/`, "error"],
    [`/${captures}/\n/(?(y)b)/`, "regex_literal", "regex_literal"],
  ]);
});
