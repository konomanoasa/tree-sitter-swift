import unittest
from importlib.resources import files
from types import CapsuleType

import tree_sitter_swift as grammar

from tree_sitter import Language, Parser, Query, QueryCursor


class BindingsTest(unittest.TestCase):
    def test_regex_literal_exposes_its_characters(self):
        capsule = grammar.language()
        self.assertIsInstance(capsule, CapsuleType)
        language = Language(capsule)
        self.assertEqual(language.name, "swift")
        source = b"let r = #/ab+/#"
        root = Parser(language).parse(source).root_node
        self.assertEqual(root.type, "source_file")
        self.assertEqual(root.text, source)
        self.assertFalse(root.has_error)
        query = Query(language, grammar.HIGHLIGHTS_QUERY)
        characters = QueryCursor(query).captures(root)["string.regexp"]
        self.assertCountEqual([node.text for node in characters], [b"a", b"b"])

    def test_package_contains_python_type_files(self):
        package = files(grammar)
        for filename in ("binding.pyi", "py.typed"):
            with self.subTest(filename=filename):
                self.assertTrue(package.joinpath(filename).is_file())


if __name__ == "__main__":
    unittest.main()
