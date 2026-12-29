import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { root as repository } from "../scripts/tree-sitter.js";
import { createParser } from "./support/parser.js";

const nodeTypes = JSON.parse(
  readFileSync(join(repository, "src/node-types.json"), "utf8"),
);

test("Nodes that always have a child without a field require one in the node types", () => {
  for (const name of [
    "condition_list",
    "constant_declaration",
    "parenthesized_expression",
  ]) {
    const node = nodeTypes.find((entry) => entry.type === name && entry.named);
    assert.equal(node.children.required, true, name);
  }
});

test("Node types distinguish required and optional single fields across syntax variants", () => {
  const required = {
    accessor_declaration: { body: false },
    argument: { label: false, value: true },
    await_expression: { operand: true },
    capture_item: { name: true, value: false },
    case_condition: { pattern: true, type_annotation: false, value: false },
    closure_parameter: { type_annotation: false },
    closure_signature: { parameters: false, result: false },
    for_statement: { pattern: true, type_annotation: false },
    generic_parameter: { type_annotation: false },
    generic_requirement: { left: true, right: true },
    inline_array_expression: { count: true, element: true },
    inline_array_type: { count: true, element: true },
    key_path_component: { member: false },
    labeled_closure: { closure: true },
    macro_declaration: { result: false },
    macro_expansion: { arguments: false },
    optional_binding_condition: { type_annotation: false },
    ownership_expression: { operand: true },
    parameter: { type_annotation: true, default_value: false },
    return_statement: { value: false },
    string_interpolation: { label: false, value: false },
    throw_statement: { value: true },
    try_expression: { operand: true },
    tuple_type_element: { default_value: false },
    yield_statement: { value: true },
  };
  for (const [name, fields] of Object.entries(required)) {
    const node = nodeTypes.find((entry) => entry.type === name && entry.named);
    for (const [field, expected] of Object.entries(fields)) {
      assert.equal(node.fields[field].required, expected, `${name}.${field}`);
      assert.equal(node.fields[field].multiple, false, `${name}.${field}`);
    }
  }
});

test("Node types declare an opaque type for a type but not for an expression", () => {
  const opaque = {
    argument: { value: false },
    pattern_binding: { value: false },
    return_statement: { value: false },
    type_annotation: { type: true },
    typealias_declaration: { type: true },
  };
  for (const [name, fields] of Object.entries(opaque)) {
    const node = nodeTypes.find((entry) => entry.type === name && entry.named);
    for (const [field, expected] of Object.entries(fields)) {
      const types = node.fields[field].types.map(({ type }) => type);
      assert.equal(types.includes("existential_type"), true, name);
      assert.equal(types.includes("opaque_type"), expected, name);
    }
  }
});

test("A grouped parameter's type field belongs only to its tuple element", () => {
  const parser = createParser();
  const source = "typealias F = ((inout Int), _ x: (sending Int)) -> Void";
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false);
  for (const tuple of root.descendantsOfType("tuple_type")) {
    assert.equal(tuple.childForFieldName("type"), null, tuple.text);
  }
  assert.deepEqual(
    root
      .descendantsOfType("tuple_type_element")
      .map((element) => element.childForFieldName("type")?.text),
    ["(inout Int)", "inout Int", "(sending Int)", "sending Int"],
  );
});

test("The text field of a quoted name belongs only to its identifier", () => {
  const parser = createParser();
  for (const [source, name] of [
    ["@available(`swift` 5.0) func f() {}", "swift"],
    ["@inline(`never`) func f() {}", "never"],
    ["func f<`T`>() {}", "T"],
    ["var x: `M`::A", "M"],
    ["#if `os`(iOS)\n#endif", "os"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const holders = [];
    const visit = (node) => {
      const text = node.childForFieldName("text");
      if (text) holders.push([node.type, text.text]);
      node.namedChildren.forEach(visit);
    };
    visit(root);
    assert.deepEqual(holders, [["identifier", name]], source);
  }
});
