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

static Input input_for(const char *source) {
  Input input = {
    .source = source,
    .lexer = {
      .lookahead = (unsigned char)source[0],
      .advance = mock_advance,
      .mark_end = mock_mark_end,
      .eof = mock_eof
    }
  };
  return input;
}

static void misplaced_multiline_close_survives_a_round_trip(void) {
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  assert(push(&scanner, MULTILINE_STRING, 1));
  Input input = input_for("\"\"\"#;");
  const bool valid[TOKEN_COUNT] = {[STRING_CLOSE] = true};
  assert(
    tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, valid)
  );
  assert(input.lexer.result_symbol == UNEXPECTED && input.end == 0);
  unsigned length =
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
  assert(length == frame_size(MULTILINE_STRING, 1));
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
  input = input_for(input.source);
  assert(
    tree_sitter_swift_external_scanner_scan(&restored, &input.lexer, valid)
  );
  assert(input.lexer.result_symbol == STRING_CLOSE && input.end == 4);
  assert(restored.depth == 0 && restored.bytes == 0);
}

static void regex_count_keeps_its_opening_token_without_an_operand(void) {
  Scanner scanner = {0};
  assert(push(&scanner, REGEX, 1));
  const bool valid[TOKEN_COUNT] = {[REGEX_LITERAL_CHARACTER] = true};
  Input input = input_for("{1}/#");
  assert(
    tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, valid)
  );
  assert(input.lexer.result_symbol == REGEX_COUNT_OPEN && input.end == 1);
  input = input_for("{x}/#");
  assert(
    tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, valid)
  );
  assert(
    input.lexer.result_symbol == REGEX_LITERAL_CHARACTER && input.end == 1
  );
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
  Input input = input_for("/##;");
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

static void bare_regex_preserves_operator_spacing_at_the_state_limit(void) {
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  while (scanner.bytes < sizeof(bytes) - 1) {
    assert(push(&scanner, STRING, 0));
    scanner.stack[scanner.depth - 1].suspended = true;
  }
  Input input = input_for("/a*/+ b");
  const bool opening[TOKEN_COUNT] = {
    [REGEX_OPEN] = true,
    [CONTINUATION] = true
  };
  assert(
    tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, opening)
  );
  assert(input.lexer.result_symbol == REGEX_OPEN && input.end == 1);
  unsigned length =
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
  assert(length == sizeof(bytes));
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
  input.offset = 3;
  input.lexer.lookahead = input.source[input.offset];
  const bool closing[TOKEN_COUNT] = {[REGEX_CLOSE] = true};
  assert(
    tree_sitter_swift_external_scanner_scan(&restored, &input.lexer, closing)
  );
  assert(input.lexer.result_symbol == REGEX_CLOSE && input.end == 4);
  assert(restored.trivia == AFTER_SPACE);
  assert(
    tree_sitter_swift_external_scanner_serialize(&restored, bytes) ==
    sizeof(bytes)
  );
}

static void capture_names_round_trip_at_the_shared_byte_limit(void) {
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  assert(push(&scanner, REGEX, 0));
  assert(push(&scanner, GROUP, 0));
  char source[TREE_SITTER_SERIALIZATION_BUFFER_SIZE] = "x>";
  Input input = input_for(source);
  assert(scan_capture_name(&scanner, &input.lexer));
  const unsigned length = sizeof(bytes) - scanner.bytes - 1;
  memset(source, 'x', length);
  source[length] = '>';
  input = input_for(source);
  assert(scan_capture_name(&scanner, &input.lexer));
  assert(input.end == length && scanner.bytes == sizeof(bytes));
  assert(
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes) ==
    sizeof(bytes)
  );
  tree_sitter_swift_external_scanner_deserialize(
    &restored,
    bytes,
    sizeof(bytes) - 1
  );
  assert(!restored.depth && !restored.capture_bytes);
  tree_sitter_swift_external_scanner_deserialize(
    &restored,
    bytes,
    sizeof(bytes)
  );
  assert(restored.bytes == sizeof(bytes));
  input = input_for(source);
  assert(scan_capture_name(&restored, &input.lexer));
  assert(restored.captures[0] == CAPTURE_NAMES);
  source[length] = ')';
  input = input_for(source);
  assert(condition_open(&restored, &input.lexer) == REGEX_NAMED_CONDITION_OPEN);
  assert(push(&restored, GROUP, 0));
  assert(restored.captures[0] == PARTIAL_CAPTURE_NAMES);
  source[1] = ')';
  input = input_for(source);
  assert(condition_open(&restored, &input.lexer) == REGEX_NAMED_CONDITION_OPEN);
  pop(&restored);
  pop(&restored);
  pop(&restored);
  assert(!restored.bytes && !restored.capture_bytes);
}

static void full_state_round_trips_without_splitting_a_frame(void) {
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  assert(push(&scanner, MULTILINE_REGEX, UINT32_MAX));
  scanner.stack[0].explicit_capture = true;
  scanner.stack[0].no_interpolation_end = true;
  while (scanner.bytes < sizeof(bytes)) assert(push(&scanner, GROUP, 0));
  unsigned depth = scanner.depth;
  assert(!push(&scanner, GROUP, 0));
  assert(scanner.depth == depth);
  Input comment = input_for("* comment */+");
  const bool valid[TOKEN_COUNT] = {[BLOCK_COMMENT_START] = true};
  assert(!scan_comment(&scanner, &comment.lexer, valid));
  assert(scanner.trivia == NO_TRIVIA);
  unsigned length =
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
  assert(length == sizeof(bytes));
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
  assert(restored.bytes == length && restored.depth == depth);
  assert(restored.stack[0].hashes == UINT32_MAX);
  assert(restored.stack[0].extended && restored.stack[0].explicit_capture);
  assert(restored.stack[0].no_interpolation_end);
  while (restored.depth > 1) pop(&restored);
  assert(restored.bytes == frame_size(MULTILINE_REGEX, UINT32_MAX));
  pop(&restored);
  assert(restored.bytes == 0);
}

static void unchecked_calls_round_trip_until_the_directive_ends(void) {
  const bool valid[TOKEN_COUNT] = {[DIRECTIVE_END] = true};
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  Input input = input_for(
    "swift(>=7) && foo(A) || A && B && C && D && E && compiler(<6) && bar(B)\n"
  );
  assert(start_condition(&scanner, &input.lexer, IF_CONDITION));
  assert(scanner.unchecked_bytes == 2);
  assert(scanner.unchecked[0] == 2 && scanner.unchecked[1] == 1);
  scanner.operand = 8;
  unsigned last =
    (sizeof(bytes) - scanner.bytes + scanner.unchecked_bytes) * 8 - 1;
  assert(mark_unchecked(&scanner, last));
  assert(!mark_unchecked(&scanner, last + 1));
  unsigned length =
    tree_sitter_swift_external_scanner_serialize(&scanner, bytes);
  assert(length == sizeof(bytes));
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length);
  assert(restored.bytes == length && restored.operand == 8);
  assert(restored.unchecked_bytes == scanner.unchecked_bytes);
  assert(
    !memcmp(restored.unchecked, scanner.unchecked, scanner.unchecked_bytes)
  );
  assert(directive_end(&restored, &input.lexer, valid, DIRECTIVE_END));
  assert(!restored.unchecked_bytes && !restored.operand && restored.bytes == 3);
  tree_sitter_swift_external_scanner_deserialize(&restored, bytes, length - 1);
  assert(!restored.bytes && !restored.levels);
}

static void
nested_branches_restore_the_outer_match_and_share_the_byte_limit(void) {
  const bool valid[TOKEN_COUNT] = {[ELSE_END] = true, [ENDIF_END] = true};
  Scanner scanner = {0}, restored = {0};
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  Input input = input_for("swift(>=6)\n");
  assert(start_condition(&scanner, &input.lexer, IF_CONDITION));
  assert(!skip_branch(&scanner));
  input = input_for("compiler(<6)\n");
  assert(start_condition(&scanner, &input.lexer, IF_CONDITION));
  assert(skip_branch(&scanner));
  assert(push(&scanner, STRING, 1));
  scanner.stack[0].suspended = true;
  while (scanner.bytes < sizeof(bytes)) {
    input = input_for(input.source);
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
    assert(directive_end(&restored, &input.lexer, valid, ENDIF_END));
  pop(&restored);
  assert(skip_branch(&restored));
  assert(directive_end(&restored, &input.lexer, valid, ENDIF_END));
  assert(!skip_branch(&restored));
  assert(directive_end(&restored, &input.lexer, valid, ELSE_END));
  assert(skip_branch(&restored));
  assert(directive_end(&restored, &input.lexer, valid, ENDIF_END));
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
    Input input = input_for(source);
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
  Input input = input_for("word\xd7x");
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
    Input input = input_for(i ? "\\#(x)" : "\\#u{41}");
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

static void invalid_separators_leave_the_next_token_for_recovery(void) {
  Scanner scanner = {0};
  const bool location[TOKEN_COUNT] = {[AFTER_LOCATION] = true};
  const bool binding[TOKEN_COUNT] = {[AFTER_BINDING_COMMA] = true};
  Input input = input_for(" /* gap */ f()");
  assert(
    tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, location)
  );
  assert(input.lexer.result_symbol == UNEXPECTED && input.end == 0);
  input = input_for(" y = b");
  assert(
    tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, binding)
  );
  assert(input.lexer.result_symbol == UNEXPECTED && input.end == 0);
}

static void a_code_block_opens_without_reading_past_its_first_line(void) {
  Scanner scanner = {0};
  Input input = input_for("\n// a\nb");
  const bool valid[TOKEN_COUNT] = {
    [CONTINUATION] = true,
    [LINE_BREAK] = true,
    [DIAGNOSTIC_POUND] = true,
    [STRING_OPEN] = true
  };
  assert(
    tree_sitter_swift_external_scanner_scan(&scanner, &input.lexer, valid)
  );
  assert(input.lexer.result_symbol == CONTINUATION);
  assert(input.end == 1 && input.offset == 1);
}

static void block_comment_lookahead_keeps_the_next_operator_separated(void) {
  Scanner scanner = {0}, restored = {0};
  Input input = input_for("*a/*b*/c*/+");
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
  misplaced_multiline_close_survives_a_round_trip();
  regex_count_keeps_its_opening_token_without_an_operand();
  invalid_separators_leave_the_next_token_for_recovery();
  a_code_block_opens_without_reading_past_its_first_line();
  block_comment_lookahead_keeps_the_next_operator_separated();
  string_lookahead_stops_before_braces_and_interpolation();
  a_word_is_read_past_the_character_that_ends_it();
  invalid_snapshots_cannot_create_orphan_groups_or_exceed_capacity();
  nested_branches_restore_the_outer_match_and_share_the_byte_limit();
  unchecked_calls_round_trip_until_the_directive_ends();
  restored_extended_regex_consumes_the_entire_closing_delimiter();
  bare_regex_preserves_operator_spacing_at_the_state_limit();
  capture_names_round_trip_at_the_shared_byte_limit();
  full_state_round_trips_without_splitting_a_frame();
  a_line_break_keeps_its_trivia_within_the_recorded_indentation();
  trivia_after_comments_and_slash_lookahead_round_trips();
  return 0;
}
