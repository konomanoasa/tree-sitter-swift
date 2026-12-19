import swift from "@konomanoasa/tree-sitter-swift";
import Parser from "tree-sitter";

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(swift);
  return parser;
}
