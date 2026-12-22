#include "tree_sitter/parser.h"
#include "tree_sitter/alloc.h"
#include "tokens.h"

#include <stdint.h>
#include <string.h>

typedef enum {
  STRING = 1,
  MULTILINE_STRING,
  REGEX,
  MULTILINE_REGEX,
  GROUP,
  MULTILINE_GROUP
} Kind;
typedef struct {
  uint32_t hashes;
  uint16_t indent_offset;
  uint16_t indent_length;
  uint8_t kind;
  bool suspended;
  bool ends_in_star;
  bool extended;
  bool explicit_capture;
  bool single_line;
  bool no_interpolation_end;
  bool indent_only;
  bool indent_known;
} Literal;
typedef enum {
  NO_TRIVIA,
  AFTER_SPACE,
  AFTER_NEWLINE,
  BEFORE_REGEX,
  BEFORE_REGEX_ENDING_IN_STAR,
  BEFORE_GENERICS,
  WHOLE_OPERATOR,
  AFTER_REGEX_CONTROL,
  AFTER_REGEX_BACKSLASH
} Trivia;

/* A regex cannot contain another literal. Its names follow the entire stack. */
enum { CAPTURE_NAMES = 7, PARTIAL_CAPTURE_NAMES = 15 };

typedef struct {
  uint16_t depth;
  uint16_t bytes;
  uint16_t indent_used;
  Trivia trivia;
  uint16_t levels;
  uint8_t branches[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  uint16_t operand;
  uint16_t unchecked_bytes;
  uint8_t unchecked[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  uint8_t indents[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  uint16_t capture_bytes;
  char captures[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  Literal stack[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
} Scanner;

static unsigned indent_bytes(unsigned length) {
  return (length + 7) / 8;
}

static unsigned frame_size(Kind kind, uint32_t hashes) {
  unsigned size = kind == MULTILINE_STRING ? 3 : 1;
  while (hashes) {
    ++size;
    hashes >>= 7;
  }
  return size;
}

static bool push(Scanner *s, Kind kind, uint32_t hashes) {
  unsigned size = frame_size(kind, hashes);
  if (s->bytes + size > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) {
    unsigned other = s->bytes - s->capture_bytes;
    if (
      (kind != GROUP && kind != MULTILINE_GROUP) ||
      other + size >= TREE_SITTER_SERIALIZATION_BUFFER_SIZE
    )
      return false;
    /* Keep complete names that still fit alongside the new group. */
    s->capture_bytes =
      (uint16_t)(TREE_SITTER_SERIALIZATION_BUFFER_SIZE - other - size);
    while (s->capture_bytes > 1 && s->captures[s->capture_bytes - 1])
      --s->capture_bytes;
    s->captures[0] = PARTIAL_CAPTURE_NAMES;
    s->bytes = (uint16_t)(other + s->capture_bytes);
  }
  s->stack[s->depth++] = (Literal){
    .hashes = hashes,
    .kind = (uint8_t)kind,
    .extended = kind == MULTILINE_REGEX,
    .indent_offset = s->indent_used
  };
  s->bytes += (uint16_t)size;
  return true;
}

static void pop(Scanner *s) {
  Literal *f = &s->stack[--s->depth];
  if (f->kind == REGEX || f->kind == MULTILINE_REGEX) {
    s->bytes -= s->capture_bytes;
    s->capture_bytes = 0;
  }
  s->bytes -= (uint16_t)(frame_size((Kind)f->kind, f->hashes) +
    indent_bytes(f->indent_length));
  s->indent_used -= (uint16_t)indent_bytes(f->indent_length);
}

void *tree_sitter_swift_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}

void tree_sitter_swift_external_scanner_destroy(void *payload) {
  ts_free(payload);
}

static void write_u16(char *bytes, uint16_t value) {
  bytes[0] = (char)(value & 255);
  bytes[1] = (char)(value >> 8);
}

static uint16_t read_u16(const char *bytes) {
  return (uint8_t)bytes[0] | ((uint16_t)(uint8_t)bytes[1] << 8);
}

static unsigned write_varint(char *bytes, uint32_t value) {
  unsigned length = 0;
  while (value) {
    uint8_t digit = value & 127;
    value >>= 7;
    bytes[length++] = (char)(digit | (value ? 128 : 0));
  }
  return length;
}

unsigned
tree_sitter_swift_external_scanner_serialize(void *payload, char *buffer) {
  Scanner *s = payload;
  unsigned pos = 0;
  if (s->levels) {
    buffer[pos++] =
      (char)(7 | ((s->levels >> 8) << 3) | (s->unchecked_bytes ? 128 : 0));
    buffer[pos++] = (char)(s->levels & 255);
    memcpy(buffer + pos, s->branches, s->levels);
    pos += s->levels;
    if (s->unchecked_bytes) {
      write_u16(buffer + pos, s->operand);
      write_u16(buffer + pos + 2, s->unchecked_bytes);
      pos += 4;
      memcpy(buffer + pos, s->unchecked, s->unchecked_bytes);
      pos += s->unchecked_bytes;
    }
  }
  for (unsigned i = 0; i < s->depth; ++i) {
    Literal f = s->stack[i];
    buffer[pos++] = (char)(f.kind |
      ((f.kind == REGEX                ? f.ends_in_star
           : f.kind >= MULTILINE_REGEX ? f.single_line
                                       : f.suspended)
          ? 8
          : 0) |
      (f.hashes ? 16 : 0) |
      (f.extended ? 32 : 0) |
      ((f.kind >= REGEX ? f.explicit_capture : f.indent_only) ? 64 : 0) |
      (f.no_interpolation_end ? 128 : 0));
    pos += write_varint(buffer + pos, f.hashes);
    if (f.kind == MULTILINE_STRING) {
      uint16_t length = f.indent_known ? f.indent_length : UINT16_MAX;
      write_u16(buffer + pos, length);
      pos += 2;
      unsigned bytes = indent_bytes(f.indent_length);
      memcpy(buffer + pos, s->indents + f.indent_offset, bytes);
      pos += bytes;
    }
  }
  if (s->trivia != NO_TRIVIA) buffer[pos++] = (char)(s->trivia << 3);
  if (s->capture_bytes) {
    memcpy(buffer + pos, s->captures, s->capture_bytes);
    pos += s->capture_bytes;
  }
  return pos;
}

static void reset(Scanner *s) {
  s->bytes = s->depth = s->indent_used = s->levels = 0;
  s->capture_bytes = 0;
  s->operand = s->unchecked_bytes = 0;
  s->trivia = NO_TRIVIA;
}

static bool restore(Scanner *s, const char *buffer, unsigned length) {
  if (length > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) return false;
  unsigned pos = 0;
  if (pos < length && (buffer[pos] & 7) == 7) {
    if (length - pos < 2) return false;
    bool unchecked = (buffer[pos] & 128) != 0;
    unsigned count =
      ((buffer[pos] & 120U) >> 3) * 256U + (uint8_t)buffer[pos + 1];
    pos += 2;
    if (!count || count > length - pos) return false;
    memcpy(s->branches, buffer + pos, count);
    s->levels = (uint16_t)count;
    pos += count;
    if (unchecked) {
      if (length - pos < 4) return false;
      s->operand = read_u16(buffer + pos);
      unsigned size = read_u16(buffer + pos + 2);
      pos += 4;
      if (size > length - pos || s->operand / 8 >= size) return false;
      memcpy(s->unchecked, buffer + pos, size);
      s->unchecked_bytes = (uint16_t)size;
      pos += size;
    }
    s->bytes = (uint16_t)pos;
  }
  while (pos < length) {
    uint8_t flags = (uint8_t)buffer[pos++];
    if (flags == CAPTURE_NAMES || flags == PARTIAL_CAPTURE_NAMES) {
      if (
        !s->depth ||
        s->stack[s->depth - 1].kind < REGEX ||
        (pos == length ? flags == CAPTURE_NAMES : buffer[length - 1] != 0)
      )
        return false;
      s->capture_bytes = (uint16_t)(length - pos + 1);
      memcpy(s->captures, buffer + pos - 1, s->capture_bytes);
      s->bytes += s->capture_bytes;
      return true;
    }
    Kind kind = (Kind)(flags & 7);
    if (!kind) {
      s->trivia = (Trivia)(flags >> 3);
      if (
        (s->trivia == AFTER_REGEX_CONTROL ||
          s->trivia == AFTER_REGEX_BACKSLASH) &&
        pos < length &&
        (buffer[pos] == CAPTURE_NAMES || buffer[pos] == PARTIAL_CAPTURE_NAMES)
      )
        continue;
      return pos == length && s->trivia <= AFTER_REGEX_BACKSLASH;
    }
    if (kind > MULTILINE_GROUP) return false;
    if (kind == GROUP || kind == MULTILINE_GROUP) {
      if (!s->depth || s->stack[s->depth - 1].kind < REGEX) return false;
    }
    uint32_t hashes = 0;
    if (flags & 16) {
      for (unsigned shift = 0;; shift += 7) {
        if (pos == length) return false;
        uint8_t digit = (uint8_t)buffer[pos++];
        if (!digit || (shift == 28 && digit > 15)) return false;
        hashes |= (uint32_t)(digit & 127) << shift;
        if (!(digit & 128)) break;
      }
    }
    if (!push(s, kind, hashes)) return false;
    Literal *f = &s->stack[s->depth - 1];
    if (kind == REGEX) f->ends_in_star = (flags & 8) != 0;
    else if (kind >= MULTILINE_REGEX) f->single_line = (flags & 8) != 0;
    else f->suspended = (flags & 8) != 0;
    f->extended = (flags & 32) != 0;
    if (kind >= REGEX) f->explicit_capture = (flags & 64) != 0;
    else f->indent_only = (flags & 64) != 0;
    f->no_interpolation_end = (flags & 128) != 0;
    if (f->kind == MULTILINE_STRING) {
      if (length - pos < 2) return false;
      uint16_t count = read_u16(buffer + pos);
      pos += 2;
      if (count == UINT16_MAX) continue;
      unsigned bytes = indent_bytes(count);
      if (
        bytes > length - pos ||
        bytes + s->bytes > TREE_SITTER_SERIALIZATION_BUFFER_SIZE
      )
        return false;
      memcpy(s->indents + f->indent_offset, buffer + pos, bytes);
      pos += bytes;
      f->indent_length = count;
      f->indent_known = true;
      s->indent_used += (uint16_t)bytes;
      s->bytes += (uint16_t)bytes;
    }
  }
  return true;
}

void tree_sitter_swift_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  Scanner *s = payload;
  reset(s);
  if (length && !restore(s, buffer, length)) reset(s);
}

static void advance(TSLexer *l) {
  l->advance(l, false);
}
static int32_t take_scalar(TSLexer *lexer) {
  int32_t first = lexer->lookahead;
  lexer->advance(lexer, false);
  if (first < 0xd800 || first > 0xdfff) return first;
  int32_t low = lexer->lookahead;
  if (first > 0xdbff || low < 0xdc00 || low > 0xdfff) return -1;
  lexer->advance(lexer, false);
  return 0x10000 + ((first - 0xd800) << 10) + (low - 0xdc00);
}

static bool emit(TSLexer *l, enum Token t) {
  l->result_symbol = t;
  return true;
}

static bool finish(TSLexer *l, enum Token t) {
  l->mark_end(l);
  return emit(l, t);
}
static bool take(TSLexer *l, int32_t c) {
  if (l->lookahead != c) return false;
  advance(l);
  return true;
}
static bool eol(int32_t c) {
  return c == '\r' || c == '\n';
}
static bool blank(int32_t c) {
  return c == ' ' || c == '\t';
}
static bool operator_space(int32_t c) {
  return eol(c) || blank(c) || c == 0 || c == 0xA0;
}
static bool space(int32_t c) {
  return operator_space(c) || c == '\v' || c == '\f';
}
static bool between(int32_t c, int32_t lo, int32_t hi) {
  return lo <= c && c <= hi;
}
static bool one_of(int32_t c, const char *characters) {
  return c > 0 && c < 128 && strchr(characters, (int)c);
}
static bool ascii_op(int32_t c) {
  return one_of(c, "/=-+!*%<>&|^~?");
}
static bool op_head(int32_t c) {
  return ascii_op(c) ||
    between(c, 0xA1, 0xA7) ||
    c == 0xA9 ||
    c == 0xAB ||
    c == 0xAC ||
    c == 0xAE ||
    c == 0xB0 ||
    c == 0xB1 ||
    c == 0xB6 ||
    c == 0xBB ||
    c == 0xBF ||
    c == 0xD7 ||
    c == 0xF7 ||
    between(c, 0x2016, 0x2017) ||
    between(c, 0x2020, 0x2027) ||
    between(c, 0x2030, 0x203E) ||
    between(c, 0x2041, 0x2053) ||
    between(c, 0x2055, 0x205E) ||
    between(c, 0x2190, 0x23FF) ||
    between(c, 0x2500, 0x2775) ||
    between(c, 0x2794, 0x2BFF) ||
    between(c, 0x2E00, 0x2E7F) ||
    between(c, 0x3001, 0x3003) ||
    between(c, 0x3008, 0x3020) ||
    c == 0x3030;
}
static bool op_name_head(int32_t c) {
  return op_head(c) || between(c, 0x3021, 0x302F);
}
static bool op_tail(int32_t c) {
  return op_name_head(c) ||
    between(c, 0x300, 0x36F) ||
    between(c, 0x1DC0, 0x1DFF) ||
    between(c, 0x20D0, 0x20FF) ||
    between(c, 0xFE00, 0xFE0F) ||
    between(c, 0xFE20, 0xFE2F) ||
    between(c, 0xE0100, 0xE01EF);
}
#define COUNT_OF(array) (sizeof(array) / sizeof((array)[0]))

static bool in_ranges(int32_t c, const CodePointRange *ranges, size_t count) {
  if (c < ranges[0].lo || c > ranges[count - 1].hi) return false;
  size_t low = 0;
  while (low < count) {
    size_t mid = low + (count - low) / 2;
    if (c < ranges[mid].lo) count = mid;
    else if (c > ranges[mid].hi) low = mid + 1;
    else return true;
  }
  return false;
}

static bool unicode_space(int32_t c) {
  return c == 0 || in_ranges(c, whitespace_ranges, COUNT_OF(whitespace_ranges));
}

static bool pattern_space(int32_t c) {
  return in_ranges(
    c,
    pattern_whitespace_ranges,
    COUNT_OF(pattern_whitespace_ranges)
  );
}

static bool word_continuation(int32_t c);

static bool raw_identifier(TSLexer *l, const bool *valid) {
  l->mark_end(l);
  bool dollar = take(l, '$');
  bool nonspace = dollar;
  bool keyword = valid[QUOTED_KEYWORD_OPEN] && !dollar;
  bool projected = dollar && l->lookahead != '`';
  bool only_operator =
    !dollar && (op_name_head(l->lookahead) || l->lookahead == '.');
  while (l->lookahead != '`') {
    if (l->eof(l)) return false;
    int32_t c = take_scalar(l);
    if (c < 0x20 || c == 0x7f || c == '\\') return false;
    if (c != ' ' && unicode_space(c)) return false;
    nonspace |= !pattern_space(c);
    keyword &= word_continuation(c);
    only_operator &= op_tail(c) || c == '.';
  }
  advance(l);
  bool call = valid[CONDITION_PREFIX] && l->lookahead == '(';
  if (keyword && nonspace && (call || !valid[RAW_IDENTIFIER_OPEN]))
    return emit(l, QUOTED_KEYWORD_OPEN);
  if (call) return false;
  enum Token t = projected ? RAW_PROJECTION_OPEN : RAW_IDENTIFIER_OPEN;
  return valid[t] && nonspace && !only_operator && emit(l, t);
}

static bool right_space(TSLexer *l) {
  int32_t c = l->lookahead;
  return operator_space(c) ||
    c == ')' ||
    c == ']' ||
    c == '}' ||
    c == ',' ||
    c == ';' ||
    c == ':';
}

static bool scan_indentation(Scanner *s, TSLexer *l, bool has_lf);

static bool take_newline(TSLexer *l) {
  take(l, '\r');
  return take(l, '\n');
}

static bool block_comment_body(Scanner *s, TSLexer *l, bool *newline) {
  uint32_t depth = 1;
  while (depth && !l->eof(l)) {
    if (eol(l->lookahead)) {
      *newline = true;
      bool has_lf = take_newline(l);
      if (!scan_indentation(s, l, has_lf)) return false;
    } else if (take(l, '/')) {
      if (take(l, '*')) ++depth;
    } else if (take(l, '*')) {
      if (take(l, '/')) --depth;
    } else if (take_scalar(l) < 0) return false;
  }
  return !depth;
}

static bool exponent_marker(int32_t c, const bool *valid, enum Token *token) {
  switch (c) {
    case 'e':
      *token = LOWER_E;
      break;
    case 'E':
      *token = UPPER_E;
      break;
    case 'p':
      *token = LOWER_P;
      break;
    case 'P':
      *token = UPPER_P;
      break;
    default:
      return false;
  }
  return valid[*token];
}

static bool same_line(const bool *valid) {
  return valid[SAME_LINE] || valid[IF_CONDITION] || valid[ELSEIF_CONDITION];
}

static bool before_body(const bool *valid) {
  return valid[BEFORE_BODY] || valid[BEFORE_SWITCH_BODY];
}

static bool needs_left_space(int32_t c, const bool *valid) {
  enum Token marker;
  return op_head(c) ||
    c == '.' ||
    (c == '(' && valid[ATTACHED]) ||
    (c == 'o' && valid[INTEGER_OF]) ||
    same_line(valid) ||
    exponent_marker(c, valid, &marker);
}

static bool recovering(const bool *valid) {
  return valid[SOURCE_START] && valid[STRING_OPEN];
}

static bool set_trivia(Scanner *s, Trivia trivia) {
  if (trivia != NO_TRIVIA && s->bytes == TREE_SITTER_SERIALIZATION_BUFFER_SIZE)
    return false;
  s->trivia = trivia;
  return true;
}

static bool scan_comment(Scanner *s, TSLexer *l, const bool *valid) {
  if (take(l, '/')) {
    return valid[LINE_COMMENT_START] && finish(l, LINE_COMMENT_START);
  }
  if (!valid[BLOCK_COMMENT_START] || !take(l, '*')) return false;
  l->mark_end(l);
  bool newline = false;
  if (!block_comment_body(s, l, &newline)) return false;
  Trivia next = NO_TRIVIA;
  if (newline && !l->eof(l) && !eol(l->lookahead)) next = AFTER_NEWLINE;
  else if (needs_left_space(l->lookahead, valid)) next = AFTER_SPACE;
  return set_trivia(s, next) && emit(l, BLOCK_COMMENT_START);
}

static bool block_piece(TSLexer *l) {
  bool text = false;
  while (!l->eof(l)) {
    int32_t c = l->lookahead;
    if (c == '/' || c == '*') l->mark_end(l);
    if (take_scalar(l) < 0) return false;
    if ((c == '/' && take(l, '*')) || (c == '*' && take(l, '/'))) {
      if (text) return emit(l, BLOCK_TEXT);
      return finish(l, c == '/' ? NESTED_BLOCK_START : BLOCK_END);
    }
    text = true;
  }
  return false;
}

static bool comment_start(TSLexer *l) {
  return l->lookahead == '/' || l->lookahead == '*';
}

static bool operator_ends(TSLexer *l) {
  return !op_tail(l->lookahead) || (take(l, '/') && comment_start(l));
}

static bool unprintable(int32_t c, bool multiline) {
  return (c > 0 && c < 0x20 && !(multiline && c == '\t')) || c == 0x7f;
}

static Trivia bare_regex(TSLexer *l) {
  if (l->lookahead == ' ' || comment_start(l)) return NO_TRIVIA;
  bool trailing_space = false, operator_run = true;
  unsigned groups = 0, classes = 0;
  int32_t previous = 0;
  while (!l->eof(l) && !unprintable(l->lookahead, false)) {
    int32_t c = take_scalar(l);
    if (c < 0) return NO_TRIVIA;
    if (c == '/') {
      if (
        trailing_space || comment_start(l) || (operator_run && previous == '*')
      )
        return NO_TRIVIA;
      return previous == '*' ? BEFORE_REGEX_ENDING_IN_STAR : BEFORE_REGEX;
    }
    operator_run = operator_run && op_tail(c);
    trailing_space = c == ' ' && previous != '\\';
    if (c == '\\') {
      if (l->eof(l) || unprintable(l->lookahead, false)) return NO_TRIVIA;
      c = take_scalar(l);
      if (c < 0) return NO_TRIVIA;
    } else if (c == '[') ++classes;
    else if (c == ']') classes -= classes > 0;
    else if (!classes && c == '(') ++groups;
    else if (!classes && c == ')' && !groups--) return NO_TRIVIA;
    previous = c;
  }
  return NO_TRIVIA;
}

static bool take_hashes(TSLexer *l, uint32_t count) {
  while (count--)
    if (!take(l, '#')) return false;
  return true;
}

static bool regex_closes(TSLexer *l, uint32_t hashes) {
  if (take(l, '/')) return take_hashes(l, hashes);
  if (take(l, '\\')) {
    if (one_of(l->lookahead, "/\\")) advance(l);
  } else advance(l);
  return false;
}

static bool branch_terminator(TSLexer *l);

static unsigned
extended_regex(Scanner *s, TSLexer *l, uint32_t hashes, bool *boundary) {
  if (boundary) l->mark_end(l);
  while (blank(l->lookahead)) advance(l);
  Kind kind = eol(l->lookahead) ? MULTILINE_REGEX : REGEX;
  bool indent = true;
  while (!l->eof(l) && (kind == MULTILINE_REGEX || !eol(l->lookahead))) {
    bool mark = boundary && !*boundary && !space(l->lookahead);
    if (mark && take(l, '#')) {
      *boundary = branch_terminator(l);
      indent = false;
    } else if (take(l, '/')) {
      if (take_hashes(l, hashes))
        return kind == REGEX || indent ? (unsigned)kind : 0;
      indent = false;
    } else if (eol(l->lookahead)) {
      bool has_lf = take_newline(l);
      if (!scan_indentation(s, l, has_lf)) return 0;
      indent = true;
    } else {
      bool escape = take(l, '\\');
      if (l->eof(l) || (escape && eol(l->lookahead))) continue;
      if (unprintable(l->lookahead, kind == MULTILINE_REGEX)) return 0;
      if (escape || !blank(l->lookahead)) indent = false;
      if (take_scalar(l) < 0) return 0;
    }
    if (mark && !*boundary) l->mark_end(l);
  }
  return 0;
}

static bool
open_string(Scanner *s, TSLexer *l, uint32_t hashes, enum Token token) {
  advance(l);
  l->mark_end(l);
  Kind kind = STRING;
  if (take(l, '"') && take(l, '"')) {
    if (eol(l->lookahead)) {
      l->mark_end(l);
      kind = MULTILINE_STRING;
    } else if (!hashes) return false;
  }
  return push(s, kind, hashes) && emit(l, token);
}

static void set_indent(Scanner *s, Literal *f, unsigned length) {
  unsigned bytes = indent_bytes(length);
  if (length % 8)
    s->indents[f->indent_offset + bytes - 1] &=
      (uint8_t)((1U << (length % 8)) - 1);
  s->bytes = (uint16_t)(s->bytes - indent_bytes(f->indent_length) + bytes);
  s->indent_used = (uint16_t)(f->indent_offset + bytes);
  f->indent_known = true;
  f->indent_length = (uint16_t)length;
}

static void merge_indent(Scanner *s, const Literal *inner) {
  if (!inner->indent_known) return;
  for (unsigned i = s->depth; i > 0;) {
    Literal *outer = &s->stack[--i];
    if (outer->kind != MULTILINE_STRING) continue;
    /* The popped prefix already occupies the empty outer slot. */
    unsigned common = outer->indent_known ? 0 : inner->indent_length;
    while (common < outer->indent_length && common < inner->indent_length) {
      unsigned byte = common / 8;
      uint8_t diff = s->indents[outer->indent_offset + byte] ^
        s->indents[inner->indent_offset + byte];
      if (diff & (1U << (common % 8))) break;
      ++common;
    }
    set_indent(s, outer, common);
    break;
  }
}

static bool scan_indentation(Scanner *s, TSLexer *l, bool has_lf) {
  if (!s || !s->depth) return true;
  Literal *f = &s->stack[s->depth - 1];
  if (f->kind != MULTILINE_STRING) return false;
  unsigned length = 0, common = f->indent_length;
  uint8_t *prefix = s->indents + f->indent_offset;
  while (blank(l->lookahead)) {
    unsigned byte = length / 8;
    uint8_t mask = (uint8_t)(1U << (length % 8));
    bool tab = l->lookahead == '\t';
    if (has_lf && !f->indent_known) {
      if (s->bytes + byte >= TREE_SITTER_SERIALIZATION_BUFFER_SIZE)
        return false;
      if (!(length % 8)) prefix[byte] = 0;
      if (tab) prefix[byte] |= mask;
    } else if (length < common && !!(prefix[byte] & mask) != tab) {
      common = length;
    }
    if (length <= TREE_SITTER_SERIALIZATION_BUFFER_SIZE * 8) ++length;
    advance(l);
  }
  if (!length && eol(l->lookahead)) return true;
  if (!f->indent_known || length < common) common = length;
  f->indent_only = common == length;
  if (has_lf) set_indent(s, f, common);
  return true;
}

static unsigned digit_value(int32_t c) {
  if (between(c, '0', '9')) return (unsigned)(c - '0');
  if (between(c, 'a', 'f')) return (unsigned)(c - 'a') + 10;
  if (between(c, 'A', 'F')) return (unsigned)(c - 'A') + 10;
  return 16;
}

static bool
scalar_digits(TSLexer *l, unsigned base, unsigned min, unsigned max) {
  unsigned count = 0;
  uint32_t value = 0;
  for (
    unsigned digit; count < max && (digit = digit_value(l->lookahead)) < base;
    ++count
  ) {
    if (value > (0x10ffffU - digit) / base) return false;
    value = value * base + digit;
    advance(l);
  }
  return count >= min && !(value >= 0xd800 && value <= 0xdfff);
}

static bool exponent_digits(TSLexer *l) {
  if (!take(l, '+')) take(l, '-');
  return digit_value(l->lookahead) < 10;
}

static bool hex_fraction(TSLexer *l) {
  if (digit_value(l->lookahead) < 10) return true;
  if (digit_value(l->lookahead) >= 16) return false;
  do advance(l);
  while (digit_value(l->lookahead) < 16 || l->lookahead == '_');
  return (take(l, 'p') || take(l, 'P')) && exponent_digits(l);
}

static void end_line_strings(Scanner *s) {
  while (s->depth && s->stack[s->depth - 1].kind == STRING) pop(s);
}

static bool string_text(int32_t c, bool multiline) {
  return (multiline && eol(c)) || !unprintable(c, multiline);
}

static bool escaped_character(TSLexer *l) {
  if (take(l, 'u'))
    return take(l, '{') && scalar_digits(l, 16, 1, 8) && take(l, '}');
  if (!one_of(l->lookahead, "0nrt\"'\\")) return false;
  advance(l);
  return true;
}

static bool scan_string(Scanner *s, TSLexer *l, Literal *f, const bool *valid) {
  if (l->eof(l)) return false;
  bool multiline = f->kind == MULTILINE_STRING;
  bool content = false;
  while (!l->eof(l)) {
    if (take(l, '"')) {
      bool delimiter = !multiline || (take(l, '"') && take(l, '"'));
      if (multiline && delimiter && f->hashes)
        while (take(l, '"')) f->indent_only = false;
      if (delimiter && take_hashes(l, f->hashes)) {
        if (content) break;
        bool misplaced = multiline && !f->indent_only;
        if (!misplaced && !valid[STRING_CLOSE]) return false;
        pop(s);
        if (multiline) merge_indent(s, f);
        return finish(l, misplaced ? UNEXPECTED : STRING_CLOSE);
      }
      f->indent_only = false;
    } else if (take(l, '\\')) {
      if (take_hashes(l, f->hashes)) {
        if (content) break;
        f->indent_only = false;
        if (!multiline && eol(l->lookahead)) {
          end_line_strings(s);
          return finish(l, UNEXPECTED);
        }
        if (l->lookahead == '(') {
          if (!valid[INTERPOLATION_START]) return false;
          f->suspended = true;
          return finish(l, INTERPOLATION_START);
        }
        if (take(l, 'u')) {
          l->mark_end(l);
          return valid[STRING_UNICODE_START] &&
            take(l, '{') &&
            scalar_digits(l, 16, 1, 8) &&
            take(l, '}') &&
            emit(l, STRING_UNICODE_START);
        }
        if (!valid[STRING_SIMPLE_ESCAPE]) return false;
        if (multiline && (eol(l->lookahead) || blank(l->lookahead))) {
          while (blank(l->lookahead)) advance(l);
          if (!eol(l->lookahead)) return false;
          bool has_lf = take_newline(l);
          l->mark_end(l);
          if (!scan_indentation(s, l, has_lf)) return false;
          f->indent_only = false;
          return emit(l, STRING_SIMPLE_ESCAPE);
        }
        return escaped_character(l) && finish(l, STRING_SIMPLE_ESCAPE);
      }
      f->indent_only = false;
    } else if (!valid[STRING_CONTENT] || !string_text(l->lookahead, multiline))
      break;
    else if (eol(l->lookahead)) {
      bool has_lf = take_newline(l);
      if (!scan_indentation(s, l, has_lf)) return false;
    } else {
      if (!blank(l->lookahead)) f->indent_only = false;
      if (take_scalar(l) < 0) return false;
    }
    content = true;
    l->mark_end(l);
  }
  return content && valid[STRING_CONTENT] && emit(l, STRING_CONTENT);
}

static bool group_kind(Kind kind) {
  return kind == GROUP || kind == MULTILINE_GROUP;
}

static bool take_text(TSLexer *l, const char *text) {
  while (*text)
    if (!take(l, *text++)) return false;
  return true;
}

#define IN_SET(c, name) in_ranges((c), name, COUNT_OF(name))

static bool grapheme_extension(int32_t c) {
  return c >= 0x80 &&
    (IN_SET(c, gcb_extend) || IN_SET(c, gcb_spacingmark) || IN_SET(c, gcb_zwj));
}

static bool extends_ascii_character(TSLexer *l) {
  return l->lookahead >= 0x80 && grapheme_extension(take_scalar(l));
}

static enum Token condition_open(const Scanner *s, TSLexer *l);

static bool scan_group(Scanner *s, TSLexer *l, Literal *f, const bool *valid) {
  advance(l);
  l->mark_end(l);
  bool extended = f->extended, explicit_capture = f->explicit_capture;
  bool multiline = f->kind == MULTILINE_REGEX || f->kind == MULTILINE_GROUP;
  enum Token token = REGEX_GROUP_OPEN;
  if (take(l, '?')) {
    if (take(l, '#'))
      return valid[REGEX_COMMENT_OPEN] &&
        !extends_ascii_character(l) &&
        emit(l, REGEX_COMMENT_OPEN);
    bool enabling = true, seen = l->lookahead == ')';
    bool reset = take(l, '^');
    if (reset) {
      extended = explicit_capture = false;
      seen = true;
    }
    bool dash = false;
    while (l->lookahead > 0 && l->lookahead < 128) {
      if (take(l, 'y')) {
        if (!enabling) return false;
        if (!take(l, '{') || !(take(l, 'w') || take(l, 'g')) || !take(l, '}')) {
          seen = false;
          break;
        }
      } else if (take(l, '-')) {
        if (dash || reset) {
          seen = false;
          break;
        }
        dash = true;
        enabling = false;
      } else if (strchr("iJmnsUxwDPSWXub", (int)l->lookahead)) {
        if (!enabling && strchr("Xub", (int)l->lookahead)) return false;
        if (l->lookahead == 'x') extended = enabling;
        if (l->lookahead == 'n') explicit_capture = enabling;
        advance(l);
      } else break;
      seen = true;
    }
    if (seen && valid[REGEX_OPTION_OPEN] && take(l, ')')) {
      if (multiline && (reset || !extended)) return false;
      f->extended = extended;
      f->explicit_capture = explicit_capture;
      return emit(l, REGEX_OPTION_OPEN);
    }
    if (!seen || l->lookahead != ':') {
      extended = f->extended;
      explicit_capture = f->explicit_capture;
    }
  } else if (l->lookahead != '*') {
    if (valid[REGEX_CONDITION_OPEN]) token = condition_open(s, l);
    if (token == REGEX_GROUP_OPEN && explicit_capture)
      token = REGEX_IMPLICIT_OPEN;
  }
  if (token == TOKEN_COUNT || !valid[token]) return false;
  if (!push(s, multiline ? MULTILINE_GROUP : GROUP, f->hashes)) return false;
  Literal *group = &s->stack[s->depth - 1];
  group->extended = extended;
  group->explicit_capture = explicit_capture;
  group->single_line = f->single_line || (multiline && !extended);
  group->no_interpolation_end = f->no_interpolation_end;
  return emit(l, token);
}

static bool grapheme_control(int32_t c) {
  return eol(c) || ((c < 0x20 || c >= 0x7f) && IN_SET(c, gcb_control));
}

static bool hangul_continuation(int32_t left, int32_t right) {
  if (left < 0x1100 || right < 0x1100) return false;
  if (IN_SET(left, gcb_l))
    return IN_SET(right, gcb_l) ||
      IN_SET(right, gcb_v) ||
      IN_SET(right, gcb_lv) ||
      IN_SET(right, gcb_lvt);
  if (IN_SET(left, gcb_lv) || IN_SET(left, gcb_v))
    return IN_SET(right, gcb_v) || IN_SET(right, gcb_t);
  return (IN_SET(left, gcb_lvt) || IN_SET(left, gcb_t)) && IN_SET(right, gcb_t);
}

/* UAX #29, GB3–GB13. The first scalar is already consumed. */
static bool
finish_grapheme(Scanner *s, TSLexer *l, int32_t first, enum Token token) {
  if (first < 0) return false;
  if (first == '\r') take(l, '\n');
  if (grapheme_control(first) || (first < 128 && l->lookahead < 128))
    return finish(l, token);
  bool punctuation = token != REGEX_QUOTED_CHARACTER &&
    first < 128 &&
    !between(first, '0', '9') &&
    !between(first, 'a', 'z') &&
    !between(first, 'A', 'Z');
  bool regional = IN_SET(first, gcb_regional_indicator);
  bool pictograph = IN_SET(first, pictographs), joined = false;
  bool consonant = IN_SET(first, incb_consonant), linked = false;
  int32_t prev = first;
  l->mark_end(l);
  while (!l->eof(l)) {
    bool prepend = IN_SET(prev, gcb_prepend);
    if (l->lookahead < 128 && !prepend) break;
    int32_t c = take_scalar(l);
    if (c < 0 || grapheme_control(c)) break;
    if (c == '/') {
      uint32_t hashes = s->stack[s->depth - 1].hashes;
      if (!hashes) break;
      if (l->lookahead == '#') {
        if (take_hashes(l, hashes)) break;
        return emit(l, REGEX_PARTIAL_SLASH);
      }
    }
    if (
      c == '\\' &&
      one_of(l->lookahead, "/\\") &&
      !set_trivia(s, AFTER_REGEX_BACKSLASH)
    )
      return false;
    bool pair = regional && IN_SET(c, gcb_regional_indicator);
    if (
      !prepend &&
      !grapheme_extension(c) &&
      !hangul_continuation(prev, c) &&
      !(joined && IN_SET(c, pictographs)) &&
      !(linked && IN_SET(c, incb_consonant)) &&
      !pair
    )
      break;
    if (punctuation) return false;
    l->mark_end(l);
    regional = !pair && IN_SET(c, gcb_regional_indicator);
    joined = pictograph && IN_SET(c, gcb_zwj);
    pictograph =
      IN_SET(c, pictographs) || (pictograph && IN_SET(c, gcb_extend));
    if (consonant && IN_SET(c, incb_linker)) linked = true;
    else if (!IN_SET(c, incb_extend)) {
      consonant = IN_SET(c, incb_consonant);
      linked = false;
    }
    prev = c;
  }
  return emit(l, token);
}

static bool regex_number(int32_t c) {
  return in_ranges(c, regex_numbers, COUNT_OF(regex_numbers));
}

static bool regex_name_scalar(int32_t c, bool first, bool after_underscore) {
  if (c < 128)
    return c == '_' ||
      between(c, 'A', 'Z') ||
      between(c, 'a', 'z') ||
      (!first && between(c, '0', '9'));
  if (grapheme_extension(c)) return !first && !after_underscore;
  if (regex_number(c)) return !first;
  return in_ranges(c, alphabetic, COUNT_OF(alphabetic));
}

/* NFD scalars use nonzero varints so a zero byte separates complete names. */
typedef struct {
  unsigned length;
  char bytes[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  uint8_t orders[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
} CaptureName;

static const CanonicalMapping *canonical_mapping(int32_t scalar) {
  if (scalar < canonical_mappings[0].scalar) return NULL;
  size_t lo = 0, hi = COUNT_OF(canonical_mappings);
  while (lo < hi) {
    size_t mid = lo + (hi - lo) / 2;
    const CanonicalMapping *entry = &canonical_mappings[mid];
    if (entry->scalar == scalar) return entry;
    if (entry->scalar < scalar) lo = mid + 1;
    else hi = mid;
  }
  return NULL;
}

static void append_capture_scalar(CaptureName *name, int32_t scalar) {
  if (name->length == sizeof(name->bytes)) return;
  /* Hangul syllables have algorithmic decompositions (Unicode 3.12.2). */
  if (between(scalar, 0xac00, 0xd7a3)) {
    int32_t index = scalar - 0xac00;
    append_capture_scalar(name, 0x1100 + index / 588);
    append_capture_scalar(name, 0x1161 + (index % 588) / 28);
    if (index % 28) append_capture_scalar(name, 0x11a7 + index % 28);
    return;
  }
  const CanonicalMapping *entry = canonical_mapping(scalar);
  if (entry && entry->first) {
    append_capture_scalar(name, entry->first);
    if (entry->second) append_capture_scalar(name, entry->second);
    return;
  }
  char encoded[5];
  unsigned size = write_varint(encoded, (uint32_t)scalar);
  if (name->length + size > sizeof(name->bytes)) {
    name->length = sizeof(name->bytes);
    return;
  }
  uint8_t order = entry ? entry->order : 0;
  unsigned pos = name->length;
  while (order && pos && name->orders[pos - 1] > order) --pos;
  unsigned tail = name->length - pos;
  memmove(name->bytes + pos + size, name->bytes + pos, tail);
  memmove(name->orders + pos + size, name->orders + pos, tail);
  memcpy(name->bytes + pos, encoded, size);
  memset(name->orders + pos, order, size);
  name->length += size;
}

static bool read_regex_name(TSLexer *l, CaptureName *name, bool mark) {
  bool first = !name || !name->length;
  bool after_underscore = false;
  while (!l->eof(l)) {
    int32_t scalar = take_scalar(l);
    if (!regex_name_scalar(scalar, first, after_underscore)) break;
    if (name) append_capture_scalar(name, scalar);
    if (mark) l->mark_end(l);
    first = false;
    after_underscore = scalar == '_';
  }
  return !first;
}

static bool has_capture(const Scanner *s, const CaptureName *name) {
  for (unsigned pos = 1; pos < s->capture_bytes;) {
    const char *entry = s->captures + pos;
    size_t length = strlen(entry);
    if (length == name->length && !memcmp(entry, name->bytes, length))
      return true;
    pos += (unsigned)length + 1;
  }
  return false;
}

static bool scan_capture_name(Scanner *s, TSLexer *l) {
  CaptureName name;
  name.length = 0;
  read_regex_name(l, &name, true);
  if (!name.length) return false;
  if (!s->capture_bytes) {
    if (s->bytes == TREE_SITTER_SERIALIZATION_BUFFER_SIZE) return false;
    s->captures[s->capture_bytes++] = CAPTURE_NAMES;
    ++s->bytes;
  }
  if (has_capture(s, &name)) return emit(l, REGEX_CAPTURE_NAME);
  if (s->bytes + name.length + 1 > TREE_SITTER_SERIALIZATION_BUFFER_SIZE)
    s->captures[0] = PARTIAL_CAPTURE_NAMES;
  else {
    memcpy(s->captures + s->capture_bytes, name.bytes, name.length);
    s->capture_bytes += (uint16_t)name.length;
    s->captures[s->capture_bytes++] = 0;
    s->bytes += (uint16_t)(name.length + 1);
  }
  return emit(l, REGEX_CAPTURE_NAME);
}

static enum Token condition_open(const Scanner *s, TSLexer *l) {
  if (one_of(l->lookahead, "<'")) return REGEX_CONDITION_OPEN;
  CaptureName name;
  name.length = 0;
  bool sign = take(l, '+') || take(l, '-');
  if (sign || l->lookahead >= 0x80 || between(l->lookahead, '0', '9')) {
    if (l->eof(l)) return REGEX_GROUP_OPEN;
    int32_t c = take_scalar(l);
    if (regex_number(c)) return REGEX_CONDITION_OPEN;
    if (sign || !regex_name_scalar(c, true, false)) return REGEX_GROUP_OPEN;
    append_capture_scalar(&name, c);
  } else if (one_of(l->lookahead, "RDV")) {
    const char *keyword = l->lookahead == 'R' ? "R"
      : l->lookahead == 'D'                   ? "DEFINE"
                                              : "VERSION";
    while (*keyword && take(l, *keyword))
      append_capture_scalar(&name, *keyword++);
    if (!*keyword) {
      if (l->lookahead < 0x80) return REGEX_CONDITION_OPEN;
      int32_t c = take_scalar(l);
      if (!grapheme_extension(c)) return REGEX_CONDITION_OPEN;
      append_capture_scalar(&name, c);
    }
  }
  if (!s->capture_bytes) return REGEX_GROUP_OPEN;
  read_regex_name(l, &name, false);
  if (!name.length) return REGEX_GROUP_OPEN;
  if (has_capture(s, &name)) return REGEX_NAMED_CONDITION_OPEN;
  return s->captures[0] == PARTIAL_CAPTURE_NAMES ? TOKEN_COUNT
                                                 : REGEX_GROUP_OPEN;
}

static bool word_character(int32_t c, bool first) {
  return in_ranges(c, identifier_heads, COUNT_OF(identifier_heads)) ||
    (!first &&
      (between(c, '0', '9') ||
        in_ranges(c, identifier_extras, COUNT_OF(identifier_extras))));
}

static bool supplementary_word(TSLexer *l, bool first) {
  bool supplementary = false;
  while (!l->eof(l)) {
    int32_t c = take_scalar(l);
    if (!word_character(c, first)) break;
    first = false;
    supplementary |= c > 0xffff;
    if (supplementary) l->mark_end(l);
  }
  return supplementary && emit(l, SUPPLEMENTARY_WORD);
}

static bool multiline_regex(const Literal *f) {
  return f->kind == MULTILINE_REGEX || f->kind == MULTILINE_GROUP;
}

static bool finish_control(Scanner *s, TSLexer *l, enum Token token) {
  l->mark_end(l);
  if (extends_ascii_character(l) && !set_trivia(s, AFTER_REGEX_CONTROL))
    return false;
  return emit(l, token);
}

static bool
scan_regex_escape(Scanner *s, TSLexer *l, const Literal *f, const bool *valid) {
  if (valid[REGEX_QUOTE_START] && take(l, 'Q')) {
    l->mark_end(l);
    return !extends_ascii_character(l) && emit(l, REGEX_QUOTE_START);
  }
  if (valid[REGEX_BYTE_CLASS] && take(l, 'C'))
    return l->lookahead != '-' && finish(l, REGEX_BYTE_CLASS);
  if (valid[REGEX_NON_NEWLINE] && take(l, 'N'))
    return l->lookahead != '{' && finish(l, REGEX_NON_NEWLINE);
  if (valid[REGEX_ESCAPED_SPACE] && pattern_space(l->lookahead)) {
    int32_t c = l->lookahead;
    if (eol(c)) {
      if (!multiline_regex(f) || f->single_line) return false;
      take_newline(l);
    } else advance(l);
    if (grapheme_control(c)) return finish_control(s, l, REGEX_ESCAPED_SPACE);
    return finish(l, REGEX_ESCAPED_SPACE);
  }
  if (valid[REGEX_EMPTY_OCTAL] && take(l, '0')) {
    l->mark_end(l);
    if (digit_value(l->lookahead) >= 8) return emit(l, REGEX_EMPTY_OCTAL);
    return emit(l, REGEX_OCTAL);
  }
  if (!valid[REGEX_BARE_HEX] || !take(l, 'x') || l->lookahead == '{')
    return false;
  l->mark_end(l);
  unsigned count = 0;
  while (count < 2 && digit_value(l->lookahead) < 16) {
    advance(l);
    if (l->lookahead >= 0x80) {
      if (!extends_ascii_character(l)) ++count;
      break;
    }
    ++count;
  }
  return emit(
    l,
    count == 2     ? REGEX_BYTE_HEX
      : count == 1 ? REGEX_SHORT_HEX
                   : REGEX_BARE_HEX
  );
}

static bool scan_quoted_character(
  Scanner *s,
  TSLexer *l,
  const Literal *f,
  const bool *valid,
  bool escaped
) {
  if (eol(l->lookahead)) return false;
  l->mark_end(l);
  int32_t c = take_scalar(l);
  if (!escaped && c == '/' && (f->hashes == 0 || l->lookahead == '#')) {
    enum Token token =
      take_hashes(l, f->hashes) ? REGEX_QUOTE_BOUNDARY : REGEX_PARTIAL_SLASH;
    return valid[token] && emit(l, token);
  }
  if (c == '\\' && l->lookahead == 'E') {
    l->mark_end(l);
    advance(l);
    return extends_ascii_character(l) && emit(l, REGEX_QUOTED_CHARACTER);
  }
  if (
    !escaped &&
    c == '\\' &&
    one_of(l->lookahead, "/\\") &&
    !set_trivia(s, AFTER_REGEX_BACKSLASH)
  )
    return false;
  return finish_grapheme(s, l, c, REGEX_QUOTED_CHARACTER);
}

static bool scan_star_name(TSLexer *l, const bool *valid) {
  static const struct {
    const char *name;
    enum Token token;
  } keywords[] = {
    {"ACCEPT", REGEX_ACCEPT},
    {"MARK", REGEX_MARK},
    {"FAIL", REGEX_DIRECTIVE},
    {"F", REGEX_DIRECTIVE},
    {"SKIP", REGEX_DIRECTIVE},
    {"THEN", REGEX_DIRECTIVE},
    {"PRUNE", REGEX_DIRECTIVE},
    {"COMMIT", REGEX_DIRECTIVE},
    {"LIMIT_DEPTH", REGEX_LIMIT_NAME},
    {"LIMIT_HEAP", REGEX_LIMIT_NAME},
    {"LIMIT_MATCH", REGEX_LIMIT_NAME},
    {"CRLF", REGEX_OPTION_NAME},
    {"CR", REGEX_OPTION_NAME},
    {"ANYCRLF", REGEX_OPTION_NAME},
    {"ANY", REGEX_OPTION_NAME},
    {"LF", REGEX_OPTION_NAME},
    {"NUL", REGEX_OPTION_NAME},
    {"BSR_ANYCRLF", REGEX_OPTION_NAME},
    {"BSR_UNICODE", REGEX_OPTION_NAME},
    {"NOTEMPTY_ATSTART", REGEX_OPTION_NAME},
    {"NOTEMPTY", REGEX_OPTION_NAME},
    {"NO_AUTO_POSSESS", REGEX_OPTION_NAME},
    {"NO_DOTSTAR_ANCHOR", REGEX_OPTION_NAME},
    {"NO_JIT", REGEX_OPTION_NAME},
    {"NO_START_OPT", REGEX_OPTION_NAME},
    {"UTF", REGEX_OPTION_NAME},
    {"UCP", REGEX_OPTION_NAME}
  };
  /* A reserved prefix only counts if its final letter ends a grapheme. */
  char prefix[sizeof("NO_DOTSTAR_ANCHOR") - 1];
  size_t used = 0;
  bool extra = false, underscore = false;
  while (!l->eof(l)) {
    int32_t c = take_scalar(l);
    if (!regex_name_scalar(c, !used && !extra, underscore)) break;
    if (!extra) {
      if (c < 128 && used < sizeof(prefix)) prefix[used++] = (char)c;
      else {
        if (used && grapheme_extension(c)) --used;
        extra = true;
      }
    }
    underscore = c == '_';
    l->mark_end(l);
  }
  if (!used && !extra) return false;
  for (size_t i = 0; i < COUNT_OF(keywords); ++i) {
    size_t length = strlen(keywords[i].name);
    if (length <= used && !memcmp(prefix, keywords[i].name, length))
      return !extra &&
        length == used &&
        valid[keywords[i].token] &&
        emit(l, keywords[i].token);
  }
  return valid[REGEX_CALLOUT_NAME] && emit(l, REGEX_CALLOUT_NAME);
}

static bool scan_count(TSLexer *l) {
  bool any = false;
  for (unsigned part = 0; part < 2; ++part) {
    if (part && !take(l, ',')) break;
    bool digits = false, trailing_space = false, extend = false;
    while (
      between(l->lookahead, '0', '9') ||
      l->lookahead >= 128 ||
      pattern_space(l->lookahead)
    ) {
      int32_t c = take_scalar(l);
      if (pattern_space(c)) {
        extend = !grapheme_control(c);
        trailing_space = digits;
      } else if (extend && grapheme_extension(c)) continue;
      else if (!trailing_space && regex_number(c)) extend = digits = any = true;
      else return false;
    }
  }
  return any && l->lookahead == '}';
}

static const char *const regex_stops[] = {
  [REGEX_UNICODE_CHARACTER_NAME] = "}",
  [REGEX_PROPERTY_TEXT] = "[]\\}:=",
  [REGEX_PAREN_TEXT] = ")",
  [REGEX_CALLOUT_ARGUMENT] = ",}",
  [REGEX_BLOCK_TEXT] = "}",
  [REGEX_SINGLE_TEXT] = "'",
  [REGEX_DOUBLE_TEXT] = "\"",
  [REGEX_BACKTICK_TEXT] = "\x60",
  [REGEX_CARET_TEXT] = "^",
  [REGEX_PERCENT_TEXT] = "%",
  [REGEX_HASH_TEXT] = "#",
  [REGEX_DOLLAR_TEXT] = "$",
  [REGEX_BRACE_TEXT] = "}",
};

static bool scan_payload(TSLexer *l, const Literal *f, enum Token token) {
  bool any = false, prepend = false;
  if (token == REGEX_UNICODE_CHARACTER_NAME && take(l, 'U')) {
    if (take(l, '+') && !extends_ascii_character(l)) return false;
    l->mark_end(l);
    any = true;
  }
  while (!l->eof(l)) {
    if (eol(l->lookahead) && f->single_line) return false;
    if (token == REGEX_HASH_TEXT && take(l, '/')) {
      if (!f->hashes) return false;
      if (l->lookahead == '#') {
        l->mark_end(l);
        return !take_hashes(l, f->hashes) && emit(l, token);
      }
      prepend = false;
    } else if (
      l->lookahead == '/' ||
      (l->lookahead == '\\' && token != REGEX_PROPERTY_TEXT)
    ) {
      if (regex_closes(l, f->hashes)) break;
      prepend = false;
    } else {
      int32_t c = take_scalar(l);
      if (
        !prepend &&
        (one_of(c, regex_stops[token]) ||
          (!any && token == REGEX_BLOCK_TEXT && c == '{')) &&
        !extends_ascii_character(l)
      )
        break;
      prepend = c >= 128 && IN_SET(c, gcb_prepend);
    }
    any = true;
    l->mark_end(l);
  }
  return any && emit(l, token);
}

static enum Token bracket_kind(TSLexer *l, const Literal *f) {
  if (take(l, '^')) return REGEX_NEGATED_OPEN;
  if (!take(l, ':')) return TOKEN_COUNT;
  bool negated = take(l, '^');
  if (negated && extends_ascii_character(l)) negated = false;
  bool value = false, prepend = false;
  while (!l->eof(l) && !eol(l->lookahead)) {
    if (take(l, '/')) {
      if (take_hashes(l, f->hashes)) break;
      prepend = false;
      continue;
    }
    int32_t c = take_scalar(l);
    if (
      !prepend &&
      one_of(c, regex_stops[REGEX_PROPERTY_TEXT]) &&
      !extends_ascii_character(l)
    ) {
      if (c == ':') {
        enum Token token =
          negated ? REGEX_NEGATED_POSIX_OPEN : REGEX_POSIX_OPEN;
        return l->lookahead == ']' ? token : TOKEN_COUNT;
      }
      if (c != '=' || value) return TOKEN_COUNT;
      value = true;
    }
    prepend = c >= 128 && IN_SET(c, gcb_prepend);
  }
  return TOKEN_COUNT;
}

static bool
scan_class_operator(TSLexer *l, const Literal *f, const bool *valid) {
  int32_t op = l->lookahead;
  advance(l);
  l->mark_end(l);
  if (l->lookahead == op) return false;
  if (op != '-')
    return !extends_ascii_character(l) && emit(l, REGEX_CLASS_CHARACTER);
  if (f->extended) {
    for (;;) {
      while (pattern_space(l->lookahead)) advance(l);
      if (!take(l, '#')) break;
      while (!l->eof(l) && !eol(l->lookahead))
        if (regex_closes(l, f->hashes)) return false;
    }
  }
  if (l->lookahead == ']')
    return valid[REGEX_CLASS_CHARACTER] && emit(l, REGEX_CLASS_CHARACTER);
  if (one_of(l->lookahead, "&~-")) {
    int32_t next = l->lookahead;
    advance(l);
    if (l->lookahead == next)
      return valid[REGEX_CLASS_CHARACTER] && emit(l, REGEX_CLASS_CHARACTER);
  }
  if (valid[REGEX_LEADING_DASH]) return emit(l, REGEX_LEADING_DASH);
  if (take(l, '[')) {
    enum Token bracket = bracket_kind(l, f);
    if (bracket != REGEX_POSIX_OPEN && bracket != REGEX_NEGATED_POSIX_OPEN)
      return false;
  }
  return valid[REGEX_RANGE_DASH] && emit(l, REGEX_RANGE_DASH);
}

static bool
scan_regex_space(Scanner *s, TSLexer *l, const Literal *f, const bool *valid) {
  bool newline = multiline_regex(f) && !f->single_line;
  if (valid[REGEX_MULTILINE_START] && f->kind == MULTILINE_REGEX) {
    while (blank(l->lookahead)) advance(l);
    if (!eol(l->lookahead)) return false;
    take_newline(l);
    return finish_control(s, l, REGEX_MULTILINE_START);
  }
  enum Token token = valid[REGEX_ESCAPE_SPACE] ? REGEX_ESCAPE_SPACE
    : valid[REGEX_COUNT_SPACE]                 ? REGEX_COUNT_SPACE
                                               : REGEX_VERBOSE_WHITESPACE;
  if (!valid[token] || (eol(l->lookahead) && !newline)) return false;
  bool extend = false;
  do {
    if (pattern_space(l->lookahead)) {
      if (!newline && eol(l->lookahead)) break;
      extend = !grapheme_control(l->lookahead);
      advance(l);
    } else if (!extend || !extends_ascii_character(l)) break;
    l->mark_end(l);
  } while (!l->eof(l));
  return extend ? emit(l, token) : finish_control(s, l, token);
}

static bool scan_regex(Scanner *s, TSLexer *l, Literal *f, const bool *valid) {
  if (l->eof(l)) return false;
  bool recovery = recovering(valid);
  bool after_control = s->trivia == AFTER_REGEX_CONTROL;
  bool escaped = s->trivia == AFTER_REGEX_BACKSLASH;
  if (after_control || escaped) s->trivia = NO_TRIVIA;
  if (!recovery) {
    if (valid[REGEX_CAPTURE_NAME]) return scan_capture_name(s, l);
    if (valid[REGEX_RECURSION] && take(l, 'R'))
      return finish(l, REGEX_RECURSION);
    if (valid[REGEX_GROUP_NAME])
      return read_regex_name(l, NULL, true) && emit(l, REGEX_GROUP_NAME);
    if (valid[REGEX_REFERENCE_DIGITS] && between(l->lookahead, '0', '9')) {
      do advance(l);
      while (between(l->lookahead, '0', '9'));
      l->mark_end(l);
      if (l->lookahead >= 128) {
        int32_t next = take_scalar(l);
        if (regex_number(next) || grapheme_extension(next)) return false;
      }
      return emit(l, REGEX_REFERENCE_DIGITS);
    }
    if (valid[REGEX_QUOTED_CHARACTER])
      return scan_quoted_character(s, l, f, valid, escaped);
    if (valid[REGEX_LINE_CONTENT]) {
      while (!l->eof(l) && !eol(l->lookahead)) {
        if (regex_closes(l, f->hashes)) break;
        l->mark_end(l);
      }
      return emit(l, REGEX_LINE_CONTENT);
    }
    if (valid[REGEX_CALLOUT_NAME]) return scan_star_name(l, valid);
    if (valid[REGEX_UNICODE_CHARACTER_NAME])
      return scan_payload(l, f, REGEX_UNICODE_CHARACTER_NAME);
    if (valid[REGEX_PROPERTY_TEXT])
      return scan_payload(l, f, REGEX_PROPERTY_TEXT);
    if (valid[REGEX_PAREN_TEXT]) return scan_payload(l, f, REGEX_PAREN_TEXT);
    for (
      enum Token token = REGEX_CALLOUT_ARGUMENT; token <= REGEX_BRACE_TEXT;
      ++token
    )
      if (valid[token]) return scan_payload(l, f, token);
  }
  if (valid[REGEX_KIND_START] && take(l, '*')) {
    l->mark_end(l);
    if (!between(l->lookahead, 'a', 'z')) return false;
    do advance(l);
    while (between(l->lookahead, 'a', 'z') || l->lookahead == '_');
    return l->lookahead == ':' && emit(l, REGEX_KIND_START);
  }
  if (
    (valid[REGEX_PYTHON_PREFIX] || valid[REGEX_CALLOUT_PREFIX]) && take(l, '?')
  ) {
    if (valid[REGEX_CALLOUT_PREFIX] && take(l, 'C'))
      return finish(l, REGEX_CALLOUT_PREFIX);
    return valid[REGEX_PYTHON_PREFIX] &&
      take(l, 'P') &&
      one_of(l->lookahead, "<=>") &&
      finish(l, REGEX_PYTHON_PREFIX);
  }
  bool in_class = valid[REGEX_CLASS_CHARACTER];
  enum Token character =
    in_class ? REGEX_CLASS_CHARACTER : REGEX_LITERAL_CHARACTER;
  if (!recovery && valid[REGEX_CONTROL_SLASH] && take(l, '\\')) {
    return one_of(l->lookahead, "/\\") &&
      set_trivia(s, AFTER_REGEX_BACKSLASH) &&
      finish(l, REGEX_CONTROL_SLASH);
  }
  if (!escaped && take(l, '/')) {
    l->mark_end(l);
    if (take_hashes(l, f->hashes)) {
      if (!valid[REGEX_CLOSE]) return false;
      while (group_kind((Kind)s->stack[s->depth - 1].kind)) pop(s);
      bool ends_in_star = s->stack[s->depth - 1].ends_in_star;
      pop(s);
      if (ends_in_star && (l->lookahead == '.' || op_head(l->lookahead)))
        s->trivia = AFTER_SPACE;
      return finish(l, REGEX_CLOSE);
    }
    if (!recovery && valid[REGEX_CONTROL_SLASH])
      return emit(l, REGEX_CONTROL_SLASH);
    return valid[character] &&
      !extends_ascii_character(l) &&
      emit(l, character);
  }
  if (recovery) return false;
  if (
    pattern_space(l->lookahead) &&
    (valid[REGEX_COUNT_SPACE] ||
      valid[REGEX_ESCAPE_SPACE] ||
      (valid[REGEX_MULTILINE_START] && f->kind == MULTILINE_REGEX) ||
      (f->extended && valid[REGEX_VERBOSE_WHITESPACE]))
  )
    return scan_regex_space(s, l, f, valid);
  if (eol(l->lookahead)) return false;
  if (valid[REGEX_LITERAL_CHARACTER] && take(l, '<')) {
    l->mark_end(l);
    if (!f->no_interpolation_end && take(l, '{')) {
      while (!l->eof(l)) {
        if (take(l, '}')) {
          if (take(l, '>')) return false;
        } else if (regex_closes(l, f->hashes)) break;
      }
      for (unsigned i = s->depth; i > 0;) {
        Literal *frame = &s->stack[--i];
        frame->no_interpolation_end = true;
        if (!group_kind((Kind)frame->kind)) break;
      }
    } else if (extends_ascii_character(l)) return false;
    return emit(l, REGEX_LITERAL_CHARACTER);
  }
  if (valid[REGEX_POSIX_OPEN] && take(l, '[')) {
    l->mark_end(l);
    enum Token bracket = bracket_kind(l, f);
    return bracket != TOKEN_COUNT && valid[bracket] && emit(l, bracket);
  }
  if (valid[REGEX_ABSENT_SEPARATOR] && take(l, '|'))
    return finish(l, REGEX_ABSENT_SEPARATOR);
  if (valid[REGEX_LINE_MARKER] && f->extended && take(l, '#')) {
    l->mark_end(l);
    const bool empty = l->eof(l) ||
      eol(l->lookahead) ||
      (l->lookahead == '/' && regex_closes(l, f->hashes));
    if (!empty && extends_ascii_character(l)) return false;
    return emit(l, empty ? REGEX_EMPTY_LINE_MARKER : REGEX_LINE_MARKER);
  }
  if (
    l->lookahead == '(' && (valid[REGEX_GROUP_OPEN] || valid[REGEX_OPTION_OPEN])
  )
    return scan_group(s, l, f, valid);
  if (valid[REGEX_FLAG_SET] && one_of(l->lookahead, "iJmnsUxwDPSWXub")) {
    do advance(l);
    while (one_of(l->lookahead, "iJmnsUxwDPSWXub"));
    return finish(l, REGEX_FLAG_SET);
  }
  if (valid[REGEX_GROUP_CLOSE] && group_kind((Kind)f->kind) && take(l, ')')) {
    pop(s);
    return finish(l, REGEX_GROUP_CLOSE);
  }
  if (take(l, '\\')) return scan_regex_escape(s, l, f, valid);
  if (
    (in_class && one_of(l->lookahead, "-&~")) ||
    (valid[REGEX_RANGE_DASH] && l->lookahead == '-')
  )
    return scan_class_operator(l, f, valid);
  if (
    (valid[REGEX_LITERAL_CHARACTER] || valid[REGEX_COUNT_OPEN]) && take(l, '{')
  ) {
    l->mark_end(l);
    if (scan_count(l))
      return valid[REGEX_COUNT_OPEN] && emit(l, REGEX_COUNT_OPEN);
    return valid[REGEX_LITERAL_CHARACTER] && emit(l, REGEX_LITERAL_CHARACTER);
  }
  if (!valid[character] || one_of(l->lookahead, in_class ? "[]" : "()[|*+?.^$"))
    return false;
  int32_t c = take_scalar(l);
  if (!valid[REGEX_MULTILINE_START] && !after_control && grapheme_extension(c))
    return false;
  if (grapheme_control(c)) return finish_control(s, l, character);
  return finish_grapheme(s, l, c, character);
}

static bool word_continuation(int32_t c) {
  return (c >= 128 && c != 0xA0 && !op_head(c)) ||
    between(c, 'a', 'z') ||
    between(c, 'A', 'Z') ||
    between(c, '0', '9') ||
    c == '_' ||
    c == '$';
}

static bool word_start(int32_t c) {
  return word_continuation(c) && !between(c, '0', '9');
}

typedef char Keyword[sizeof("macCatalystApplicationExtension")];

static bool read_keyword(TSLexer *l, Keyword word) {
  unsigned length = 0;
  while (word_continuation(l->lookahead)) {
    if (length == sizeof(Keyword) - 1 || l->lookahead >= 128) return false;
    word[length++] = (char)l->lookahead;
    advance(l);
  }
  word[length] = 0;
  return length != 0;
}

static bool
contains(const char *word, const char *const *words, unsigned count) {
  for (unsigned i = 0; i < count; ++i)
    if (!strcmp(word, words[i])) return true;
  return false;
}

static bool skip_name(TSLexer *l, Keyword word) {
  word[0] = 0;
  if (take(l, '`')) {
    while (!l->eof(l) && !eol(l->lookahead) && l->lookahead != '`') advance(l);
    return take(l, '`');
  }
  if (take(l, '$')) {
    while (between(l->lookahead, '0', '9')) advance(l);
    if (!word_continuation(l->lookahead)) return false;
  } else if (!word_start(l->lookahead)) return false;
  else if (read_keyword(l, word)) return true;
  word[0] = 0;
  while (word_continuation(l->lookahead)) advance(l);
  return true;
}

static bool type_name(const char *word) {
  return !strcmp(word, "Any") ||
    !strcmp(word, "Self") ||
    !contains(word, reserved_words, COUNT_OF(reserved_words));
}

static bool continues_contextual_name(const char *word) {
  static const char *const words[] = {
    "_",
    "as",
    "is",
    "in",
    "if",
    "else",
    "where",
    "while",
    "case",
    "try",
    "nil",
    "true",
    "false",
    "switch",
    "repeat",
    "super"
  };
  return contains(word, words, COUNT_OF(words));
}

static bool ownership_operand(const char *word) {
  return !continues_contextual_name(word) &&
    strcmp(word, "Any") &&
    strcmp(word, "Self");
}

static bool cast(TSLexer *l, const char *word) {
  if (strcmp(word, "as")) return false;
  bool conditional = take(l, '?');
  if (!conditional && !take(l, '!')) return false;
  return finish(l, conditional ? CONDITIONAL_CAST : FORCED_CAST);
}

static bool operand_start(TSLexer *l, bool discard) {
  l->mark_end(l);
  if (discard && take(l, '$')) {
    while (between(l->lookahead, '0', '9')) advance(l);
    if (!word_continuation(l->lookahead)) return false;
  } else {
    Keyword word;
    if (
      read_keyword(l, word) &&
      (discard ? continues_contextual_name(word) : !ownership_operand(word))
    )
      return cast(l, word);
  }
  return emit(l, discard ? DISCARD_OPERAND : OWNERSHIP_OPERAND);
}

static bool directive(const char *word) {
  static const char *const directives[] =
    {"if", "elseif", "else", "endif", "sourceLocation"};
  return contains(word, directives, COUNT_OF(directives));
}

static bool branch_terminator(TSLexer *l) {
  Keyword word;
  return read_keyword(l, word) &&
    (!strcmp(word, "else") ||
      !strcmp(word, "elseif") ||
      !strcmp(word, "endif"));
}

static bool diagnostic(const char *word) {
  return !strcmp(word, "warning") || !strcmp(word, "error");
}

static bool macro_name(TSLexer *l) {
  return l->lookahead == '`' || word_continuation(l->lookahead);
}

static bool expands_macro(TSLexer *l) {
  Keyword word;
  return macro_name(l) &&
    (!read_keyword(l, word) ||
      (!directive(word) &&
        strcmp(word, "available") &&
        strcmp(word, "unavailable")));
}

static bool take_word(TSLexer *l, const char *word) {
  return take_text(l, word) && !word_continuation(l->lookahead);
}

typedef struct {
  bool separated;
  bool newline;
  bool slash;
  bool incomplete;
} Layout;

static Layout read_layout(TSLexer *l, bool after_slash, bool single_line) {
  Layout layout = {0};
  for (;;) {
    if (!after_slash) {
      while (!l->eof(l) && space(l->lookahead)) {
        layout.newline |= eol(l->lookahead);
        if (single_line && layout.newline) return layout;
        layout.separated = true;
        advance(l);
      }
      if (!take(l, '/')) return layout;
    }
    after_slash = false;
    if (take(l, '/')) {
      while (!l->eof(l) && !eol(l->lookahead)) advance(l);
    } else if (take(l, '*')) {
      if (!block_comment_body(NULL, l, &layout.newline)) {
        layout.incomplete = true;
        return layout;
      }
    } else {
      layout.slash = true;
      return layout;
    }
    layout.separated = true;
    if (single_line && layout.newline) return layout;
  }
}

static Layout skip_layout(TSLexer *l, bool after_slash) {
  return read_layout(l, after_slash, false);
}

static bool skip_gap(TSLexer *l) {
  Layout layout = skip_layout(l, false);
  return !layout.slash && !layout.incomplete;
}

static bool skip_after_slash(TSLexer *l) {
  Layout layout = skip_layout(l, true);
  return !layout.incomplete && !layout.slash;
}

static bool skip_arrow(TSLexer *l) {
  return take(l, '-') &&
    take(l, '>') &&
    operator_ends(l) &&
    (!comment_start(l) || skip_after_slash(l));
}

static bool yield_follows(TSLexer *l) {
  if (l->lookahead == 't' && (!take_word(l, "try") || !skip_gap(l)))
    return false;
  if (!take_word(l, "yield")) return false;
  Layout layout = skip_layout(l, false);
  return layout.slash || !take(l, ':') || l->lookahead == ':';
}

static bool item_or_yield_start(
  Scanner *s,
  TSLexer *l,
  const bool *valid,
  bool left_space
) {
  bool top = valid[TOP_ITEM_START];
  if (l->lookahead == (top ? '{' : '(')) return false;
  l->mark_end(l);
  if (take(l, '/')) {
    if (comment_start(l)) return scan_comment(s, l, valid);
    if (!top) {
      if (left_space) {
        if (!set_trivia(s, AFTER_SPACE)) return false;
      } else if (!bare_regex(l)) return false;
    }
  } else if (!top && !left_space) {
    if (op_head(l->lookahead)) return false;
    if (
      take(l, '.') &&
      (space(l->lookahead) || l->lookahead == '.' || op_tail(l->lookahead))
    )
      return false;
  }
  return emit(l, top ? TOP_ITEM_START : YIELD_VALUE_START);
}

static bool property_open(TSLexer *l, enum Token token) {
  l->mark_end(l);
  Layout layout = skip_layout(l, false);
  if (layout.incomplete) return false;
  if (layout.slash) return emit(l, token);
  Keyword word;
  if (!read_keyword(l, word)) return emit(l, token);
  if (!strcmp(word, "willSet") || !strcmp(word, "didSet")) return false;
  if (
    token == NONMEMBER_OPEN &&
    (!strcmp(word, "borrow") || !strcmp(word, "mutate"))
  )
    return false;
  return emit(l, token);
}

static bool declaration_keyword(const char *word) {
  static const char *const keywords[] = {
    "class",
    "enum",
    "extension",
    "fileprivate",
    "func",
    "import",
    "internal",
    "let",
    "operator",
    "precedencegroup",
    "private",
    "protocol",
    "public",
    "static",
    "struct",
    "typealias",
    "var"
  };
  return contains(word, keywords, COUNT_OF(keywords));
}

enum {
  NO_MODIFIER,
  ACCESS,
  SETTER_ACCESS,
  STORAGE,
  OWNERSHIP,
  ASYNC,
  PREFIX,
  INFIX,
  POSTFIX,
  SELF_ACCESS,
  NONISOLATED,
  ISOLATED,
  DISTRIBUTED,
  CONST
};

static const char *const modifier_names[] = {
  [STORAGE] = "static",
  [OWNERSHIP] = "weak",
  [ASYNC] = "async",
  [PREFIX] = "prefix",
  [INFIX] = "infix",
  [POSTFIX] = "postfix",
  [SELF_ACCESS] = "mutating",
  [NONISOLATED] = "nonisolated",
  [ISOLATED] = "isolated",
  [DISTRIBUTED] = "distributed",
  [CONST] = "_const",
  "final",
  "override",
  "required",
  "convenience",
  "dynamic",
  "optional",
  "lazy",
  "indirect",
};

static unsigned modifier(const char *word) {
  static const char *const access[] =
    {"private", "fileprivate", "internal", "public", "package", "open"};
  if (contains(word, access, COUNT_OF(access))) return ACCESS;
  if (!strcmp(word, "class")) return STORAGE;
  if (!strcmp(word, "unowned")) return OWNERSHIP;
  static const char *const self_access[] =
    {"nonmutating", "borrowing", "consuming", "__consuming"};
  if (contains(word, self_access, COUNT_OF(self_access))) return SELF_ACCESS;
  for (unsigned i = STORAGE; i < COUNT_OF(modifier_names); ++i)
    if (word[0] == modifier_names[i][0] && !strcmp(word, modifier_names[i]))
      return i;
  return NO_MODIFIER;
}

typedef struct {
  bool seen[COUNT_OF(modifier_names)];
  unsigned count;
  bool duplicate;
  bool open_setter;
  bool call;
  bool attribute;
  bool class_keyword;
  bool macro;
  bool member;
} Modifiers;

static bool modifier_detail(TSLexer *l, unsigned kind, const char *name) {
  Keyword detail;
  if (!skip_gap(l) || !read_keyword(l, detail)) return false;
  if (kind != ACCESS) {
    if (!strcmp(name, "unowned")) {
      if (strcmp(detail, "safe") && strcmp(detail, "unsafe")) return false;
    } else if (!strcmp(name, "nonisolated")) {
      if (strcmp(detail, "unsafe") && strcmp(detail, "nonsending"))
        return false;
    } else return false;
  }
  return skip_gap(l) && take(l, ')');
}

static bool modifier_scope(
  TSLexer *l,
  const bool *valid,
  const Modifiers *list,
  const char *word
) {
  bool function = !strcmp(word, "func");
  bool initializer = !strcmp(word, "init");
  const bool *seen = list->seen;
  if (list->attribute || list->duplicate) return false;
  /* A macro expansion applies its modifiers to whatever it expands to. */
  if (
    !list->macro &&
    ((seen[ASYNC] && strcmp(word, "let")) ||
      (seen[ISOLATED] && (seen[NONISOLATED] || strcmp(word, "deinit"))) ||
      (seen[SETTER_ACCESS] &&
        strcmp(word, "var") &&
        strcmp(word, "subscript")) ||
      ((seen[PREFIX] || seen[POSTFIX] || seen[INFIX]) && !function) ||
      (function &&
        (seen[INFIX] ||
          (seen[PREFIX] && seen[POSTFIX]) ||
          (seen[NONISOLATED] && seen[DISTRIBUTED]))))
  )
    return false;
  enum Token scope;
  if (seen[STORAGE] && !list->member) return false;
  if (valid[CLASS_MODIFIERS] && !initializer && strcmp(word, "deinit"))
    scope = CLASS_MODIFIERS;
  else if (valid[MEMBER_MODIFIERS] && !list->class_keyword)
    scope = MEMBER_MODIFIERS;
  else if (seen[STORAGE] && !list->macro) return false;
  else if (valid[ATTRIBUTED_FILE_MODIFIERS]) scope = ATTRIBUTED_FILE_MODIFIERS;
  else if (valid[FILE_MODIFIERS] && !list->open_setter) scope = FILE_MODIFIERS;
  else if (valid[LOCAL_MODIFIERS] && !seen[ACCESS] && !seen[SETTER_ACCESS])
    scope = LOCAL_MODIFIERS;
  else return false;

  if (seen[CONST] && !list->macro) {
    if (
      (scope == CLASS_MODIFIERS || scope == MEMBER_MODIFIERS) &&
      (!seen[STORAGE] || list->class_keyword)
    )
      return false;
    scope = valid[CONST_REQUIREMENT] ? CONST_REQUIREMENT : CONST_MODIFIERS;
  }
  return valid[scope] && emit(l, scope);
}

static bool continues_operator(TSLexer *l, int32_t first);

static bool unsafe_prefix(TSLexer *l) {
  l->mark_end(l);
  Layout layout = skip_layout(l, false);
  if (layout.incomplete || layout.newline) return false;
  if (layout.slash)
    return layout.separated &&
      !continues_operator(l, '/') &&
      emit(l, UNSAFE_PREFIX);
  int32_t first = l->lookahead;
  if (take(l, ':')) return l->lookahead == ':' && emit(l, UNSAFE_PREFIX);
  if (l->eof(l) || one_of(first, ")]},")) return false;
  if (first == '{') return emit(l, AMBIGUOUS_UNSAFE);
  if (first == '(' || first == '[')
    return layout.separated && emit(l, UNSAFE_PREFIX);
  if (first == '.' || op_head(first)) {
    if (!layout.separated) return false;
    advance(l);
    if (first == '-' && l->lookahead == '>') return false;
    return !continues_operator(l, first) && emit(l, UNSAFE_PREFIX);
  }
  Keyword word;
  if (read_keyword(l, word)) {
    if (!strcmp(word, "async")) return emit(l, AMBIGUOUS_UNSAFE);
    if (
      !strcmp(word, "in") ||
      !strcmp(word, "throws") ||
      !strcmp(word, "rethrows")
    )
      return false;
  }
  return emit(l, UNSAFE_PREFIX);
}

static bool keyword_label(TSLexer *l, const char *word) {
  static const char *const contextual[] = {"any", "await", "some"};
  bool keyword = contains(word, contextual, COUNT_OF(contextual)) ||
    contains(word, reserved_words, COUNT_OF(reserved_words));
  if (!keyword || !strcmp(word, "inout") || !strcmp(word, "_")) return false;
  l->mark_end(l);
  return skip_gap(l) &&
    take(l, ':') &&
    l->lookahead != ':' &&
    emit(l, KEYWORD_LABEL);
}

static bool existential_operand(TSLexer *l) {
  Layout layout = skip_layout(l, false);
  if (layout.slash || layout.incomplete || layout.newline) return false;
  Keyword word;
  return (take(l, '~') ? operator_ends(l)
                       : skip_name(l, word) &&
               !contains(word, reserved_words, COUNT_OF(reserved_words))) &&
    emit(l, BEFORE_TYPE_OPERAND);
}

static bool nonsending_detail(TSLexer *l) {
  return take(l, '(') &&
    skip_gap(l) &&
    take_word(l, "nonsending") &&
    skip_gap(l) &&
    take(l, ')');
}

static bool nonsending_operand(TSLexer *l) {
  if (!nonsending_detail(l) || !skip_gap(l)) return false;
  int32_t first = l->lookahead;
  Keyword word;
  return (first == '(' ||
           first == '[' ||
           first == '@' ||
           (skip_name(l, word) && type_name(word))) &&
    emit(l, BEFORE_TYPE_OPERAND);
}

static bool introduces_name(TSLexer *l, const char *word) {
  bool actor = !strcmp(word, "actor");
  Keyword next;
  return (actor || !strcmp(word, "macro")) &&
    skip_gap(l) &&
    skip_name(l, next) &&
    (!contains(next, reserved_words, COUNT_OF(reserved_words)) ||
      (actor && declaration_keyword(next)));
}

static bool read_modifiers(TSLexer *l, Keyword word, Modifiers *list) {
  static const char *const members[] = {"func", "let", "subscript", "var"};
  static const char *const others[] =
    {"associatedtype", "case", "deinit", "init"};
  Modifiers before_class = {0};
  for (unsigned kind; (kind = modifier(word));) {
    if (take(l, '(')) {
      if (!modifier_detail(l, kind, word)) return false;
      if (kind == ACCESS) {
        kind = SETTER_ACCESS;
        if (!strcmp(word, "open")) {
          list->call = !list->count;
          list->open_setter = true;
        }
      }
    }
    if (!list->class_keyword && !strcmp(word, "class")) {
      before_class = *list;
      list->class_keyword = true;
    }
    list->duplicate |= list->seen[kind];
    list->seen[kind] = true;
    /* Allow one of each modifier, plus 'class' and its name. */
    if (++list->count > COUNT_OF(list->seen) - 1 + 2) return false;
    if (!skip_gap(l)) return false;
    list->attribute = l->lookahead == '@';
    if (list->attribute) return true;
    if (!read_keyword(l, word)) word[0] = 0;
  }
  if (!list->count) return false;
  list->macro = !*word && take(l, '#') && expands_macro(l);
  if (list->class_keyword && list->macro) return false;
  list->member = list->macro || contains(word, members, COUNT_OF(members));
  if (list->class_keyword && !list->member) {
    *list = before_class;
    return list->count;
  }
  return list->member ||
    contains(word, others, COUNT_OF(others)) ||
    (declaration_keyword(word) && strcmp(word, "operator")) ||
    introduces_name(l, word);
}

static bool modifier_list(TSLexer *l, const bool *valid, Keyword word) {
  Modifiers list = {0};
  if (!read_modifiers(l, word, &list) || (list.call && valid[STRING_OPEN]))
    return false;
  if (list.count == 1 && list.seen[ASYNC] && !strcmp(word, "let")) return false;
  return modifier_scope(l, valid, &list, word) ||
    (valid[BEFORE_MODIFIERS] && emit(l, BEFORE_MODIFIERS));
}

static bool type_start(int32_t c) {
  return word_start(c) || one_of(c, "([`@~");
}

static bool type_starter(const char *word) {
  static const char *const starters[] = {"_", "inout", "let", "var"};
  return type_name(word) || contains(word, starters, COUNT_OF(starters));
}

static bool specifier_type_follows(TSLexer *l, bool tuple_start) {
  Keyword word;
  if (!skip_gap(l)) return false;
  if (tuple_start && (word_start(l->lookahead) || l->lookahead == '`'))
    return take_word(l, "inout");
  if (!word_start(l->lookahead)) return type_start(l->lookahead);
  return !read_keyword(l, word) || type_starter(word);
}

enum TypeSpecifier {
  TYPE_CONST = 1,
  TYPE_INOUT = 2,
  TYPE_BORROWING = 4,
  TYPE_OTHER_OWNERSHIP = 8,
  TYPE_OWNERSHIP = TYPE_INOUT | TYPE_BORROWING | TYPE_OTHER_OWNERSHIP,
  TYPE_ISOLATED = 16,
  TYPE_SENDING = 32,
  TYPE_NONSENDING = 64
};

static unsigned type_specifier(const char *word) {
  if (!strcmp(word, "_const")) return TYPE_CONST;
  if (!strcmp(word, "inout")) return TYPE_INOUT;
  if (!strcmp(word, "borrowing")) return TYPE_BORROWING;
  if (
    !strcmp(word, "consuming") ||
    !strcmp(word, "__owned") ||
    !strcmp(word, "__shared")
  )
    return TYPE_OTHER_OWNERSHIP;
  if (!strcmp(word, "isolated")) return TYPE_ISOLATED;
  if (!strcmp(word, "sending")) return TYPE_SENDING;
  if (!strcmp(word, "nonisolated")) return TYPE_NONSENDING;
  return 0;
}

static unsigned
read_type_specifiers(TSLexer *l, const bool *valid, unsigned first) {
  unsigned seen = 0;
  unsigned current = first;
  while (current) {
    if (current == TYPE_NONSENDING) {
      if (l->lookahead != '(') break;
      if (!nonsending_detail(l)) return 0;
    }
    if (!skip_gap(l)) return 0;
    /* The last contextual word can itself be the type name. */
    if (!type_start(l->lookahead)) break;
    Keyword next;
    bool named = word_start(l->lookahead) || l->lookahead == '`';
    bool keyword = named && read_keyword(l, next);
    if (keyword && valid[INHERITANCE_SPECIFIERS] && !type_starter(next)) break;
    if (current & TYPE_OWNERSHIP) {
      if (seen & (TYPE_OWNERSHIP | TYPE_SENDING)) return 0;
    } else if (current != TYPE_CONST && (seen & current)) return 0;
    if (current == TYPE_SENDING && (seen & TYPE_BORROWING)) return 0;
    seen |= current;
    unsigned following = keyword ? type_specifier(next) : 0;
    if (current == TYPE_CONST && valid[KEYWORD_LABEL] && named) {
      if (seen == TYPE_CONST && following != TYPE_INOUT) return 0;
      if (
        !valid[OPERAND_SPECIFIERS] &&
        first == TYPE_INOUT &&
        seen == (TYPE_INOUT | TYPE_CONST)
      )
        return 0;
    }
    if (
      valid[OPERAND_SPECIFIERS] &&
      seen == TYPE_NONSENDING &&
      following == TYPE_INOUT
    )
      return 0;
    current = following;
  }
  return seen;
}

static bool
scan_type_specifiers(TSLexer *l, const bool *valid, unsigned first) {
  unsigned seen = read_type_specifiers(l, valid, first);
  if (!seen) return false;
  if (valid[INHERITANCE_SPECIFIERS])
    return !(seen & (TYPE_OWNERSHIP | TYPE_SENDING)) &&
      emit(l, INHERITANCE_SPECIFIERS);
  if (!(seen & (TYPE_OWNERSHIP | TYPE_ISOLATED | TYPE_SENDING))) {
    enum Token token =
      first == TYPE_CONST ? BEFORE_CONST_TYPE : BEFORE_TYPE_MODIFIER;
    return valid[token] && emit(l, token);
  }
  if (
    valid[OPERAND_SPECIFIERS] &&
    (first == TYPE_INOUT || first == TYPE_NONSENDING)
  )
    return emit(l, OPERAND_SPECIFIERS);
  /* Inside parentheses the same element can start a function type.
   * Preserve the narrowest context required by its specifiers. */
  if (!(seen & TYPE_OWNERSHIP)) {
    if (valid[RESULT_SPECIFIERS] && !(seen & TYPE_ISOLATED))
      return emit(l, RESULT_SPECIFIERS);
    if (valid[SUBSCRIPT_SPECIFIERS]) return emit(l, SUBSCRIPT_SPECIFIERS);
  }
  if (valid[INOUT_SPECIFIERS] && (seen & TYPE_INOUT)) {
    bool defaultable =
      (seen & TYPE_CONST) || ((seen & TYPE_ISOLATED) && (seen & TYPE_SENDING));
    if (defaultable && valid[DEFAULTABLE_INOUT_SPECIFIERS])
      return emit(l, DEFAULTABLE_INOUT_SPECIFIERS);
    return emit(l, INOUT_SPECIFIERS);
  }
  return valid[PARAMETER_SPECIFIERS] && emit(l, PARAMETER_SPECIFIERS);
}

static bool word_prefix(TSLexer *l, const bool *valid) {
  l->mark_end(l);
  Keyword word;
  bool initial = l->lookahead >= 128;
  if (!read_keyword(l, word))
    return valid[SUPPLEMENTARY_WORD] && supplementary_word(l, initial);
  if (valid[CONST_MODIFIER] && !strcmp(word, "_const"))
    return finish(l, CONST_MODIFIER);
  if (valid[INHERITANCE_AT] && !strcmp(word, "nonisolated")) {
    /* After an attribute, parentheses begin the inherited type. */
    if (!valid[INHERITANCE_SPECIFIERS] && !valid[BEFORE_CONST_TYPE])
      return emit(l, BEFORE_TYPE_MODIFIER);
    if (l->lookahead != '(')
      return skip_gap(l) &&
        l->lookahead != '(' &&
        emit(l, BEFORE_TYPE_MODIFIER);
  }
  if (
    valid[PARAMETER_SPECIFIERS] ||
    valid[SUBSCRIPT_SPECIFIERS] ||
    valid[RESULT_SPECIFIERS] ||
    valid[INHERITANCE_SPECIFIERS] ||
    valid[OPERAND_SPECIFIERS]
  ) {
    unsigned first = type_specifier(word);
    if (first) return scan_type_specifiers(l, valid, first);
  }
  if (valid[BEFORE_CONST_TYPE] && !strcmp(word, "_const")) {
    return specifier_type_follows(l, valid[KEYWORD_LABEL]) &&
      emit(l, BEFORE_CONST_TYPE);
  }
  if (valid[SOME_NAME] && !valid[BEFORE_TYPE_MODIFIER] && !strcmp(word, "some"))
    return finish(l, SOME_NAME);
  if (valid[UNSAFE_PREFIX] && !strcmp(word, "unsafe")) return unsafe_prefix(l);
  if (valid[BEFORE_TYPE_OPERAND]) {
    if (!strcmp(word, "any")) return existential_operand(l);
    if (!strcmp(word, "nonisolated") && !valid[DECLARATION_AT])
      return nonsending_operand(l);
  }
  if (valid[BEFORE_TYPE_MODIFIER] && !valid[STRING_OPEN]) {
    if (!strcmp(word, "nonisolated"))
      return read_type_specifiers(l, valid, TYPE_NONSENDING) &&
        emit(l, BEFORE_TYPE_MODIFIER);
    if (!strcmp(word, "each"))
      return l->lookahead == '(' && emit(l, BEFORE_TYPE_MODIFIER);
  }
  if (valid[KEYWORD_LABEL]) return keyword_label(l, word);
  return modifier_list(l, valid, word);
}

static bool declaration_modifiers(const bool *valid) {
  return valid[LOCAL_MODIFIERS] ||
    valid[FILE_MODIFIERS] ||
    valid[ATTRIBUTED_FILE_MODIFIERS] ||
    valid[MEMBER_MODIFIERS] ||
    valid[CLASS_MODIFIERS];
}

static bool read_name(TSLexer *l, Keyword name, bool *escaped) {
  *escaped = take(l, '`');
  if (!*escaped && !word_continuation(l->lookahead)) return false;
  bool simple = read_keyword(l, name);
  if (*escaped) {
    if (l->lookahead != '`') simple = false;
    while (!l->eof(l) && !eol(l->lookahead) && l->lookahead != '`') advance(l);
    if (!take(l, '`')) return false;
  } else if (!simple) {
    while (word_continuation(l->lookahead)) advance(l);
  }
  if (!simple) name[0] = 0;
  return true;
}

static bool attribute_name(TSLexer *l, Keyword name, bool *escaped) {
  return read_name(l, name, escaped) &&
    (*escaped ||
      !strcmp(name, "rethrows") ||
      !contains(name, reserved_words, COUNT_OF(reserved_words)));
}

static bool bare_attribute(const char *name) {
  return !strcmp(name, "Sendable") || !strcmp(name, "concurrent");
}

static bool attribute_at(TSLexer *l, const bool *valid) {
  static const char *const declaration_only[] = {
    "discardableResult",
    "dynamicCallable",
    "dynamicMemberLookup",
    "frozen",
    "GKInspectable",
    "globalActor",
    "inlinable",
    "main",
    "nonobjc",
    "NSApplicationMain",
    "NSCopying",
    "NSManaged",
    "objcMembers",
    "propertyWrapper",
    "resultBuilder",
    "rethrows",
    "requires_stored_property_inits",
    "testable",
    "UIApplicationMain",
    "usableFromInline",
    "warn_unqualified_access",
    "IBOutlet",
    "IBDesignable",
    "IBAction",
    "IBInspectable",
    "IBSegueAction"
  };
  static const char *const inherited[] =
    {"unchecked", "retroactive", "nonisolated", "preconcurrency"};
  static const struct {
    const char *name;
    enum Token token;
  } with_arguments[] = {
    {"objc", OBJC_AT},
    {"inline", INLINE_AT},
    {"export", EXPORT_AT},
    {"attached", ATTACHED_AT},
    {"freestanding", FREESTANDING_AT},
    {"available", AVAILABLE_AT},
    {"backDeployed", BACK_DEPLOYED_AT},
    {"_documentation", DOCUMENTATION_AT},
    {"_originallyDefinedIn", ORIGINALLY_DEFINED_IN_AT},
    {"isolated", ISOLATED_AT},
    {"convention", CONVENTION_AT}
  };
  l->mark_end(l);
  bool escaped;
  Keyword name;
  if (!attribute_name(l, name, &escaped)) return false;
  if (
    !escaped &&
    (!strcmp(name, "each") || !strcmp(name, "some") || !strcmp(name, "any"))
  )
    return emit(l, PREFIXED_TYPE_AT);
  Layout layout = skip_layout(l, false);
  if (layout.separated && l->lookahead == '(' && declaration_modifiers(valid))
    return finish(l, UNEXPECTED);
  if (!name[0]) return emit(l, ATTRIBUTE_AT);
  bool bare = bare_attribute(name);
  /* In type position, @concurrent ends before a following module selector. */
  if (!layout.slash && !layout.incomplete && take(l, ':') && take(l, ':'))
    return !(bare && valid[CONVENTION_AT]) && emit(l, ATTRIBUTE_AT);
  if (bare) return emit(l, BARE_ATTRIBUTE_AT);
  if (!strcmp(name, "noescape")) return false;
  if (!escaped && !strcmp(name, "sending"))
    return !specifier_type_follows(l, false) && emit(l, ATTRIBUTE_AT);
  if (!strcmp(name, "abi")) {
    enum Token token = valid[CLASS_MODIFIERS] ? CLASS_ABI_AT
      : valid[MEMBER_MODIFIERS]               ? MEMBER_ABI_AT
                                              : FILE_ABI_AT;
    return valid[token] && emit(l, token);
  }
  for (unsigned i = 0; i < COUNT_OF(with_arguments); ++i) {
    if (!strcmp(name, with_arguments[i].name)) {
      enum Token token = with_arguments[i].token;
      return valid[token] && emit(l, token);
    }
  }
  if (!strcmp(name, "escaping"))
    return valid[ESCAPING_AT] && emit(l, ESCAPING_AT);
  if (!strcmp(name, "autoclosure"))
    return valid[AUTOCLOSURE_AT] && emit(l, AUTOCLOSURE_AT);
  if (contains(name, inherited, COUNT_OF(inherited))) {
    if (valid[INHERITANCE_AT]) return emit(l, INHERITANCE_AT);
    return !strcmp(name, "preconcurrency") &&
      valid[DECLARATION_AT] &&
      emit(l, DECLARATION_AT);
  }
  if (contains(name, declaration_only, COUNT_OF(declaration_only)))
    return valid[DECLARATION_AT] && emit(l, DECLARATION_AT);
  if (!escaped && !strcmp(name, "unknown"))
    return valid[CONVENTION_AT] && emit(l, ATTRIBUTE_AT);
  unsigned kind = modifier(name);
  return (!kind || kind == STORAGE) && emit(l, ATTRIBUTE_AT);
}

static bool closure_after_colon(TSLexer *l, const char *word) {
  return strcmp(word, "default") &&
    strcmp(word, "inout") &&
    skip_gap(l) &&
    l->lookahead == '{';
}

static bool labels_closure(TSLexer *l, const char *word) {
  return skip_gap(l) && take(l, ':') && closure_after_colon(l, word);
}

static bool member_branch(TSLexer *l) {
  for (;;) {
    Layout layout = skip_layout(l, false);
    if (layout.incomplete || l->eof(l)) return false;
    if (layout.newline) {
      if (!take(l, '#')) break;
      if (!take_word(l, "if")) return false;
    } else if (!layout.slash) advance(l);
  }
  return take(l, '.') &&
    skip_gap(l) &&
    (l->lookahead == '`' || word_continuation(l->lookahead));
}

typedef struct {
  Keyword word;
  bool name;
  bool statement;
  bool conditional;
  bool closure_label;
  bool effect;
  bool member;
} LineStart;

static LineStart line_start(TSLexer *l) {
  static const char *const starters[] = {
    "break",
    "case",
    "continue",
    "default",
    "defer",
    "do",
    "fallthrough",
    "for",
    "guard",
    "return",
    "throw",
    "while"
  };
  LineStart start = {.statement = l->lookahead == '@'};
  Keyword next;
  if (take(l, '#')) {
    if (read_keyword(l, next)) {
      start.statement = directive(next) || diagnostic(next);
      start.member = !strcmp(next, "if") && member_branch(l);
    }
    return start;
  }
  const char *word = start.word;
  start.name = skip_name(l, start.word);
  if (!start.name) return start;
  start.conditional = !strcmp(word, "if") || !strcmp(word, "switch");
  start.statement =
    declaration_keyword(word) || contains(word, starters, COUNT_OF(starters));
  bool attached = l->lookahead == '(';
  Layout layout = skip_layout(l, false);
  if (layout.incomplete || layout.slash) return start;
  if (take(l, ':')) {
    if (l->lookahead == ':') return start;
    start.statement |= !start.conditional;
    start.closure_label = closure_after_colon(l, word);
    return start;
  }
  if (start.statement || (l->lookahead == '(' && !attached)) return start;
  if (!strcmp(word, "repeat")) start.statement = l->lookahead == '{';
  else if (!strcmp(word, "discard"))
    start.statement = !layout.newline &&
      skip_name(l, next) &&
      strcmp(next, "as") &&
      strcmp(next, "is");
  else if (modifier(word)) {
    Modifiers list = {0};
    memcpy(next, word, sizeof(next));
    start.statement = read_modifiers(l, next, &list) && !list.call;
    start.effect =
      !strcmp(word, "async") && (!strcmp(next, "throws") || skip_arrow(l));
  } else start.statement = introduces_name(l, word);
  return start;
}

static bool follows_specialization(TSLexer *l) {
  Layout layout = skip_layout(l, false);
  if (layout.incomplete || layout.slash) return false;
  if (l->eof(l)) return true;
  int32_t c = l->lookahead;
  if (c == '(' || c == '[') return !layout.newline;
  if (take(l, '.')) return l->lookahead != '.' && operator_ends(l);
  if (layout.separated && take(l, '&')) return right_space(l);
  if (one_of(c, ")]{},;:") || (!layout.separated && (c == '!' || c == '?')))
    return true;
  if (!layout.newline) return false;
  LineStart start = line_start(l);
  return start.statement || start.conditional;
}

enum { MAX_TYPE_DEPTH = 256 };

typedef enum {
  NO_TYPE,
  PLAIN_TYPE,
  VARIADIC_TYPE,
  COUNT_TYPE,
  KEY_TYPE
} TypeEnd;

static TypeEnd skip_type(TSLexer *l, unsigned depth);
static TypeEnd skip_constraint(TSLexer *l, unsigned depth, bool contextual);
static bool skip_tuple_type(TSLexer *l, unsigned depth);
static bool skip_bracket_type(TSLexer *l, unsigned depth);

typedef enum { GROUPS, INLINE_GROUPS, BRACES } GroupMode;

static bool read_group(TSLexer *l, unsigned depth, GroupMode mode, Keyword end);

static bool
skip_string(TSLexer *l, uint32_t hashes, unsigned depth, bool check) {
  unsigned quotes = 0;
  while (quotes < 3 && take(l, '"')) ++quotes;
  bool multiline = quotes == 3 && eol(l->lookahead);
  if (!multiline && quotes > 1 && take_hashes(l, hashes)) return true;
  while (!l->eof(l) && (multiline || !eol(l->lookahead))) {
    if (take(l, '\\')) {
      if (!take_hashes(l, hashes)) continue;
      if (take(l, '(')) {
        if (!read_group(l, depth, multiline ? GROUPS : INLINE_GROUPS, NULL))
          return false;
      } else if (l->eof(l) || (!multiline && eol(l->lookahead))) return false;
      else if (check) {
        if (multiline && (eol(l->lookahead) || blank(l->lookahead))) {
          while (blank(l->lookahead)) advance(l);
          if (!eol(l->lookahead)) return false;
        } else if (!escaped_character(l)) return false;
      } else advance(l);
    } else if (take(l, '"')) {
      quotes = 1;
      while ((hashes || (multiline && quotes < 3)) && take(l, '"')) ++quotes;
      if ((!multiline || quotes >= 3) && take_hashes(l, hashes)) return true;
    } else advance(l);
  }
  return false;
}

static bool
read_group(TSLexer *l, unsigned depth, GroupMode mode, Keyword end) {
  if (!depth--) return false;
  unsigned open = 1;
  bool operand = false;
  int32_t previous = 0;
  for (int32_t c; !l->eof(l); previous = c) {
    if (mode == INLINE_GROUPS && eol(l->lookahead)) return false;
    uint32_t hashes = 0;
    while (take(l, '#')) ++hashes;
    c = l->lookahead;
    if (end && hashes == 1 && c == 'e') {
      if (read_keyword(l, end) && directive(end)) return true;
      end[0] = 0;
      continue;
    }
    if (c == '"') {
      if (!skip_string(l, hashes, depth, false)) return false;
      operand = true;
    } else if (c == '`') {
      Keyword word;
      if (!skip_name(l, word)) return false;
      operand = true;
    } else if (take(l, '/')) {
      if (hashes) {
        if (!extended_regex(NULL, l, hashes, NULL)) return false;
        operand = true;
      } else if (take(l, '/')) {
        while (!l->eof(l) && !eol(l->lookahead)) advance(l);
      } else if (take(l, '*')) {
        bool newline = false;
        if (!block_comment_body(NULL, l, &newline)) return false;
      } else if (mode == BRACES || operand || right_space(l)) operand = false;
      else if (!(operand = bare_regex(l))) return false;
    } else {
      advance(l);
      if (c == '{' || (mode != BRACES && (c == '(' || c == '['))) ++open;
      bool close = c == '}' || (mode != BRACES && (c == ')' || c == ']'));
      if (close && !--open) return true;
      bool postfix = operand && !space(previous) && (c == '!' || c == '?');
      if (!space(c)) operand = close || postfix || word_continuation(c);
    }
  }
  return false;
}

static bool skip_group(TSLexer *l, unsigned depth) {
  return read_group(l, depth, GROUPS, NULL);
}

enum {
  UNMATCHED = 1,
  MATCHED = 2,
  VERSION_UNMATCHED = 4,
  VERSION_MATCHED = 8,
  PREVIOUS_MATCH = 16,
  PREVIOUS_VERSION = 32,
  ATTRIBUTE_LIST = 64,
  ITEM_LIST = 128,
};

static const unsigned swift_version[] = {6, 4, 4};

static bool decimal_component(TSLexer *l, uint64_t limit, uint64_t *value) {
  if (digit_value(l->lookahead) >= 10) return false;
  *value = 0;
  do {
    unsigned digit = digit_value(l->lookahead);
    if (*value > (limit - digit) / 10) return false;
    *value = *value * 10 + digit;
    advance(l);
  } while (digit_value(l->lookahead) < 10);
  return true;
}

/* A build such as 6004.*.4 compares as Swift 6.4.4. */
static unsigned compiler_build(TSLexer *l) {
  uint32_t hashes = 0;
  while (take(l, '#')) ++hashes;
  if (!take(l, '"')) return 0;
  uint64_t parts[5] = {0};
  unsigned count = 0;
  do {
    if (count == COUNT_OF(parts)) return 0;
    if (count == 1) {
      if (one_of(l->lookahead, ".\"")) return 0;
      while (!l->eof(l) && !eol(l->lookahead) && !one_of(l->lookahead, ".\""))
        advance(l);
      parts[1] = parts[0] % 1000;
    } else {
      take(l, '+');
      if (!decimal_component(l, count ? 999 : 9223371, &parts[count])) return 0;
    }
    ++count;
  } while (take(l, '.'));
  if (!take(l, '"') || !take_hashes(l, hashes)) return 0;
  parts[0] /= 1000;
  for (unsigned i = 0; i < count; ++i) {
    unsigned current = i < COUNT_OF(swift_version) ? swift_version[i] : 0;
    if (parts[i] != current)
      return parts[i] < current ? VERSION_MATCHED : VERSION_UNMATCHED;
  }
  return VERSION_MATCHED;
}

static unsigned version_condition(TSLexer *l) {
  bool less = take(l, '<');
  if (!less && !take_text(l, ">=")) return 0;
  int order = 0;
  unsigned index = 0;
  do {
    if (digit_value(l->lookahead) >= 10) return 0;
    unsigned part = 0;
    unsigned current =
      index < COUNT_OF(swift_version) ? swift_version[index] : 0;
    while (digit_value(l->lookahead) < 10) {
      if (part <= current) part = part * 10 + digit_value(l->lookahead);
      advance(l);
    }
    if (!order && part != current) order = part < current ? -1 : 1;
    ++index;
  } while (take(l, '.'));
  for (; !order && index < COUNT_OF(swift_version); ++index)
    if (swift_version[index]) order = -1;
  return less == (order > 0) ? VERSION_MATCHED : VERSION_UNMATCHED;
}

static bool bit_width(TSLexer *l) {
  bool quoted = take(l, '`');
  if (!take(l, '_') || digit_value(l->lookahead) >= 10) return false;
  do advance(l);
  while (digit_value(l->lookahead) < 10);
  return quoted ? take(l, '`') : !word_continuation(l->lookahead);
}

static bool availability_platform(TSLexer *l) {
  static const char *const platforms[] = {
    "iOS",
    "iOSApplicationExtension",
    "macOS",
    "macOSApplicationExtension",
    "OSX",
    "OSXApplicationExtension",
    "macCatalyst",
    "macCatalystApplicationExtension",
    "tvOS",
    "tvOSApplicationExtension",
    "visionOS",
    "visionOSApplicationExtension",
    "watchOS",
    "watchOSApplicationExtension",
    "DriverKit",
    "Windows",
    "Android",
    "FreeBSD",
    "OpenBSD"
  };
  Keyword name;
  bool escaped;
  if (
    !read_name(l, name, &escaped) ||
    !strcmp(name, "swift") ||
    !strcmp(name, "_PackageDescription") ||
    !strcmp(name, "Swift")
  )
    return false;
  return !contains(name, platforms, COUNT_OF(platforms)) ||
    (skip_gap(l) && digit_value(l->lookahead) < 10);
}

static bool argument_version(TSLexer *l, bool labeled) {
  if (labeled) {
    Keyword label;
    if (
      !read_keyword(l, label) ||
      (strcmp(label, "_version") && strcmp(label, "_underlyingVersion")) ||
      !skip_gap(l) ||
      !take(l, ':') ||
      !skip_gap(l) ||
      digit_value(l->lookahead) >= 10
    )
      return false;
  }
  while (digit_value(l->lookahead) < 10) advance(l);
  if (!labeled && l->lookahead != '.') return false;
  while (take(l, '.')) {
    if (digit_value(l->lookahead) >= 10) return false;
    do advance(l);
    while (digit_value(l->lookahead) < 10);
  }
  return labeled ? skip_gap(l) && one_of(l->lookahead, ",)")
                 : !word_continuation(l->lookahead);
}

static void clear_unchecked(Scanner *s) {
  if (s->unchecked_bytes) s->bytes -= 4 + s->unchecked_bytes;
  s->operand = s->unchecked_bytes = 0;
}

/* The condition lookahead and the grammar visit operands in infix order. */
static bool mark_unchecked(Scanner *s, unsigned operand) {
  unsigned size = operand / 8 + 1;
  unsigned extra = size - s->unchecked_bytes + (s->unchecked_bytes ? 0 : 4);
  if (s->bytes + extra > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) return false;
  memset(s->unchecked + s->unchecked_bytes, 0, size - s->unchecked_bytes);
  s->unchecked[size - 1] |= (uint8_t)(1U << (operand % 8));
  s->unchecked_bytes = (uint16_t)size;
  s->bytes += (uint16_t)extra;
  return true;
}

static unsigned
condition_atom(TSLexer *l, bool unchecked, bool *newline, bool *call) {
  Keyword name = {0};
  bool quoted = take(l, '`');
  bool known = read_keyword(l, name);
  if (quoted) {
    while (!l->eof(l) && !eol(l->lookahead) && l->lookahead != '`') {
      known = false;
      advance(l);
    }
    if (!take(l, '`')) return 0;
  } else if (!known) {
    if (!word_continuation(l->lookahead)) return 0;
    while (word_continuation(l->lookahead)) advance(l);
  }
  *newline = read_layout(l, false, true).newline;
  while (!*newline && take(l, '.')) {
    known = false;
    if (!skip_gap(l) || !skip_name(l, name)) return 0;
    *newline = read_layout(l, false, true).newline;
  }
  if (!*newline && take(l, '(')) {
    bool compiler = known && !strcmp(name, "_compiler_version");
    if (
      compiler ||
      (known && (!strcmp(name, "swift") || !strcmp(name, "compiler")))
    ) {
      if (!skip_gap(l)) return 0;
      unsigned value = compiler && !unchecked && one_of(l->lookahead, "#\"")
        ? compiler_build(l)
        : version_condition(l);
      if (
        value && skip_gap(l) && (!take(l, ',') || skip_gap(l)) && take(l, ')')
      )
        return value;
    }
    *call = true;
    return skip_group(l, MAX_TYPE_DEPTH) ? UNMATCHED | MATCHED : 0;
  }
  return known && !quoted && !strcmp(name, "true") ? MATCHED : UNMATCHED;
}

static unsigned combine_conditions(unsigned left, unsigned right, bool and_op) {
  if (!left) return right;
  unsigned result = 0;
  for (unsigned a = UNMATCHED; a <= VERSION_MATCHED; a <<= 1) {
    if (!(left & a)) continue;
    bool match = a == MATCHED || a == VERSION_MATCHED;
    if (!and_op && match) {
      result |= a;
      continue;
    }
    for (unsigned b = UNMATCHED; b <= VERSION_MATCHED; b <<= 1) {
      if (!(right & b)) continue;
      bool version = and_op
        ? (a >= VERSION_UNMATCHED || b >= VERSION_UNMATCHED)
        : (a >= VERSION_UNMATCHED && b >= VERSION_UNMATCHED);
      bool value = (!and_op || match) && (b == MATCHED || b == VERSION_MATCHED);
      result |= (value ? MATCHED : UNMATCHED) << (version ? 2 : 0);
    }
  }
  return result;
}

static unsigned condition_value(
  Scanner *s,
  TSLexer *l,
  unsigned depth,
  bool inactive,
  unsigned *operand
) {
  unsigned disjunction = 0, conjunction = 0;
  for (;;) {
    if (!skip_gap(l)) return 0;
    bool negate = take(l, '!');
    bool newline = false;
    bool unchecked = inactive ||
      disjunction == VERSION_MATCHED ||
      conjunction == VERSION_UNMATCHED;
    unsigned value;
    if (take(l, '(')) {
      if (!depth) return 0;
      value = condition_value(s, l, depth - 1, unchecked, operand);
      if (!take(l, ')')) return 0;
    } else {
      bool call = false;
      value = condition_atom(l, unchecked, &newline, &call);
      if (unchecked && call && !mark_unchecked(s, *operand)) return 0;
    }
    if (!value) return 0;
    if (negate)
      value = ((value & (MATCHED | VERSION_MATCHED)) >> 1) |
        ((value & (UNMATCHED | VERSION_UNMATCHED)) << 1);
    conjunction = combine_conditions(conjunction, value, true);
    bool top = depth == MAX_TYPE_DEPTH;
    if (top && (newline || read_layout(l, false, true).newline))
      return combine_conditions(disjunction, conjunction, false);
    if (!top && !skip_gap(l)) return 0;
    if (take(l, '&')) {
      if (!take(l, '&')) return 0;
      ++*operand;
      continue;
    }
    disjunction = combine_conditions(disjunction, conjunction, false);
    if (!take(l, '|')) return disjunction;
    if (!take(l, '|')) return 0;
    ++*operand;
    conjunction = 0;
  }
}

static void select_branch(Scanner *s, unsigned condition) {
  unsigned outer = s->levels > 1 ? s->branches[s->levels - 2] : MATCHED;
  uint8_t *branch = &s->branches[s->levels - 1];
  unsigned previous = *branch;
  unsigned next = previous & (ATTRIBUTE_LIST | ITEM_LIST);
  if (previous & (MATCHED | PREVIOUS_MATCH)) next |= PREVIOUS_MATCH;
  if (previous & (VERSION_MATCHED | PREVIOUS_VERSION)) next |= PREVIOUS_VERSION;
  if (previous & (UNMATCHED | VERSION_UNMATCHED)) {
    if (outer & (MATCHED | VERSION_MATCHED)) next |= condition;
    if (
      outer &
      (UNMATCHED | VERSION_UNMATCHED | PREVIOUS_MATCH | PREVIOUS_VERSION)
    ) {
      if (condition & (MATCHED | UNMATCHED)) next |= UNMATCHED;
      if (condition & (VERSION_MATCHED | VERSION_UNMATCHED))
        next |= VERSION_UNMATCHED;
    }
  }
  *branch = (uint8_t)next;
}

static bool start_condition(Scanner *s, TSLexer *l, enum Token token) {
  l->mark_end(l);
  if (token == IF_CONDITION) {
    unsigned size = s->levels ? 1 : 3;
    if (s->bytes + size > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) return false;
    s->bytes += (uint16_t)size;
    s->branches[s->levels++] = UNMATCHED;
  } else if (!s->levels) return false;
  clear_unchecked(s);
  bool inactive = s->levels > 1 &&
    !(s->branches[s->levels - 2] & (MATCHED | VERSION_MATCHED));
  unsigned operand = 0;
  unsigned value = condition_value(s, l, MAX_TYPE_DEPTH, inactive, &operand);
  select_branch(s, value ? value : MATCHED | UNMATCHED);
  return emit(l, token);
}

static bool skip_branch(const Scanner *s) {
  return s->levels &&
    !(s->branches[s->levels - 1] &
      (UNMATCHED | MATCHED | VERSION_MATCHED | PREVIOUS_MATCH));
}

static bool read_attribute(TSLexer *l, unsigned depth, bool type, Keyword end);

static bool conditional_attributes(TSLexer *l) {
  unsigned depth = 0;
  bool attribute = false;
  while (skip_gap(l)) {
    Keyword word = {0};
    if (take(l, '@')) {
      attribute = true;
      if (!read_attribute(l, MAX_TYPE_DEPTH, false, word)) return false;
      if (!*word) continue;
    } else if (!take(l, '#') || !read_keyword(l, word)) return false;
    if (!strcmp(word, "endif")) {
      if (!depth) return attribute;
      --depth;
    } else if (!strcmp(word, "if") || !strcmp(word, "elseif")) {
      if (!strcmp(word, "if")) ++depth;
      while (!l->eof(l) && !eol(l->lookahead)) advance(l);
    } else if (strcmp(word, "else")) return false;
  }
  return false;
}

static bool directive_end(Scanner *s, TSLexer *l, enum Token end) {
  clear_unchecked(s);
  if (s->levels && end == ELSE_END) {
    unsigned previous = s->branches[s->levels - 1];
    unsigned value = 0;
    if (previous & UNMATCHED) value |= MATCHED;
    if (previous & VERSION_UNMATCHED) value |= VERSION_MATCHED;
    select_branch(s, value);
  } else if (s->levels && end == ENDIF_END) {
    --s->levels;
    s->bytes -= s->levels ? 1 : 3;
  }
  l->mark_end(l);
  if (end != ENDIF_END && skip_branch(s)) {
    uint8_t *branch = &s->branches[s->levels - 1];
    if (!(*branch & (ATTRIBUTE_LIST | ITEM_LIST)))
      *branch |= conditional_attributes(l) ? ATTRIBUTE_LIST : ITEM_LIST;
  }
  return emit(l, end);
}

// An inactive branch is one token. Its nested syntax may be incomplete, but
// the text consumed by the lookahead routines still has to decode.
typedef struct {
  TSLexer lexer;
  TSLexer *source;
  bool high, invalid, invalid_at_end;
} InactiveInput;

static void inactive_advance(TSLexer *l, bool skip) {
  InactiveInput *in = (InactiveInput *)l;
  int32_t c = l->lookahead;
  if (c < 0 || in->high != between(c, 0xdc00, 0xdfff)) in->invalid = true;
  in->high = between(c, 0xd800, 0xdbff);
  in->source->advance(in->source, skip);
  l->lookahead = in->source->lookahead;
}

static bool inactive_eof(const TSLexer *l) {
  const InactiveInput *in = (const InactiveInput *)l;
  return in->source->eof(in->source);
}

static void inactive_mark_end(TSLexer *l) {
  InactiveInput *in = (InactiveInput *)l;
  in->invalid_at_end = in->invalid || in->high;
  in->source->mark_end(in->source);
}

static bool inactive_code(Scanner *s, TSLexer *source, const bool *valid) {
  InactiveInput input = {
    .lexer =
      {.lookahead = source->lookahead,
        .advance = inactive_advance,
        .mark_end = inactive_mark_end,
        .eof = inactive_eof},
    .source = source,
  };
  TSLexer *l = &input.lexer;
  if (!l->eof(l) && space(l->lookahead)) {
    while (!l->eof(l) && space(l->lookahead)) {
      if (eol(l->lookahead)) {
        if (!scan_indentation(s, l, take_newline(l))) return false;
      } else advance(l);
    }
    s->trivia = NO_TRIVIA;
    return finish(source, CONTINUATION);
  }
  unsigned depth = 0;
  bool content = false, first = true;
  while (!l->eof(l)) {
    if (space(l->lookahead)) {
      advance(l);
      continue;
    }
    uint32_t hashes = 0;
    while (take(l, '#')) ++hashes;
    bool comment = false;
    if (l->lookahead == '"') {
      if (!skip_string(l, hashes, MAX_TYPE_DEPTH, first) && first)
        return finish(source, UNEXPECTED);
    } else if (hashes && take(l, '/')) {
      bool boundary = false;
      if (!extended_regex(NULL, l, hashes, depth || first ? NULL : &boundary)) {
        if (first) return finish(source, UNEXPECTED);
        if (boundary) break;
      }
    } else if (hashes) {
      Keyword word;
      if (read_keyword(l, word)) {
        if (!strcmp(word, "if")) ++depth;
        else if (!strcmp(word, "endif")) {
          if (!depth) break;
          --depth;
        } else if (!depth && (!strcmp(word, "else") || !strcmp(word, "elseif")))
          break;
      }
    } else if (take(l, '/')) {
      if (take(l, '/')) {
        comment = true;
        while (!l->eof(l) && !eol(l->lookahead)) advance(l);
      } else if (take(l, '*')) {
        comment = true;
        bool newline = false;
        if (!block_comment_body(s, l, &newline))
          return finish(source, UNEXPECTED);
      }
    } else if (l->lookahead == '`') {
      Keyword name;
      skip_name(l, name);
    } else advance(l);
    if (!comment) first = false;
    content = true;
    l->mark_end(l);
  }
  if (!content || input.invalid_at_end) return false;
  bool attribute = (s->branches[s->levels - 1] & ATTRIBUTE_LIST) != 0;
  enum Token token =
    attribute && valid[INACTIVE_ATTRIBUTE] ? INACTIVE_ATTRIBUTE : INACTIVE_CODE;
  return valid[token] && emit(source, token);
}

static TypeEnd skip_generic_argument(TSLexer *l, unsigned depth) {
  if (!skip_gap(l)) return NO_TYPE;
  if (!take(l, '-') && !between(l->lookahead, '0', '9'))
    return skip_type(l, depth);
  if (!between(l->lookahead, '0', '9')) return NO_TYPE;
  while (word_continuation(l->lookahead)) advance(l);
  if (!skip_gap(l)) return NO_TYPE;
  return l->lookahead == 'o' && take_word(l, "of") ? COUNT_TYPE : PLAIN_TYPE;
}

static bool
skip_generic_arguments(TSLexer *l, unsigned depth, bool after_slash) {
  if (!depth--) return false;
  do {
    Layout layout = skip_layout(l, after_slash);
    if (layout.slash || layout.incomplete) return false;
    if (take(l, '>')) return true;
    if (skip_generic_argument(l, depth) != PLAIN_TYPE) return false;
    after_slash = false;
  } while (take(l, ','));
  return take(l, '>');
}

static bool read_attribute(TSLexer *l, unsigned depth, bool type, Keyword end) {
  Keyword word;
  if (type && l->lookahead == '`') {
    bool escaped;
    if (!attribute_name(l, word, &escaped)) return false;
  } else if (
    !skip_name(l, word) ||
    contains(word, reserved_words, COUNT_OF(reserved_words))
  )
    return false;
  bool bare = type &&
    (bare_attribute(word) ||
      !strcmp(word, "autoclosure") ||
      !strcmp(word, "escaping"));
  for (;;) {
    Layout layout = skip_layout(l, false);
    if (layout.incomplete || layout.slash) return false;
    if (layout.separated && !one_of(l->lookahead, ":.")) return true;
    if (take(l, ':')) {
      if (!take(l, ':') || !skip_gap(l) || !skip_name(l, word)) return false;
      bare = false;
    }
    if (take(l, '<') && !skip_generic_arguments(l, depth, false)) return false;
    if (!take(l, '.')) break;
    if (
      !skip_gap(l) ||
      !skip_name(l, word) ||
      contains(word, reserved_words, COUNT_OF(reserved_words))
    )
      return false;
    bare = false;
  }
  return bare || !take(l, '(') || read_group(l, depth, GROUPS, end);
}

static bool skip_attribute(TSLexer *l, unsigned depth) {
  return read_attribute(l, depth, false, NULL);
}

static bool skip_effect(TSLexer *l, const char *word, unsigned depth) {
  static const char *const effects[] = {"async", "rethrows", "throws"};
  return contains(word, effects, COUNT_OF(effects)) &&
    skip_gap(l) &&
    (!take(l, '(') || skip_group(l, depth));
}

static TypeEnd
finish_type(TSLexer *l, unsigned depth, bool named, bool separated) {
  for (;;) {
    while (!separated && (take(l, '?') || take(l, '!'))) named = false;
    Layout layout = skip_layout(l, false);
    if (layout.slash || layout.incomplete) return NO_TYPE;
    separated |= layout.separated;
    Keyword word;
    switch (l->lookahead) {
      case ':':
        advance(l);
        if (!take(l, ':')) return KEY_TYPE;
        if (!named || !skip_gap(l) || !skip_name(l, word)) return NO_TYPE;
        separated = false;
        break;
      case '<':
        advance(l);
        if (!named || !skip_generic_arguments(l, depth, false)) return NO_TYPE;
        named = separated = false;
        break;
      case '.':
        advance(l);
        if (take(l, '.')) return take(l, '.') ? VARIADIC_TYPE : NO_TYPE;
        if (separated && !skip_gap(l)) return NO_TYPE;
        if (!skip_name(l, word) || !type_name(word)) return NO_TYPE;
        named = true;
        separated = false;
        break;
      case '&':
        advance(l);
        if (!operator_ends(l)) return NO_TYPE;
        if (
          comment_start(l) ? !skip_after_slash(l) : separated && !right_space(l)
        )
          return NO_TYPE;
        return depth ? skip_constraint(l, depth - 1, false) : NO_TYPE;
      case '-':
        if (!skip_arrow(l)) return NO_TYPE;
        return depth ? skip_type(l, depth - 1) : NO_TYPE;
      default:
        if (!word_start(l->lookahead)) return PLAIN_TYPE;
        if (!read_keyword(l, word)) return NO_TYPE;
        if (!strcmp(word, "of")) return COUNT_TYPE;
        if (!skip_effect(l, word, depth)) return NO_TYPE;
        named = false;
        separated = true;
    }
  }
}

static const char *const type_specifiers[] =
  {"inout", "nonisolated", "repeat", "sending"};
static const char *const type_operators[] = {"any", "each", "some"};

static TypeEnd
finish_name(TSLexer *l, const char *word, unsigned depth, bool separated) {
  bool placeholder = !strcmp(word, "_");
  return placeholder || type_name(word)
    ? finish_type(l, depth, !placeholder, separated)
    : NO_TYPE;
}

static TypeEnd skip_constraint(TSLexer *l, unsigned depth, bool contextual) {
  if (!skip_gap(l)) return NO_TYPE;
  if (take(l, '~')) contextual = true;
  if (take(l, '('))
    return skip_tuple_type(l, depth) ? finish_type(l, depth, false, false)
                                     : NO_TYPE;
  if (take(l, '['))
    return skip_bracket_type(l, depth) ? finish_type(l, depth, false, false)
                                       : NO_TYPE;
  Keyword word;
  return skip_name(l, word) &&
      (contextual || !contains(word, type_operators, COUNT_OF(type_operators)))
    ? finish_name(l, word, depth, false)
    : NO_TYPE;
}

static TypeEnd
finish_word(TSLexer *l, const char *word, unsigned depth, bool separated) {
  return contains(word, type_operators, COUNT_OF(type_operators))
    ? skip_constraint(l, depth, true)
    : finish_name(l, word, depth, separated);
}

static TypeEnd skip_tuple_element(TSLexer *l, unsigned depth) {
  static const char *const contextual[] =
    {"__owned", "__shared", "_const", "borrowing", "consuming", "isolated"};
  for (bool labeled = false;; labeled = true) {
    if (!skip_gap(l)) return NO_TYPE;
    if (!word_start(l->lookahead) && l->lookahead != '`')
      return skip_type(l, depth);
    Keyword word;
    if (!skip_name(l, word)) return NO_TYPE;
    Layout layout = skip_layout(l, false);
    if (layout.slash || layout.incomplete) return NO_TYPE;
    if (!labeled && take(l, ':')) {
      if (!take(l, ':')) continue;
      if (!skip_gap(l) || !skip_name(l, word)) return NO_TYPE;
      return finish_type(l, depth, true, false);
    }
    int32_t c = l->lookahead;
    bool named = word_start(c) || c == '`';
    if (
      contains(word, type_specifiers, COUNT_OF(type_specifiers)) ||
      (contains(word, contextual, COUNT_OF(contextual)) && type_start(c))
    )
      continue;
    if (
      labeled ||
      !named ||
      contains(word, type_operators, COUNT_OF(type_operators))
    )
      return finish_word(l, word, depth, layout.separated);
    if (!skip_name(l, word) || !skip_gap(l) || !take(l, ':')) return NO_TYPE;
  }
}

static bool skip_tuple_type(TSLexer *l, unsigned depth) {
  if (!depth--) return false;
  do {
    if (!skip_gap(l)) return false;
    if (take(l, ')')) return true;
    TypeEnd end = skip_tuple_element(l, depth);
    if (end != PLAIN_TYPE && (end != VARIADIC_TYPE || !skip_gap(l)))
      return false;
  } while (take(l, ','));
  return take(l, ')');
}

static bool skip_bracket_type(TSLexer *l, unsigned depth) {
  if (!depth--) return false;
  TypeEnd end = skip_generic_argument(l, depth);
  if (end == COUNT_TYPE) end = skip_generic_argument(l, depth);
  else if (end == KEY_TYPE || (end == PLAIN_TYPE && take(l, ':')))
    end = skip_type(l, depth);
  return end == PLAIN_TYPE && take(l, ']');
}

static TypeEnd skip_type(TSLexer *l, unsigned depth) {
  Keyword word;
  do {
    for (;;) {
      if (!skip_gap(l)) return NO_TYPE;
      if (!take(l, '@')) break;
      if (!read_attribute(l, depth, true, NULL)) return NO_TYPE;
    }
    if (!word_start(l->lookahead) && l->lookahead != '`')
      return skip_constraint(l, depth, false);
    if (!skip_name(l, word)) return NO_TYPE;
    if (!strcmp(word, "nonisolated") && take(l, '(') && !skip_group(l, depth))
      return NO_TYPE;
  } while (contains(word, type_specifiers, COUNT_OF(type_specifiers)));
  return finish_word(l, word, depth, false);
}

static bool generic_arguments_follow(TSLexer *l, bool after_slash) {
  return skip_generic_arguments(l, MAX_TYPE_DEPTH, after_slash) &&
    follows_specialization(l);
}

static bool key_path_separator_follows(TSLexer *l, bool expect_member) {
  bool specialized = false;
  for (;;) {
    Layout layout = skip_layout(l, false);
    if (layout.incomplete || layout.slash) return false;
    if (expect_member) {
      Keyword word;
      if (between(l->lookahead, '0', '9')) {
        while (word_continuation(l->lookahead)) advance(l);
      } else if (!skip_name(l, word)) return false;
      expect_member = false;
    } else if (take(l, '.')) {
      if (take(l, '.')) return !specialized;
      expect_member = true;
    } else if (take(l, ':')) {
      if (!take(l, ':')) return false;
      expect_member = true;
    } else if (take(l, '<')) {
      if (!skip_generic_arguments(l, MAX_TYPE_DEPTH, false)) return false;
      specialized = true;
      continue;
    } else if (!layout.newline && (take(l, '(') || take(l, '['))) {
      if (!skip_group(l, MAX_TYPE_DEPTH)) return false;
    } else if (layout.separated || (!take(l, '?') && !take(l, '!')))
      return false;
    specialized = false;
  }
}

static enum Token member_dot(TSLexer *l, const bool *valid, bool comment) {
  if (!valid[KEY_PATH_ROOT_DOT] || recovering(valid)) return MEMBER_DOT;
  if (!valid[MEMBER_DOT]) return KEY_PATH_ROOT_DOT;
  if (comment && !skip_after_slash(l)) return MEMBER_DOT;
  return key_path_separator_follows(l, true) ? KEY_PATH_ROOT_DOT : MEMBER_DOT;
}

static bool initial_accessor(const char *word) {
  static const char *const names[] = {"didSet", "init", "willSet"};
  return contains(word, names, COUNT_OF(names));
}

static bool closure_signature_follows(TSLexer *l, bool *accessor) {
  if (!skip_gap(l)) return false;
  Keyword word;
  bool prefixed = false, first = true;
  while (take(l, '@')) {
    if (!skip_attribute(l, MAX_TYPE_DEPTH) || !skip_gap(l)) return false;
    prefixed = true;
  }
  if (take(l, '[')) {
    if (!skip_group(l, MAX_TYPE_DEPTH) || !skip_gap(l)) return false;
    prefixed = true;
    first = false;
  }
  if (take(l, '(')) {
    if (!skip_group(l, MAX_TYPE_DEPTH) || !skip_gap(l)) return false;
  } else {
    do {
      if (!skip_gap(l) || !skip_name(l, word)) return false;
      if (first) *accessor = initial_accessor(word);
      first = false;
      if (!strcmp(word, "in")) return prefixed;
      if (
        strcmp(word, "_") &&
        contains(word, reserved_words, COUNT_OF(reserved_words))
      )
        return false;
      if (!skip_gap(l)) return false;
      prefixed = false;
    } while (take(l, ','));
  }
  while (read_keyword(l, word)) {
    if (!strcmp(word, "in")) return true;
    if (!skip_effect(l, word, MAX_TYPE_DEPTH) || !skip_gap(l)) return false;
  }
  return skip_arrow(l);
}

static bool function_type_operand(TSLexer *l) {
  l->mark_end(l);
  advance(l);
  if (!skip_group(l, MAX_TYPE_DEPTH) || !skip_gap(l)) return false;
  Keyword word;
  while (read_keyword(l, word)) {
    if (!skip_effect(l, word, MAX_TYPE_DEPTH) || !skip_gap(l)) return false;
  }
  return skip_arrow(l) && emit(l, BEFORE_TYPE_OPERAND);
}

static bool names_open(TSLexer *l) {
  l->mark_end(l);
  if (!skip_gap(l)) return false;
  do {
    Keyword word;
    if (
      !skip_name(l, word) ||
      !strcmp(word, "inout") ||
      !skip_gap(l) ||
      !take(l, ':') ||
      !skip_gap(l)
    )
      return false;
  } while (l->lookahead != ')');
  return emit(l, NAMES_OPEN);
}

static bool continues_operator(TSLexer *l, int32_t first) {
  bool single = true;
  while (op_tail(l->lookahead) || (first == '.' && l->lookahead == '.')) {
    if (take(l, '/')) {
      if (comment_start(l)) return true;
    } else advance(l);
    single = false;
  }
  return (single && first == '?') || right_space(l);
}

static bool initial_accessor_follows(TSLexer *l) {
  if (!take(l, '{')) return false;
  Keyword word;
  while (skip_gap(l) && take(l, '@'))
    if (!skip_attribute(l, MAX_TYPE_DEPTH)) return false;
  return read_keyword(l, word) && initial_accessor(word);
}

static bool operator_continues(TSLexer *l, const bool *valid) {
  int32_t first = l->lookahead;
  advance(l);
  if (first == '<' && valid[SPECIALIZE] && !valid[POSTFIX_OPERATOR])
    return true;
  if (first == '<' && !op_tail(l->lookahead)) {
    bool right = right_space(l);
    return (generic_arguments_follow(l, false) && valid[SPECIALIZE]) || right;
  }
  if (first == '.' && l->lookahead != '.' && operator_ends(l))
    return valid[MEMBER_DOT] || valid[KEY_PATH_ROOT_DOT] || valid[STRING_OPEN];
  if (first == '-' && take(l, '>') && !op_tail(l->lookahead)) return true;
  return continues_operator(l, first);
}

static bool scan_line(TSLexer *l, const bool *valid) {
  static const char *const continuations[] =
    {"as", "catch", "else", "is", "rethrows", "throws", "where"};
  bool recovery = recovering(valid);
  if (!recovery && same_line(valid)) return emit(l, LINE_BREAK);
  bool operand = valid[POSTFIX_OPERATOR] ||
    valid[ATTACHED_QUESTION] ||
    valid[CONDITION_INFIX];
  bool count = valid[INLINE_OF] || valid[INTEGER_OF];
  bool after_value = valid[INFIX_OPERATOR] || valid[INITIALIZED_OPEN];
  bool decides = valid[LINE_BREAK] ||
    operand ||
    after_value ||
    count ||
    valid[OWNERSHIP_OPERAND] ||
    valid[BEFORE_IF] ||
    before_body(valid) ||
    valid[BEFORE_NAME] ||
    valid[BEFORE_DECLARATION] ||
    valid[BEFORE_WHILE];
  bool starts =
    valid[STRING_OPEN] || valid[BEFORE_MODIFIERS] || valid[TOP_ITEM_START];
  if (!decides && starts) return emit(l, CONTINUATION);
  enum Token end = valid[LINE_BREAK] ? LINE_BREAK : CONTINUATION;
  Layout layout = skip_layout(l, false);
  if (layout.incomplete) return emit(l, end);
  int32_t first = layout.slash ? '/' : l->lookahead;
  LineStart start = {0};
  bool accessor = false, infix = false;
  if (layout.slash) infix = continues_operator(l, first);
  else if (first == '{') accessor = initial_accessor_follows(l);
  else if (first == '.' || op_head(first)) infix = operator_continues(l, valid);
  else start = line_start(l);
  if (!decides) return emit(l, CONTINUATION);
  const char *word = start.word;
  if (
    !recovery &&
    valid[CLOSURE_LABEL] &&
    before_body(valid) &&
    !valid[LINE_BREAK]
  ) {
    bool closure = first == '{' || first == ',' || !strcmp(word, "where");
    return emit(l, closure ? CONTINUATION : LINE_BREAK);
  }
  if (!recovery && valid[LINE_BREAK] && valid[STRING_OPEN] && !operand) {
    bool statement =
      start.statement || (valid[BEFORE_YIELD] && !strcmp(word, "yield"));
    return emit(l, statement ? LINE_BREAK : CONTINUATION);
  }
  if (first == '.' || op_head(first))
    return emit(l, infix ? CONTINUATION : end);
  if (!recovery) {
    bool specifier = valid[CONVENTION_AT] && valid[TYPE_QUESTION];
    if (specifier && (first == '(' || first == '[' || first == '@'))
      return emit(l, CONTINUATION);
    if (valid[BEFORE_IF] && first == '#')
      return emit(l, start.member ? BEFORE_IF : end);
    if (first == '{') {
      if (
        valid[BEFORE_SWITCH_BODY] ||
        valid[BEFORE_MACRO_CLOSURE] ||
        (after_value && accessor) ||
        (valid[SIGNATURE_OPEN] && !valid[STRING_OPEN])
      )
        return emit(l, CONTINUATION);
      return emit(l, valid[BEFORE_BODY] ? BEFORE_BODY : LINE_BREAK);
    }
    if (valid[THROWS_OPEN] && first == '(') return emit(l, CONTINUATION);
    if (operand && (first == '(' || first == '[')) return emit(l, LINE_BREAK);
    if (valid[BEFORE_DECLARATION] && first == '@')
      return emit(l, BEFORE_DECLARATION);
    if (start.name) {
      if (specifier && (type_name(word) || !strcmp(word, "_")))
        return emit(l, CONTINUATION);
      if (count && !strcmp(word, "of")) return emit(l, LINE_BREAK);
      if (valid[OWNERSHIP_OPERAND] && ownership_operand(word))
        return emit(l, LINE_BREAK);
      if (valid[BEFORE_DECLARATION] && declaration_keyword(word))
        return emit(l, BEFORE_DECLARATION);
      if (
        valid[BEFORE_NAME] &&
        !contains(word, reserved_words, COUNT_OF(reserved_words))
      )
        return emit(l, BEFORE_NAME);
      if (valid[BEFORE_WHILE] && !strcmp(word, "while"))
        return emit(l, BEFORE_WHILE);
      if (valid[BEFORE_EFFECTS] && !strcmp(word, "async"))
        return emit(l, BEFORE_EFFECTS);
      if (
        contains(word, continuations, COUNT_OF(continuations)) ||
        ((valid[CLOSURE_LABEL] || valid[BEFORE_MACRO_LABEL]) &&
          start.closure_label) ||
        start.effect
      )
        return emit(l, CONTINUATION);
    }
  }
  bool separator = first == ';' || first == ':' || first == ',';
  return emit(l, separator ? CONTINUATION : end);
}

static bool
emit_operator(TSLexer *l, const bool *valid, bool left, bool right) {
  enum Token token = left ? PREFIX_OPERATOR : POSTFIX_OPERATOR;
  if (valid[OPERATOR_NAME]) token = OPERATOR_NAME;
  else if (left == right)
    token = valid[OPERATOR_REFERENCE] && !valid[INFIX_OPERATOR]
      ? OPERATOR_REFERENCE
      : INFIX_OPERATOR;
  return valid[token] && emit(l, token);
}

static bool decide_operator(Scanner *s, TSLexer *l, Trivia decision) {
  return set_trivia(s, decision) && emit(l, CONTINUATION);
}

static bool decide_regex(Scanner *s, TSLexer *l) {
  Trivia regex = bare_regex(l);
  return decide_operator(s, l, regex ? regex : WHOLE_OPERATOR);
}

static bool open_bare_regex(Scanner *s, TSLexer *l, Trivia regex) {
  if (!push(s, REGEX, 0)) return false;
  s->stack[s->depth - 1].ends_in_star = regex == BEFORE_REGEX_ENDING_IN_STAR;
  return emit(l, REGEX_OPEN);
}

static bool split_before_regex(
  Scanner *s,
  TSLexer *l,
  const bool *valid,
  int32_t first,
  Trivia regex
) {
  if (first == '/') {
    l->mark_end(l);
    return valid[REGEX_OPEN] && open_bare_regex(s, l, regex);
  }
  int32_t last = first;
  unsigned length = 1;
  while (
    (op_tail(l->lookahead) || (first == '.' && l->lookahead == '.')) &&
    l->lookahead != '/'
  ) {
    last = l->lookahead;
    advance(l);
    ++length;
  }
  bool reserved = length == 1 ? first == '=' || first == '?' || first == '.'
                              : length == 2 && first == '-' && last == '>';
  l->mark_end(l);
  return !reserved &&
    valid[PREFIX_OPERATOR] &&
    set_trivia(s, regex) &&
    emit(l, PREFIX_OPERATOR);
}

static bool split_before_generics(TSLexer *l, const bool *valid) {
  while (op_tail(l->lookahead) || l->lookahead == '.') {
    if (l->lookahead == '<') l->mark_end(l);
    if (take(l, '/')) {
      if (comment_start(l)) break;
    } else advance(l);
  }
  return valid[OPERATOR_NAME] && emit(l, OPERATOR_NAME);
}

static bool generic_parameter_follows(TSLexer *l, bool comment) {
  Layout layout = skip_layout(l, comment);
  Keyword word;
  return !layout.incomplete &&
    !layout.slash &&
    skip_name(l, word) &&
    (!strcmp(word, "let") ||
      !contains(word, reserved_words, COUNT_OF(reserved_words)));
}

static bool closure_continues(TSLexer *l, GroupMode mode) {
  if (!read_group(l, MAX_TYPE_DEPTH, mode, NULL)) return false;
  Layout layout = skip_layout(l, false);
  int32_t c = l->lookahead;
  if (layout.incomplete) return false;
  if (c == '{' || c == ',') return true;
  Keyword word;
  if (read_keyword(l, word))
    return !strcmp(word, "where") ||
      (!layout.newline && (!strcmp(word, "as") || !strcmp(word, "is")));
  return !layout.newline &&
    (layout.slash || c == '(' || c == '[' || c == '.' || op_head(c));
}

static bool switch_trailing_closure(TSLexer *l) {
  advance(l);
  Layout layout = read_layout(l, false, true);
  if (layout.newline || layout.incomplete) return false;
  if (!layout.slash && take_word(l, "case")) return false;
  return closure_continues(l, BRACES);
}

static bool postfix_operator_follows(TSLexer *l, int32_t first) {
  int32_t last = first;
  unsigned length = 1;
  bool comment = false;
  while (op_tail(l->lookahead) || (first == '.' && l->lookahead == '.')) {
    int32_t c = l->lookahead;
    advance(l);
    if (c == '/' && (comment = comment_start(l))) break;
    last = c;
    ++length;
  }
  bool reserved = length == 1 ? one_of(first, "=>")
                              : length == 2 && first == '-' && last == '>';
  return !reserved && (comment || right_space(l) || l->lookahead == '.');
}

static bool chain_follows(TSLexer *l, bool before_body) {
  while (take(l, '?')) continue;
  int32_t first = l->lookahead;
  if (first == '!' || first == '(' || first == '[') return true;
  if (first == '.' || (op_head(first) && first != '/')) {
    advance(l);
    if (first == '.' && l->lookahead != '.' && !op_tail(l->lookahead))
      return true;
    return postfix_operator_follows(l, first);
  }
  if (!skip_gap(l)) return false;
  if (take(l, '{')) return !before_body || closure_continues(l, GROUPS);
  return take(l, '.') && l->lookahead != '.' && operator_ends(l);
}

static bool scan_operator(
  Scanner *s,
  TSLexer *l,
  const bool *valid,
  int32_t first,
  Trivia pending,
  bool left_space
) {
  if (pending == BEFORE_REGEX || pending == BEFORE_REGEX_ENDING_IN_STAR)
    return split_before_regex(s, l, valid, first, pending);
  if (pending == BEFORE_GENERICS) return split_before_generics(l, valid);
  bool after_operand = valid[INFIX_OPERATOR] || valid[POSTFIX_OPERATOR];
  if (
    first == '.' &&
    l->lookahead == '.' &&
    valid[KEY_PATH_DOT] &&
    !recovering(valid)
  )
    return finish(l, KEY_PATH_DOT);
  bool mark = l->lookahead == '?' || l->lookahead == '!';
  if (
    first == '.' &&
    l->lookahead != '.' &&
    (!op_tail(l->lookahead) || (mark && valid[MEMBER_DOT] && !after_operand))
  ) {
    l->mark_end(l);
    bool right = operator_space(l->lookahead);
    if (valid[IMPORT_DOT] && !valid[MEMBER_DOT])
      return left_space == right && emit(l, IMPORT_DOT);
    bool member =
      (valid[MEMBER_DOT] || valid[KEY_PATH_ROOT_DOT]) && (left_space || !right);
    if (!left_space) {
      if (valid[DECIMAL_POINT] && digit_value(l->lookahead) < 10)
        return emit(l, DECIMAL_POINT);
      if (valid[HEX_POINT] && hex_fraction(l)) return emit(l, HEX_POINT);
    }
    return member && emit(l, member_dot(l, valid, false));
  }
  if (first == '<' && valid[SPECIALIZE] && !valid[POSTFIX_OPERATOR]) {
    l->mark_end(l);
    if (
      valid[KEY_PATH_DOT] &&
      skip_generic_arguments(l, MAX_TYPE_DEPTH, false) &&
      skip_gap(l) &&
      take(l, '.') &&
      l->lookahead == '.'
    )
      return false;
    return emit(l, SPECIALIZE);
  }
  if (first == '>' && valid[SPECIALIZE_END] && !valid[POSTFIX_OPERATOR])
    return finish(l, SPECIALIZE_END);
  bool question = first == '?';
  bool name = valid[OPERATOR_NAME] || valid[PREFIX_NAME] || valid[POSTFIX_NAME];
  if (!left_space && (question || first == '!') && !name) {
    if (
      valid[ATTACHED_QUESTION] &&
      !valid[ATTACHED_EXCLAMATION] &&
      valid[POSTFIX_OPERATOR]
    ) {
      l->mark_end(l);
      return emit(
        l,
        question && !chain_follows(l, before_body(valid)) ? ATTACHED_QUESTION
                                                          : POSTFIX_OPERATOR
      );
    }
    enum Token token = question ? ATTACHED_QUESTION : ATTACHED_EXCLAMATION;
    if (!valid[token]) token = POSTFIX_OPERATOR;
    if (!valid[token]) token = question ? TYPE_QUESTION : TYPE_EXCLAMATION;
    if (valid[token]) return finish(l, token);
    if (after_operand) return false;
  }
  bool operand = valid[REGEX_OPEN] && (left_space || !valid[INFIX_OPERATOR]);
  bool function = valid[OPERATOR_NAME] &&
    valid[RAW_IDENTIFIER_OPEN] &&
    !valid[RAW_PROJECTION_OPEN];
  bool undecided =
    (operand || function) && pending != WHOLE_OPERATOR && valid[CONTINUATION];
  if (first == '/' && operand && undecided) {
    if (op_tail(l->lookahead)) return decide_regex(s, l);
    l->mark_end(l);
    bool right = right_space(l);
    Trivia regex = bare_regex(l);
    if (regex) return open_bare_regex(s, l, regex);
    return emit_operator(l, valid, true, right);
  }
  bool arrow = first == '-' && l->lookahead == '>';
  bool comment = false;
  int32_t last = first;
  unsigned length = 1;
  if (!undecided) l->mark_end(l);
  while (op_tail(l->lookahead) || (first == '.' && l->lookahead == '.')) {
    int32_t c = l->lookahead;
    if (c == '/' && !undecided) l->mark_end(l);
    advance(l);
    if (c == '/') {
      comment = comment_start(l);
      if (last == '*' && !comment) return false;
      if (operand && undecided) return decide_regex(s, l);
      if (comment) break;
    }
    last = c;
    ++length;
  }
  if (undecided) {
    bool generic = function && length > 1 && last == '<';
    if (generic || comment)
      return decide_operator(
        s,
        l,
        generic && generic_parameter_follows(l, comment) ? BEFORE_GENERICS
                                                         : WHOLE_OPERATOR
      );
  }
  if (!comment) l->mark_end(l);
  if (arrow && length == 2) return valid[ARROW] && emit(l, ARROW);
  bool single = length == 1;
  bool reserved = single && (first == '=' || question);
  bool argument = valid[REGEX_OPEN] && !recovering(valid);
  if (valid[OPERATOR_NAME] && (!reserved || argument))
    return emit(l, OPERATOR_NAME);
  if (valid[PREFIX_NAME])
    return !reserved &&
      !(single && (first == '&' || first == '<')) &&
      emit(l, PREFIX_NAME);
  if (valid[POSTFIX_NAME])
    return !reserved &&
      first != '!' &&
      !question &&
      !(single && first == '>') &&
      emit(l, POSTFIX_NAME);
  bool before_dot = l->lookahead == '.';
  bool right = comment || right_space(l) || (!left_space && before_dot);
  bool logical = length == 2 &&
    first == last &&
    (first == '&' || first == '|') &&
    left_space == right;
  if (valid[UNCHECKED_INFIX] && logical) return emit(l, UNCHECKED_INFIX);
  if (valid[CONDITION_INFIX]) {
    if (!logical || (valid[DIRECTIVE_END] && skip_layout(l, comment).newline))
      return false;
    if (s->unchecked_bytes && ++s->operand / 8 >= s->unchecked_bytes)
      clear_unchecked(s);
    return emit(l, CONDITION_INFIX);
  }
  if (valid[CONDITION_PREFIX]) {
    bool matches = digit_value(l->lookahead) < 10
      ? (single && first == '<') || (length == 2 && first == '>' && last == '=')
      : single && first == '!' && !right;
    return matches && emit(l, CONDITION_PREFIX);
  }
  if (
    single &&
    first == '<' &&
    after_operand &&
    generic_arguments_follow(l, comment) &&
    valid[SPECIALIZE]
  )
    return emit(l, SPECIALIZE);
  if (single && first == '=')
    return left_space == right &&
      (valid[EQUAL] || valid[ASSIGNMENT]) &&
      emit(l, valid[EQUAL] ? EQUAL : ASSIGNMENT);
  if (single && first == '.' && comment) {
    enum Token dot = valid[MEMBER_DOT] || valid[KEY_PATH_ROOT_DOT]
      ? member_dot(l, valid, true)
      : IMPORT_DOT;
    return valid[dot] && (left_space || valid[STRING_OPEN]) && emit(l, dot);
  }
  if (single && first == '&' && valid[TYPE_AMPERSAND]) {
    if (!right && left_space) return false;
    skip_layout(l, comment);
    Keyword word;
    if (
      read_keyword(l, word) && (!strcmp(word, "any") || !strcmp(word, "some"))
    )
      return false;
    return emit(l, TYPE_AMPERSAND);
  }
  if (single && first == '&' && !right && (left_space || !after_operand))
    return valid[ADDRESS_OF] && emit(l, ADDRESS_OF);
  if (single && first == '?')
    return left_space && valid[TERNARY_QUESTION] && emit(l, TERNARY_QUESTION);
  if (after_operand) return emit_operator(l, valid, left_space, right);
  return emit_operator(l, valid, true, right && !before_dot);
}

static bool binding_pattern(TSLexer *l, unsigned depth) {
  if (!depth || !skip_gap(l)) return false;
  if (take(l, '(')) {
    if (!skip_gap(l)) return false;
    if (take(l, ')')) return skip_gap(l);
    do {
      if (!binding_pattern(l, depth - 1)) return false;
    } while (take(l, ','));
    return take(l, ')') && skip_gap(l);
  }
  Keyword word;
  return skip_name(l, word) &&
    (!strcmp(word, "_") ||
      !contains(word, reserved_words, COUNT_OF(reserved_words))) &&
    skip_gap(l);
}

static bool missing_binding_keyword(TSLexer *l) {
  return binding_pattern(l, MAX_TYPE_DEPTH) && take(l, '=') && operator_ends(l);
}

static bool operand_follows_keyword(TSLexer *l, bool subject) {
  bool separated = false;
  while (!l->eof(l) && space(l->lookahead)) {
    separated = operator_space(l->lookahead);
    advance(l);
  }
  if (take(l, '/')) {
    if (!comment_start(l)) return separated || bare_regex(l);
    if (skip_layout(l, true).slash) return true;
    separated = true;
  }
  if (l->lookahead == ':' || (subject && l->lookahead == '{')) return false;
  if (separated) return true;
  if (take(l, '.')) return l->lookahead != '.';
  return !op_head(l->lookahead);
}

static bool scan_source(Scanner *s, TSLexer *l, Literal *f, const bool *valid) {
  bool recovery = recovering(valid);
  if (!recovery && valid[DIGIT_SEPARATOR] && take(l, '_'))
    return finish(l, DIGIT_SEPARATOR);
  if (!recovery && valid[HEX_DIGITS] && digit_value(l->lookahead) < 16) {
    do {
      advance(l);
    } while (digit_value(l->lookahead) < 16);
    return finish(l, HEX_DIGITS);
  }
  if (!recovery && valid[DIGITS_END])
    return digit_value(l->lookahead) >= 10 && finish(l, DIGITS_END);
  if (!recovery && valid[LINE_END]) {
    if (l->eof(l) || eol(l->lookahead)) return finish(l, LINE_END);
    if (!valid[LINE_TEXT]) return false;
    do {
      if (take_scalar(l) < 0) return false;
    } while (!l->eof(l) && !eol(l->lookahead));
    return finish(l, LINE_TEXT);
  }
  if (!recovery && valid[BLOCK_END]) return block_piece(l);
  if (
    !recovery &&
    (valid[INACTIVE_CODE] || valid[INACTIVE_ATTRIBUTE]) &&
    skip_branch(s)
  )
    return inactive_code(s, l, valid);
  if (valid[SOURCE_START] && !recovery) {
    l->mark_end(l);
    if (take(l, '#') && take(l, '!')) return finish(l, SHEBANG_START);
    return emit(l, SOURCE_START);
  }
  if (!recovery && (valid[AFTER_KEYWORD] || valid[AFTER_SWITCH])) {
    l->mark_end(l);
    bool subject = valid[AFTER_SWITCH];
    return operand_follows_keyword(l, subject) &&
      emit(l, subject ? AFTER_SWITCH : AFTER_KEYWORD);
  }
  if (!recovery && valid[PAYLOAD_START]) {
    l->mark_end(l);
    Keyword word;
    if (skip_gap(l)) {
      if (l->lookahead == ')') return false;
      if (read_keyword(l, word)) {
        if (!strcmp(word, "_const") && skip_gap(l) && type_start(l->lookahead))
          return false;
        if (
          (!strcmp(word, "sending") || !strcmp(word, "nonisolated")) &&
          !(skip_gap(l) && l->lookahead == ':')
        )
          return false;
      }
    }
    return emit(l, PAYLOAD_START);
  }
  if (!recovery && valid[AFTER_BINDING_COMMA]) {
    l->mark_end(l);
    return !missing_binding_keyword(l) && emit(l, AFTER_BINDING_COMMA);
  }
  Trivia pending = s->trivia;
  bool left_space = pending == AFTER_SPACE ||
    pending == AFTER_NEWLINE ||
    pending == WHOLE_OPERATOR;
  bool separated = pending == AFTER_SPACE;
  enum Token end = valid[ENDIF_END] ? ENDIF_END
    : valid[ELSE_END]               ? ELSE_END
                                    : DIRECTIVE_END;
  bool at_end = valid[end] && !recovery;
  if (pending == AFTER_NEWLINE) {
    l->mark_end(l);
    if (at_end) return directive_end(s, l, end);
    s->trivia = needs_left_space(l->lookahead, valid) ? AFTER_SPACE : NO_TRIVIA;
    return scan_line(l, valid);
  }
  if (pending != NO_TRIVIA) {
    s->trivia = NO_TRIVIA;
    if (!needs_left_space(l->lookahead, valid) && valid[CONTINUATION])
      return finish(l, CONTINUATION);
  }
  while (!l->eof(l) && space(l->lookahead)) {
    left_space = operator_space(l->lookahead);
    separated = true;
    if (eol(l->lookahead)) {
      if (at_end) return directive_end(s, l, end);
      bool has_lf = take_newline(l);
      l->mark_end(l);
      if (recovery) end_line_strings(s);
      bool spaced = needs_left_space(l->lookahead, valid);
      return scan_indentation(s, l, has_lf) &&
        (!spaced || set_trivia(s, AFTER_SPACE)) &&
        scan_line(l, valid);
    }
    l->advance(l, true);
  }
  if (l->eof(l)) return at_end && directive_end(s, l, end);
  if (!recovery && valid[BEFORE_VERSION] && l->lookahead == '_') {
    l->mark_end(l);
    return argument_version(l, true) && emit(l, BEFORE_VERSION);
  }
  if (
    !recovery && valid[BEFORE_COMPILER_BUILD] && one_of(l->lookahead, "#\"")
  ) {
    l->mark_end(l);
    return compiler_build(l) && emit(l, BEFORE_COMPILER_BUILD);
  }
  if (
    !recovery &&
    valid[BEFORE_PLATFORM] &&
    (word_start(l->lookahead) || l->lookahead == '`')
  ) {
    l->mark_end(l);
    return availability_platform(l) && emit(l, BEFORE_PLATFORM);
  }
  if (!recovery && valid[BEFORE_BIT_WIDTH] && l->lookahead != '/') {
    l->mark_end(l);
    return bit_width(l) && emit(l, BEFORE_BIT_WIDTH);
  }
  if (
    !recovery &&
    valid[UNCHECKED_CALL] &&
    s->unchecked_bytes &&
    (s->unchecked[s->operand / 8] & (1U << (s->operand % 8))) &&
    (word_start(l->lookahead) || l->lookahead == '`')
  )
    return finish(l, UNCHECKED_CALL);
  if (!recovery && valid[LOCATION_CLOSE] && take(l, ')')) {
    l->mark_end(l);
    while (!l->eof(l) && space(l->lookahead) && !eol(l->lookahead)) advance(l);
    return eol(l->lookahead) && emit(l, LOCATION_CLOSE);
  }
  if (valid[MODULE_SEPARATOR] && take(l, ':')) {
    if (!take(l, ':')) return false;
    l->mark_end(l);
    return !skip_layout(l, false).newline && emit(l, MODULE_SEPARATOR);
  }
  if (!recovery && valid[BEFORE_ROOT_SUBSCRIPT] && l->lookahead == '[') {
    l->mark_end(l);
    return !key_path_separator_follows(l, false) &&
      emit(l, BEFORE_ROOT_SUBSCRIPT);
  }
  if (at_end && end == ENDIF_END) {
    bool comment = take(l, '/') && comment_start(l);
    return comment ? scan_comment(s, l, valid) : finish(l, UNEXPECTED);
  }
  if (!recovery && l->lookahead != '/' && same_line(valid)) {
    if (!separated && word_continuation(l->lookahead)) return false;
    if (valid[SAME_LINE]) return finish(l, SAME_LINE);
    return start_condition(
      s,
      l,
      valid[IF_CONDITION] ? IF_CONDITION : ELSEIF_CONDITION
    );
  }
  if (!recovery && valid[YIELD_BRANCH_START]) {
    l->mark_end(l);
    return !(skip_gap(l) && yield_follows(l)) && emit(l, YIELD_BRANCH_START);
  }
  if (
    !recovery &&
    valid[BEFORE_YIELD] &&
    (l->lookahead == 'y' || l->lookahead == 't')
  ) {
    l->mark_end(l);
    return yield_follows(l) && emit(l, BEFORE_YIELD);
  }
  if (
    !valid[STRING_OPEN] && (valid[TOP_ITEM_START] || valid[YIELD_VALUE_START])
  )
    return item_or_yield_start(s, l, valid, left_space);
  if (l->lookahead == '@') {
    if (valid[BEFORE_TYPE_OPERAND] && !valid[DECLARATION_AT]) {
      l->mark_end(l);
      return emit(l, BEFORE_TYPE_OPERAND);
    }
    advance(l);
    return valid[ATTRIBUTE_AT] && attribute_at(l, valid);
  }
  if (
    valid[ATTACHED] && !valid[STRING_OPEN] && !left_space && l->lookahead == '('
  )
    return finish(l, ATTACHED);
  if (!recovery && valid[BEFORE_TYPE_OPERAND] && l->lookahead == '(')
    return function_type_operand(l);
  if (!recovery && take(l, '(')) {
    if (valid[THROWS_OPEN]) return finish(l, THROWS_OPEN);
    return names_open(l) && valid[NAMES_OPEN];
  }
  if (l->lookahead == '{') {
    if (!recovery && valid[BEFORE_MACRO_CLOSURE])
      return finish(l, BEFORE_MACRO_CLOSURE);
    if (!recovery && valid[BEFORE_SWITCH_BODY]) {
      l->mark_end(l);
      bool trailing = switch_trailing_closure(l);
      return emit(
        l,
        trailing && valid[BEFORE_TRAILING_CLOSURE] ? BEFORE_TRAILING_CLOSURE
                                                   : BEFORE_SWITCH_BODY
      );
    }
    bool closure = valid[SIGNATURE_OPEN] && !recovery;
    if (closure && valid[BEFORE_BODY] && !valid[POSTFIX_OPERATOR])
      return finish(l, BEFORE_BODY);
    advance(l);
    if (!closure && (valid[SUBSCRIPT_OPEN] || valid[NONMEMBER_OPEN]))
      return property_open(
        l,
        valid[SUBSCRIPT_OPEN] ? SUBSCRIPT_OPEN : NONMEMBER_OPEN
      );
    l->mark_end(l);
    bool accessor = false;
    bool signature = closure_signature_follows(l, &accessor);
    if (!recovery && valid[INITIALIZED_OPEN] && (!closure || accessor))
      return emit(l, INITIALIZED_OPEN);
    return closure && signature && emit(l, SIGNATURE_OPEN);
  }
  if (
    (valid[OWNERSHIP_OPERAND] || valid[DISCARD_OPERAND]) &&
    !valid[STRING_OPEN] &&
    (l->lookahead == '`' || word_start(l->lookahead))
  )
    return operand_start(l, valid[DISCARD_OPERAND]);
  bool guard_else = !recovery &&
    valid[BEFORE_BODY] &&
    !valid[CLOSURE_LABEL] &&
    l->lookahead == 'e';
  bool macro_label = valid[BEFORE_MACRO_LABEL];
  bool label = (macro_label || (valid[CLOSURE_LABEL] && !before_body(valid))) &&
    !recovery &&
    (l->lookahead == '`' || word_start(l->lookahead));
  if (guard_else || label || (valid[CONDITIONAL_CAST] && l->lookahead == 'a')) {
    l->mark_end(l);
    Keyword word;
    if (!skip_name(l, word)) return false;
    if (cast(l, word)) return true;
    if (label) {
      if (!macro_label) l->mark_end(l);
      if (labels_closure(l, word))
        return emit(l, macro_label ? BEFORE_MACRO_LABEL : CLOSURE_LABEL);
    }
    return guard_else && !strcmp(word, "else") && emit(l, BEFORE_BODY);
  }
  if (
    !recovery &&
    ((valid[UNSAFE_PREFIX] && l->lookahead == 'u') ||
      (valid[BEFORE_TYPE_OPERAND] &&
        (l->lookahead == 'a' || l->lookahead == 'n')) ||
      valid[BEFORE_MODIFIERS] ||
      declaration_modifiers(valid) ||
      valid[BEFORE_TYPE_MODIFIER] ||
      ((valid[CONST_MODIFIER] || valid[BEFORE_CONST_TYPE]) &&
        l->lookahead == '_') ||
      (valid[SOME_NAME] && l->lookahead == 's') ||
      valid[KEYWORD_LABEL]) &&
    word_start(l->lookahead)
  )
    return word_prefix(l, valid);
  /* The internal lexer would take try! and try? as one token. */
  if (!recovery && valid[TRY_MEMBER] && l->lookahead == 't') {
    if (!take_word(l, "try")) return false;
    l->mark_end(l);
    return one_of(l->lookahead, "!?") && emit(l, TRY_MEMBER);
  }
  if (
    l->lookahead == 'o' &&
    (valid[INLINE_OF] || (valid[INTEGER_OF] && separated))
  )
    return take_word(l, "of") &&
      finish(l, valid[INLINE_OF] ? INLINE_OF : INTEGER_OF);
  if (f && f->suspended && valid[INTERPOLATION_CLOSE] && take(l, ')')) {
    f->suspended = false;
    f->indent_only = false;
    return finish(l, INTERPOLATION_CLOSE);
  }
  if (
    digit_value(l->lookahead) < 10 &&
    (valid[BINARY_PREFIX] ||
      valid[OCTAL_PREFIX] ||
      valid[HEX_PREFIX] ||
      valid[BEFORE_VERSION])
  ) {
    l->mark_end(l);
    if (take(l, '0')) {
      if (valid[HEX_PREFIX] && take(l, 'x'))
        return digit_value(l->lookahead) < 16 && finish(l, HEX_PREFIX);
      if (valid[BINARY_PREFIX] && take(l, 'b'))
        return digit_value(l->lookahead) < 2 && finish(l, BINARY_PREFIX);
      if (valid[OCTAL_PREFIX] && take(l, 'o'))
        return digit_value(l->lookahead) < 8 && finish(l, OCTAL_PREFIX);
    }
    return !recovery &&
      valid[BEFORE_VERSION] &&
      argument_version(l, false) &&
      emit(l, BEFORE_VERSION);
  }
  enum Token marker;
  if (!left_space && exponent_marker(l->lookahead, valid, &marker)) {
    advance(l);
    l->mark_end(l);
    return exponent_digits(l) && emit(l, marker);
  }
  if (
    !recovery &&
    valid[SUPPLEMENTARY_WORD] &&
    word_start(l->lookahead) &&
    l->lookahead != '$'
  )
    return supplementary_word(l, true);
  /* Preserve lookahead after node reuse even when returning false. */
  if (!recovery && take(l, '}')) {
    Keyword word;
    if (skip_gap(l) && skip_name(l, word)) labels_closure(l, word);
    return false;
  }
  if (!valid[RAW_IDENTIFIER_OPEN] && word_start(l->lookahead)) {
    Keyword word;
    if (!read_keyword(l, word)) return false;
    if (modifier(word)) modifier_list(l, valid, word);
    else labels_closure(l, word);
    return false;
  }
  if (
    (valid[RAW_IDENTIFIER_OPEN] ||
      valid[RAW_PROJECTION_OPEN] ||
      valid[QUOTED_KEYWORD_OPEN]) &&
    take(l, '`')
  )
    return raw_identifier(l, valid);
  uint32_t hashes = 0;
  while (take(l, '#')) ++hashes;
  int32_t first = l->lookahead;
  if (first == '"') {
    if (valid[STRING_OPEN]) return open_string(s, l, hashes, STRING_OPEN);
    if (!hashes && valid[STATIC_STRING_OPEN])
      return open_string(s, l, 0, STATIC_STRING_OPEN);
  }
  if (
    hashes == 1 &&
    (valid[MACRO_POUND] || valid[DIAGNOSTIC_POUND]) &&
    macro_name(l)
  ) {
    l->mark_end(l);
    if (valid[MACRO_POUND]) return expands_macro(l) && emit(l, MACRO_POUND);
    Keyword word;
    return read_keyword(l, word) &&
      diagnostic(word) &&
      emit(l, DIAGNOSTIC_POUND);
  }
  if (hashes && first != '/') return false;
  if (first != '.' && !op_head(first)) return false;
  l->mark_end(l);
  advance(l);
  if (hashes) {
    l->mark_end(l);
    unsigned kind = valid[REGEX_OPEN] ? extended_regex(s, l, hashes, NULL) : 0;
    return kind && push(s, (Kind)kind, hashes) && emit(l, REGEX_OPEN);
  }
  if (first == '/' && comment_start(l)) {
    if (!scan_comment(s, l, valid)) return false;
    /* Edits past a comment can change where the preceding expression ends. */
    if (
      !recovery &&
      (valid[BEFORE_SWITCH_BODY] ||
        valid[BEFORE_MACRO_CLOSURE] ||
        valid[BEFORE_TRAILING_CLOSURE])
    ) {
      if (l->result_symbol == LINE_COMMENT_START)
        while (!l->eof(l) && !eol(l->lookahead)) advance(l);
      if (skip_gap(l) && valid[BEFORE_SWITCH_BODY] && l->lookahead == '{')
        switch_trailing_closure(l);
    }
    return true;
  }
  return scan_operator(s, l, valid, first, pending, left_space);
}

bool tree_sitter_swift_external_scanner_scan(
  void *payload,
  TSLexer *l,
  const bool *valid
) {
  Scanner *s = payload;
  Literal *f = s->depth ? &s->stack[s->depth - 1] : NULL;
  bool matched;
  bool unfinished =
    recovering(valid) && f && f->kind == STRING && eol(l->lookahead);
  if (!f || f->suspended || unfinished) {
    matched = scan_source(s, l, f, valid);
    if (!matched)
      while (word_continuation(l->lookahead)) advance(l);
  } else if (f->kind == STRING || f->kind == MULTILINE_STRING)
    matched = scan_string(s, l, f, valid);
  else {
    matched = scan_regex(s, l, f, valid);
    if (!matched && !l->eof(l)) advance(l);
  }
  if (l->lookahead >= 0x80) advance(l);
  return matched;
}
