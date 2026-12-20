#include "../src/tree_sitter/parser.h"
#include <assert.h>

typedef struct {
  TSLexer lexer;
  const char *source;
  unsigned offset;
  unsigned end;
} Input;

#include "../src/scanner.c"

static void mock_advance(TSLexer *lexer, bool skip) {
  Input *input = (Input *)lexer;
  (void)skip;
  lexer->lookahead = (unsigned char)input->source[++input->offset];
}
static bool mock_eof(const TSLexer *lexer) {
  return lexer->lookahead == 0;
}
static void mock_mark_end(TSLexer *lexer) {
  ((Input *)lexer)->end = ((Input *)lexer)->offset;
}

static void
restored_extended_regex_consumes_the_entire_closing_delimiter(void) {
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  assert(push(&scanner, STRING, 231));
  scanner.stack[0].suspended = true;
  assert(push(&scanner, REGEX, 2));
  unsigned length =
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
  assert(restored.depth == 2 && restored.bytes == length);
  assert(restored.stack[0].suspended && restored.stack[0].hashes == 231);
  Input input = {
    .source = "/##;",
    .lexer = {
      .lookahead = '/',
      .advance = mock_advance,
      .mark_end = mock_mark_end,
      .eof = mock_eof
    }
  };
  const bool valid[TOKEN_COUNT] = {[REGEX_CLOSE] = true};
  assert(
    tree_sitter_swift_external_scanner_scan(&restored, &input.lexer, valid)
  );
  assert(
    input.lexer.result_symbol == REGEX_CLOSE &&
    input.end == 3 &&
    restored.depth == 1
  );
}

static void full_state_round_trips_without_splitting_a_frame(void) {
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  assert(push(&scanner, MULTILINE_REGEX, UINT32_MAX));
  scanner.stack[0].indent_only = true;
  scanner.stack[0].no_interpolation_end = true;
  while (scanner.bytes < sizeof(bytes)) assert(push(&scanner, GROUP, 0));
  unsigned depth = scanner.depth;
  assert(!push(&scanner, GROUP, 0));
  assert(scanner.depth == depth);
  Input comment = {
    .source = "* comment */+",
    .lexer = {
      .lookahead = '*',
      .advance = mock_advance,
      .mark_end = mock_mark_end,
      .eof = mock_eof
    }
  };
  const bool valid[TOKEN_COUNT] = {[BLOCK_COMMENT_START] = true};
  assert(!scan_comment(&scanner, &comment.lexer, valid));
  assert(scanner.trivia == NO_TRIVIA);
  unsigned length =
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
  assert(length == sizeof(bytes));
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
  assert(restored.bytes == length && restored.depth == depth);
  assert(restored.stack[0].hashes == UINT32_MAX);
  assert(restored.stack[0].extended && restored.stack[0].indent_only);
  assert(restored.stack[0].no_interpolation_end);
  while (restored.depth > 1) pop(&restored);
  assert(restored.bytes == frame_size(MULTILINE_REGEX, UINT32_MAX));
  pop(&restored);
  assert(restored.bytes == 0);
}

static void a_location_setting_shares_the_literal_stack_budget(void) {
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  Input input = {
    .source = ")\n",
    .lexer = {
      .lookahead = ')',
      .advance = mock_advance,
      .mark_end = mock_mark_end,
      .eof = mock_eof
    }
  };
  const bool valid[TOKEN_COUNT] = {[LOCATION_CLOSE] = true};
  assert(
    tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, valid)
  );
  assert(scanner.location && scanner.bytes == 1);
  for (unsigned i = 1; i < sizeof(bytes); ++i)
    assert(push(&scanner, STRING, 0));
  assert(!push(&scanner, STRING, 0));
  unsigned length =
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
  assert(length == sizeof(bytes));
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
  assert(
    restored.location &&
    restored.bytes == length &&
    restored.depth == length - 1
  );
}

static void
nested_branches_restore_the_outer_match_and_share_the_byte_limit(void) {
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  Input input = {
    .source = "swift(>=6)\n",
    .lexer = {
      .lookahead = 's',
      .advance = mock_advance,
      .mark_end = mock_mark_end,
      .eof = mock_eof
    }
  };
  assert(start_condition(&scanner, &input.lexer, IF_CONDITION));
  assert(!skip_branch(&scanner));
  input.source = "compiler(<6)\n";
  input.offset = 0;
  input.lexer.lookahead = 'c';
  assert(start_condition(&scanner, &input.lexer, IF_CONDITION));
  assert(skip_branch(&scanner));
  assert(push(&scanner, STRING, 1));
  scanner.stack[0].suspended = true;
  while (scanner.bytes < sizeof(bytes)) {
    input.offset = 0;
    input.lexer.lookahead = 'c';
    assert(start_condition(&scanner, &input.lexer, IF_CONDITION));
  }
  assert(!start_condition(&scanner, &input.lexer, IF_CONDITION));
  unsigned length =
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
  assert(length == sizeof(bytes));
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
  assert(restored.bytes == length && restored.levels == scanner.levels);
  assert(restored.depth == 1 && restored.stack[0].suspended);
  while (restored.levels > 2)
    assert(directive_end(&restored, &input.lexer, ENDIF_END));
  pop(&restored);
  assert(skip_branch(&restored));
  assert(directive_end(&restored, &input.lexer, ENDIF_END));
  assert(!skip_branch(&restored));
  assert(directive_end(&restored, &input.lexer, ELSE_END));
  assert(skip_branch(&restored));
  assert(directive_end(&restored, &input.lexer, ENDIF_END));
  assert(!restored.bytes && !restored.levels);
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, 2);
  assert(!restored.bytes && !restored.levels);
}

static void
a_line_break_keeps_its_trivia_within_the_recorded_indentation(void) {
  static char source[TREE_SITTER_SERIALIZATION_BUFFER_SIZE * 8 + 3];
  const bool valid[TOKEN_COUNT] = {[SAME_LINE] = true, [LINE_BREAK] = true};
  for (unsigned spare = 0; spare < 2; ++spare) {
    Scanner scanner = {0};
    char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
    assert(push(&scanner, MULTILINE_STRING, 0));
    scanner.stack[0].suspended = true;
    unsigned indent =
      (TREE_SITTER_SERIALIZATION_BUFFER_SIZE - scanner.bytes - spare) * 8;
    source[0] = '\n';
    memset(source + 1, ' ', indent);
    source[indent + 1] = 'a';
    source[indent + 2] = 0;
    Input input = {
      .source = source,
      .lexer = {
        .lookahead = '\n',
        .advance = mock_advance,
        .mark_end = mock_mark_end,
        .eof = mock_eof
      }
    };
    bool matched =
      tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, valid);
    assert(matched == (spare == 1));
    if (!matched) continue;
    assert(input.lexer.result_symbol == LINE_BREAK);
    assert(scanner.trivia == AFTER_SPACE);
    assert(
      tree_sitter_swift_external_scanner_serialize(&scanner, bytes) ==
      sizeof(bytes)
    );
  }
}

static void trivia_after_comments_and_slash_lookahead_round_trips(void) {
  for (Trivia trivia = AFTER_SPACE; trivia <= WHOLE_OPERATOR; ++trivia) {
    Scanner scanner = {0}, restored = {0};
    char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
    assert(push(&scanner, STRING, 2));
    scanner.stack[0].suspended = true;
    scanner.trivia = trivia;
    unsigned length =
      tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
    tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
    assert(restored.trivia == trivia && restored.depth == 1);
    assert(restored.stack[0].hashes == 2 && restored.stack[0].suspended);
  }
}

static void
invalid_snapshots_cannot_create_orphan_groups_or_exceed_capacity(void) {
  Scanner scanner = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE + 1];
  bytes[0] = GROUP;
  tree_sitter_swift_external_scanner_deserialize(&scanner, bytes, 1);
  assert(scanner.depth == 0);
  bytes[0] = REGEX | 16;
  bytes[1] = (char)128;
  tree_sitter_swift_external_scanner_deserialize(&scanner, bytes, 2);
  assert(scanner.depth == 0);
  bytes[0] = REGEX;
  memset(bytes + 1, GROUP, sizeof(bytes) - 2);
  bytes[sizeof(bytes) - 1] = 0;
  tree_sitter_swift_external_scanner_deserialize(
    &scanner,
    bytes,
    sizeof(bytes)
  );
  assert(scanner.depth == 0 && scanner.trivia == NO_TRIVIA);
}

static void a_word_is_read_past_the_character_that_ends_it(void) {
  Scanner scanner = {0};
  Input input = {
    .source = "word\xd7x",
    .lexer = {
      .lookahead = 'w',
      .advance = mock_advance,
      .mark_end = mock_mark_end,
      .eof = mock_eof
    }
  };
  const bool valid[TOKEN_COUNT] = {[RAW_IDENTIFIER_OPEN] = true};
  assert(
    !tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, valid)
  );
  assert(input.offset == 5);
}

static void string_lookahead_stops_before_braces_and_interpolation(void) {
  const bool valid[TOKEN_COUNT] = {
    [STRING_UNICODE_START] = true,
    [INTERPOLATION_START] = true
  };
  for (unsigned i = 0; i < 2; ++i) {
    Scanner scanner = {0};
    assert(push(&scanner, STRING, 1));
    Input input = {
      .source = i ? "\\#(x)" : "\\#u{41}",
      .lexer = {
        .lookahead = '\\',
        .advance = mock_advance,
        .mark_end = mock_mark_end,
        .eof = mock_eof
      }
    };
    assert(
      tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, valid)
    );
    assert(
      input.lexer.result_symbol ==
      (i ? INTERPOLATION_START : STRING_UNICODE_START)
    );
    assert(input.end == (i ? 2 : 3));
    assert(scanner.stack[0].suspended == (i != 0));
  }
}

static void block_comment_lookahead_keeps_the_next_operator_separated(void) {
  Scanner scanner = {0}, restored = {0};
  Input input = {
    .source = "*a/*b*/c*/+",
    .lexer = {
      .lookahead = '*',
      .advance = mock_advance,
      .mark_end = mock_mark_end,
      .eof = mock_eof
    },
  };
  const bool valid[TOKEN_COUNT] = {[BLOCK_COMMENT_START] = true};
  assert(scan_comment(&scanner, &input.lexer, valid));
  assert(input.end == 1 && input.lexer.lookahead == '+');
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  unsigned length =
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
  assert(restored.trivia == AFTER_SPACE);
}

int main(void) {
  block_comment_lookahead_keeps_the_next_operator_separated();
  string_lookahead_stops_before_braces_and_interpolation();
  a_location_setting_shares_the_literal_stack_budget();
  a_word_is_read_past_the_character_that_ends_it();
  invalid_snapshots_cannot_create_orphan_groups_or_exceed_capacity();
  nested_branches_restore_the_outer_match_and_share_the_byte_limit();
  restored_extended_regex_consumes_the_entire_closing_delimiter();
  full_state_round_trips_without_splitting_a_frame();
  a_line_break_keeps_its_trivia_within_the_recorded_indentation();
  trivia_after_comments_and_slash_lookahead_round_trips();
  return 0;
}
