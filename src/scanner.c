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
  AFTER_REGEX_BACKSLASH,
  BEFORE_MODIFIER_NAME
} Trivia;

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

static bool group_kind(unsigned kind) {
  return kind == GROUP || kind == MULTILINE_GROUP;
}

static Literal *top(Scanner *s) {
  return &s->stack[s->depth - 1];
}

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
      !group_kind(kind) || other + size >= TREE_SITTER_SERIALIZATION_BUFFER_SIZE
    )
      return false;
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
        top(s)->kind < REGEX ||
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
      return pos == length && s->trivia <= BEFORE_MODIFIER_NAME;
    }
    if (kind > MULTILINE_GROUP) return false;
    if (group_kind(kind) && (!s->depth || top(s)->kind < REGEX)) return false;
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
    Literal *f = top(s);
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

static int32_t take_scalar(TSLexer *l) {
  int32_t first = l->lookahead;
  advance(l);
  if (first < 0xd800 || first > 0xdfff) return first;
  int32_t low = l->lookahead;
  if (first > 0xdbff || low < 0xdc00 || low > 0xdfff) return -1;
  advance(l);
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

static bool decimal(int32_t c) {
  return between(c, '0', '9');
}

static bool word_continuation(int32_t c) {
  return (c >= 128 && c != 0xA0 && !op_head(c)) ||
    between(c, 'a', 'z') ||
    between(c, 'A', 'Z') ||
    decimal(c) ||
    c == '_' ||
    c == '$';
}

static bool word_start(int32_t c) {
  return word_continuation(c) && !decimal(c);
}

static bool name_start(int32_t c) {
  return word_start(c) || c == '`';
}

static bool take_digits(TSLexer *l) {
  if (!decimal(l->lookahead)) return false;
  do advance(l);
  while (decimal(l->lookahead));
  return true;
}

static uint32_t take_all_hashes(TSLexer *l) {
  uint32_t hashes = 0;
  while (take(l, '#')) ++hashes;
  return hashes;
}

static void skip_word(TSLexer *l) {
  while (word_continuation(l->lookahead)) advance(l);
}

static bool blank_to_eol(TSLexer *l) {
  while (blank(l->lookahead)) advance(l);
  return eol(l->lookahead);
}

static void skip_line(TSLexer *l) {
  while (!l->eof(l) && !eol(l->lookahead)) advance(l);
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

#define IN_SET(c, name) in_ranges((c), name, COUNT_OF(name))

static bool unicode_space(int32_t c) {
  return c == 0 || IN_SET(c, whitespace_ranges);
}

static bool pattern_space(int32_t c) {
  return IN_SET(c, pattern_whitespace_ranges);
}

static bool right_space(TSLexer *l) {
  return operator_space(l->lookahead) || one_of(l->lookahead, ")]},;:");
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
  Literal *f = top(s);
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

static bool operator_character(TSLexer *l, int32_t first) {
  return op_tail(l->lookahead) || (first == '.' && l->lookahead == '.');
}

static bool operator_ends(TSLexer *l) {
  return !op_tail(l->lookahead) || (take(l, '/') && comment_start(l));
}

static bool unprintable(int32_t c, bool multiline) {
  return (c > 0 && c < 0x20 && !(multiline && c == '\t')) || c == 0x7f;
}

static Trivia bare_regex(TSLexer *l, bool attached) {
  if (l->lookahead == ' ' || comment_start(l)) return NO_TRIVIA;
  bool trailing_space = false, operator_run = true;
  unsigned groups = 0, classes = 0;
  int32_t previous = 0;
  while (!l->eof(l) && !unprintable(l->lookahead, false)) {
    int32_t c = take_scalar(l);
    if (c < 0) return NO_TRIVIA;
    if (c == '/') {
      if (
        trailing_space ||
        comment_start(l) ||
        (operator_run &&
          (previous == '*' ||
            (attached && (l->lookahead == '.' || right_space(l)))))
      )
        return NO_TRIVIA;
      return previous == '*' ? BEFORE_REGEX_ENDING_IN_STAR : BEFORE_REGEX;
    }
    if (operator_run && !op_tail(c)) {
      operator_run = false;
      bool postfix = c == ':' ? l->lookahead != ':'
                              : operator_space(c) || one_of(c, ".)]},;");
      if (attached && postfix) return NO_TRIVIA;
    }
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

static unsigned extended_regex(Scanner *s, TSLexer *l, uint32_t hashes) {
  Kind kind = blank_to_eol(l) ? MULTILINE_REGEX : REGEX;
  bool indent = true;
  while (!l->eof(l) && (kind == MULTILINE_REGEX || !eol(l->lookahead))) {
    if (take(l, '/')) {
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

static unsigned digit_value(int32_t c) {
  if (decimal(c)) return (unsigned)(c - '0');
  if (between(c, 'a', 'f')) return (unsigned)(c - 'a') + 10;
  if (between(c, 'A', 'F')) return (unsigned)(c - 'A') + 10;
  return 16;
}

static bool braced_scalar(TSLexer *l) {
  if (!take(l, '{')) return false;
  unsigned count = 0;
  uint32_t value = 0;
  for (unsigned digit; (digit = digit_value(l->lookahead)) < 16; ++count) {
    if (count == 8 || value > (0x10ffffU - digit) / 16) return false;
    value = value * 16 + digit;
    advance(l);
  }
  return count && !(value >= 0xd800 && value <= 0xdfff) && take(l, '}');
}

static bool exponent_digits(TSLexer *l) {
  if (!take(l, '+')) take(l, '-');
  return decimal(l->lookahead);
}

static bool digits_end(TSLexer *l, bool fraction) {
  if (one_of(l->lookahead, "eEpP")) {
    advance(l);
    if (!exponent_digits(l)) return false;
  } else if (fraction ? decimal(l->lookahead) : word_continuation(l->lookahead))
    return false;
  return emit(l, fraction ? FRACTION_END : DIGITS_END);
}

static bool hex_fraction(TSLexer *l) {
  if (decimal(l->lookahead)) return true;
  if (digit_value(l->lookahead) >= 16) return false;
  do advance(l);
  while (digit_value(l->lookahead) < 16 || l->lookahead == '_');
  if (!take(l, 'p') && !take(l, 'P')) return false;
  return one_of(l->lookahead, "+-") || decimal(l->lookahead);
}

static void end_line_strings(Scanner *s) {
  while (s->depth && top(s)->kind == STRING) pop(s);
}

static bool string_text(int32_t c, bool multiline) {
  return (multiline && eol(c)) || !unprintable(c, multiline);
}

static bool escaped_character(TSLexer *l) {
  if (take(l, 'u')) return braced_scalar(l);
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
        if (!multiline && (l->eof(l) || eol(l->lookahead))) {
          l->mark_end(l);
          content = true;
          continue;
        }
        if (content) break;
        f->indent_only = false;
        if (l->lookahead == '(') {
          if (!valid[INTERPOLATION_START]) return false;
          f->suspended = true;
          return finish(l, INTERPOLATION_START);
        }
        if (take(l, 'u')) {
          l->mark_end(l);
          return valid[STRING_UNICODE_START] &&
            braced_scalar(l) &&
            emit(l, STRING_UNICODE_START);
        }
        if (!valid[STRING_SIMPLE_ESCAPE]) return false;
        if (multiline && (eol(l->lookahead) || blank(l->lookahead))) {
          if (!blank_to_eol(l)) return false;
          bool has_lf = take_newline(l);
          l->mark_end(l);
          if (!scan_indentation(s, l, has_lf)) return false;
          if (!f->hashes) f->indent_only = false;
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

static bool take_text(TSLexer *l, const char *text) {
  while (*text)
    if (!take(l, *text++)) return false;
  return true;
}

static bool grapheme_extension(int32_t c) {
  return c >= 0x80 &&
    (IN_SET(c, gcb_extend) || IN_SET(c, gcb_spacingmark) || IN_SET(c, gcb_zwj));
}

static bool extends_ascii_character(TSLexer *l) {
  return l->lookahead >= 0x80 && grapheme_extension(take_scalar(l));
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

static bool finish_backslash(Scanner *s, TSLexer *l, enum Token token) {
  l->mark_end(l);
  bool escaped = true;
  if (token == REGEX_QUOTED_CHARACTER)
    escaped = !take(l, '\\') || l->lookahead != 'E';
  else {
    while (take(l, '\\')) escaped = !escaped;
    escaped = escaped && l->lookahead == '/';
  }
  return (!escaped || set_trivia(s, AFTER_REGEX_BACKSLASH)) && emit(l, token);
}

static bool
finish_grapheme(Scanner *s, TSLexer *l, int32_t first, enum Token token) {
  if (first < 0) return false;
  if (first == '\r') take(l, '\n');
  if (grapheme_control(first) || (first < 128 && l->lookahead < 128))
    return finish(l, token);
  bool punctuation = token != REGEX_QUOTED_CHARACTER &&
    token != REGEX_ESCAPED_SPACE &&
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
      uint32_t hashes = top(s)->hashes;
      if (!hashes) break;
      if (l->lookahead == '#') {
        if (take_hashes(l, hashes)) break;
        return emit(l, REGEX_PARTIAL_SLASH);
      }
    }
    if (c == '\\' && one_of(l->lookahead, "/\\"))
      return finish_backslash(s, l, token);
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
  return IN_SET(c, regex_numbers);
}

static bool regex_name_scalar(int32_t c, bool first, bool after_underscore) {
  if (c < 128)
    return c == '_' ||
      between(c, 'A', 'Z') ||
      between(c, 'a', 'z') ||
      (!first && decimal(c));
  if (grapheme_extension(c)) return !first && !after_underscore;
  if (regex_number(c)) return !first;
  return IN_SET(c, alphabetic);
}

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
  if (sign || l->lookahead >= 0x80 || decimal(l->lookahead)) {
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

static bool multiline_regex(const Literal *f) {
  return f->kind == MULTILINE_REGEX || f->kind == MULTILINE_GROUP;
}

static bool spans_lines(const Literal *f) {
  return multiline_regex(f) && !f->single_line;
}

static const char regex_flags[] = "iJmnsUxwDPSWXub";

static bool scan_group(Scanner *s, TSLexer *l, Literal *f, const bool *valid) {
  advance(l);
  l->mark_end(l);
  bool extended = f->extended, explicit_capture = f->explicit_capture;
  bool multiline = multiline_regex(f);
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
    bool dash = false, disables = reset;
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
      } else if (strchr(regex_flags, (int)l->lookahead)) {
        if (!enabling && strchr("Xub", (int)l->lookahead)) return false;
        if (l->lookahead == 'x') {
          extended = enabling;
          disables = disables || !enabling;
        }
        if (l->lookahead == 'n') explicit_capture = enabling;
        advance(l);
      } else break;
      seen = true;
    }
    if (seen && valid[REGEX_OPTION_OPEN] && take(l, ')')) {
      if (!multiline) f->extended = extended;
      else if (disables) return false;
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
  Literal *group = top(s);
  group->extended = extended;
  group->explicit_capture = explicit_capture;
  group->single_line = f->single_line || (multiline && !extended);
  group->no_interpolation_end = f->no_interpolation_end;
  return emit(l, token);
}

static bool word_character(int32_t c, bool first) {
  return IN_SET(c, identifier_heads) ||
    (!first && (decimal(c) || IN_SET(c, identifier_extras)));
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

static bool finish_control(Scanner *s, TSLexer *l, enum Token token) {
  l->mark_end(l);
  if (extends_ascii_character(l) && !set_trivia(s, AFTER_REGEX_CONTROL))
    return false;
  return emit(l, token);
}

static bool take_regex_space(TSLexer *l, const Literal *f) {
  if (eol(l->lookahead)) {
    if (!spans_lines(f)) return false;
    take_newline(l);
  } else advance(l);
  return true;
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
  bool nul = !l->lookahead && !l->eof(l);
  if (valid[REGEX_ESCAPED_SPACE] && (nul || pattern_space(l->lookahead))) {
    int32_t c = l->lookahead;
    if (!take_regex_space(l, f)) return false;
    if (grapheme_control(c)) return finish_control(s, l, REGEX_ESCAPED_SPACE);
    return finish_grapheme(s, l, c, REGEX_ESCAPED_SPACE);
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
  if (!escaped && c == '\\' && one_of(l->lookahead, "/\\"))
    return finish_backslash(s, l, REGEX_QUOTED_CHARACTER);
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
      decimal(l->lookahead) ||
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
      if (!any && grapheme_extension(c)) return false;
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
  bool opening = true, value = false, prepend = false;
  int32_t stop = 0;
  while (!l->eof(l) && (!eol(l->lookahead) || spans_lines(f))) {
    int32_t c = take_scalar(l);
    if (c == '/' && take_hashes(l, f->hashes)) break;
    bool extends = grapheme_extension(c);
    if (opening && extends) {
      if (!negated) break;
      negated = false;
    }
    if (stop && !extends) {
      if (stop == ':' && c == ']')
        return negated ? REGEX_NEGATED_POSIX_OPEN : REGEX_POSIX_OPEN;
      if (stop != '=' || value) break;
      value = true;
    }
    opening = false;
    stop = !prepend && one_of(c, regex_stops[REGEX_PROPERTY_TEXT]) ? c : 0;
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
  bool extend = false, character = false;
  while (f->extended && !character) {
    if (pattern_space(l->lookahead)) {
      extend = !grapheme_control(l->lookahead);
      advance(l);
    } else if (extend && l->lookahead >= 0x80)
      character = !extends_ascii_character(l);
    else if (take(l, '#')) {
      extend = false;
      while (!l->eof(l) && !eol(l->lookahead))
        if (regex_closes(l, f->hashes)) return false;
    } else break;
  }
  int32_t next = character ? 0 : l->lookahead;
  if (one_of(next, "&~-[")) advance(l);
  if (next == ']' || (one_of(next, "&~-") && l->lookahead == next))
    return valid[REGEX_CLASS_CHARACTER] && emit(l, REGEX_CLASS_CHARACTER);
  if (valid[REGEX_MEMBER_DASH]) return emit(l, REGEX_MEMBER_DASH);
  if (next == '[') {
    enum Token bracket = bracket_kind(l, f);
    if (bracket != REGEX_POSIX_OPEN && bracket != REGEX_NEGATED_POSIX_OPEN)
      return false;
  }
  return valid[REGEX_RANGE_DASH] && emit(l, REGEX_RANGE_DASH);
}

static bool
scan_regex_space(Scanner *s, TSLexer *l, const Literal *f, const bool *valid) {
  bool newline = spans_lines(f);
  if (valid[REGEX_MULTILINE_START] && f->kind == MULTILINE_REGEX) {
    if (!blank_to_eol(l)) return false;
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
    if (valid[REGEX_REFERENCE_DIGITS] && take_digits(l)) {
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
    for (
      enum Token token = REGEX_UNICODE_CHARACTER_NAME;
      token <= REGEX_BRACE_TEXT;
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
  if (!recovery && valid[REGEX_SPECIAL_CONTROL]) {
    if (l->lookahead >= 0 && l->lookahead < ' ')
      return take_regex_space(l, f) &&
        finish_control(s, l, REGEX_SPECIAL_CONTROL);
    if (take(l, '\\')) {
      if (!valid[REGEX_META_CONTROL] || l->lookahead != 'C')
        return finish_backslash(s, l, REGEX_SPECIAL_CONTROL);
      l->mark_end(l);
      advance(l);
      return take(l, '-') ? finish(l, REGEX_META_CONTROL)
                          : emit(l, REGEX_SPECIAL_CONTROL);
    }
  }
  if (!escaped && take(l, '/')) {
    l->mark_end(l);
    if (take_hashes(l, f->hashes)) {
      while (group_kind(top(s)->kind)) pop(s);
      bool ends_in_star = top(s)->ends_in_star;
      pop(s);
      if (ends_in_star && (l->lookahead == '.' || op_head(l->lookahead)))
        s->trivia = AFTER_SPACE;
      return finish(l, REGEX_CLOSE);
    }
    if (!recovery && valid[REGEX_SPECIAL_CONTROL])
      return emit(l, REGEX_SPECIAL_CONTROL);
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
        if (!group_kind(frame->kind)) break;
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
    bool empty = l->eof(l) || eol(l->lookahead);
    if (l->lookahead == '/') empty = regex_closes(l, f->hashes);
    else if (extends_ascii_character(l)) return false;
    return emit(l, empty ? REGEX_EMPTY_LINE_MARKER : REGEX_LINE_MARKER);
  }
  if (
    l->lookahead == '(' && (valid[REGEX_GROUP_OPEN] || valid[REGEX_OPTION_OPEN])
  )
    return scan_group(s, l, f, valid);
  if (valid[REGEX_FLAG_SET] && one_of(l->lookahead, regex_flags)) {
    do advance(l);
    while (one_of(l->lookahead, regex_flags));
    return finish(l, REGEX_FLAG_SET);
  }
  if (valid[REGEX_GROUP_CLOSE] && group_kind(f->kind) && take(l, ')')) {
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

typedef char Keyword[sizeof("macCatalystApplicationExtension")];

static bool pound_name_continuation(int32_t c) {
  return c < 128 && c != '$' && word_continuation(c);
}

static bool read_pound_name(TSLexer *l, Keyword word) {
  unsigned length = 0;
  while (
    length < sizeof(Keyword) - 1 && pound_name_continuation(l->lookahead)
  ) {
    word[length++] = (char)l->lookahead;
    advance(l);
  }
  word[length] = 0;
  return length != 0;
}

static bool read_keyword(TSLexer *l, Keyword word) {
  return read_pound_name(l, word) && !word_continuation(l->lookahead);
}

static bool contains(const char *word, const char *const *words, size_t count) {
  for (size_t i = 0; i < count; ++i)
    if (!strcmp(word, words[i])) return true;
  return false;
}

#define IN_LIST(word, words) contains((word), words, COUNT_OF(words))

static bool reserved(const char *word) {
  return IN_LIST(word, reserved_words);
}

static bool skip_quoted(TSLexer *l) {
  while (!l->eof(l) && !eol(l->lookahead) && l->lookahead != '`') advance(l);
  return take(l, '`');
}

static bool skip_name(TSLexer *l, Keyword word) {
  word[0] = 0;
  if (take(l, '`')) return skip_quoted(l);
  if (take(l, '$')) {
    take_digits(l);
    if (!word_continuation(l->lookahead)) return false;
  } else if (!word_start(l->lookahead)) return false;
  else if (read_keyword(l, word)) return true;
  word[0] = 0;
  skip_word(l);
  return true;
}

static bool type_name(const char *word) {
  return !strcmp(word, "Any") || !strcmp(word, "Self") || !reserved(word);
}

static bool skip_type_name(TSLexer *l) {
  Keyword word;
  return skip_name(l, word) && type_name(word);
}

static bool ownership_operand(const char *word) {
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
    "default",
    "try",
    "nil",
    "true",
    "false",
    "switch",
    "repeat",
    "super",
    "Any",
    "Self"
  };
  return !IN_LIST(word, words);
}

static bool cast(TSLexer *l, const char *word) {
  if (strcmp(word, "as")) return false;
  bool conditional = take(l, '?');
  if (!conditional && !take(l, '!')) return false;
  return finish(l, conditional ? CONDITIONAL_CAST : FORCED_CAST);
}

static bool before_else(TSLexer *l, const bool *valid, const char *word) {
  return valid[BEFORE_CONTROL_BODY] &&
    !strcmp(word, "else") &&
    emit(l, BEFORE_CONTROL_BODY);
}

static bool operand_start(TSLexer *l, const bool *valid) {
  Keyword word;
  if (read_keyword(l, word) && !ownership_operand(word))
    return cast(l, word) || before_else(l, valid, word);
  return emit(l, OWNERSHIP_OPERAND);
}

static bool ends_branch(const char *word) {
  static const char *const directives[] = {"else", "elseif", "endif"};
  return IN_LIST(word, directives);
}

static bool directive(const char *word) {
  return ends_branch(word) ||
    !strcmp(word, "if") ||
    !strcmp(word, "sourceLocation");
}

static bool diagnostic(const char *word) {
  return !strcmp(word, "warning") || !strcmp(word, "error");
}

static bool member_name(TSLexer *l) {
  return l->lookahead == '`' || word_continuation(l->lookahead);
}

static enum Token pound_token(const char *word, bool statement) {
  static const char *const literals[] =
    {"column", "dsohandle", "file", "fileID", "filePath", "function", "line"};
  static const char *const builtins[] =
    {"colorLiteral", "fileLiteral", "imageLiteral", "keyPath"};
  if (diagnostic(word)) return DIAGNOSTIC_POUND;
  if (IN_LIST(word, builtins)) return BUILTIN_POUND;
  if (!strcmp(word, "selector")) return SELECTOR_POUND;
  if (!strcmp(word, "_hasSymbol")) return SYMBOL_POUND;
  if (IN_LIST(word, literals))
    return statement && !strcmp(word, "line") ? TOKEN_COUNT : LITERAL_POUND;
  return directive(word) ||
      !strcmp(word, "available") ||
      !strcmp(word, "unavailable")
    ? TOKEN_COUNT
    : MACRO_POUND;
}

static bool take_word(TSLexer *l, const char *word) {
  return take_text(l, word) && !word_continuation(l->lookahead);
}

typedef struct {
  bool separated;
  bool bound;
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
        layout.bound = !operator_space(l->lookahead);
        advance(l);
      }
      if (!take(l, '/')) return layout;
    }
    after_slash = false;
    if (take(l, '/')) {
      skip_line(l);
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
    layout.bound = false;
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
  bool call = false;
  if (valid[CONDITION_PREFIX]) {
    Layout layout = skip_layout(l, false);
    call = !layout.newline && !layout.slash && l->lookahead == '(';
  }
  if (keyword && nonspace && (call || !valid[RAW_IDENTIFIER_OPEN]))
    return emit(l, QUOTED_KEYWORD_OPEN);
  if (call) return false;
  enum Token t = projected ? RAW_PROJECTION_OPEN : RAW_IDENTIFIER_OPEN;
  return valid[t] && nonspace && !only_operator && emit(l, t);
}

static bool yield_follows(TSLexer *l) {
  if (l->lookahead == 't' && (!take_word(l, "try") || !skip_gap(l)))
    return false;
  if (!take_word(l, "yield")) return false;
  Layout layout = skip_layout(l, false);
  return layout.slash || !take(l, ':') || l->lookahead == ':';
}

static bool
item_or_yield_start(Scanner *s, TSLexer *l, const bool *valid, bool bound) {
  bool top = valid[TOP_ITEM_START];
  if (l->lookahead == (top ? '{' : '(')) return false;
  if (top && take(l, '#')) {
    Keyword word;
    if (read_pound_name(l, word) && ends_branch(word)) return false;
  } else if (take(l, '/')) {
    if (comment_start(l)) return scan_comment(s, l, valid);
    if (!top) {
      if (!bound) {
        if (!set_trivia(s, AFTER_SPACE)) return false;
      } else if (!bare_regex(l, true)) return false;
    }
  } else if (bound) {
    if (op_head(l->lookahead)) return false;
    if (
      take(l, '.') &&
      (space(l->lookahead) || l->lookahead == '.' || op_tail(l->lookahead))
    )
      return false;
  }
  return emit(l, top ? TOP_ITEM_START : YIELD_VALUE_START);
}

static bool declaration_keyword(const char *word) {
  static const char *const keywords[] = {
    "case",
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
  return IN_LIST(word, keywords);
}

enum Modifier { NO_MODIFIER, ACCESS, STORAGE, ASYNC, CONST, OTHER_MODIFIER };

static enum Modifier modifier(const char *word) {
  static const char *const access[] =
    {"private", "fileprivate", "internal", "public", "package", "open"};
  static const char *const others[] = {
    "weak",
    "unowned",
    "mutating",
    "nonmutating",
    "borrowing",
    "consuming",
    "__consuming",
    "nonisolated",
    "distributed",
    "final",
    "override",
    "required",
    "convenience",
    "dynamic",
    "optional",
    "lazy",
    "indirect",
    "isolated",
    "prefix",
    "postfix",
    "infix",
    "_compilerInitialized",
    "_local"
  };
  if (IN_LIST(word, access)) return ACCESS;
  if (!strcmp(word, "class") || !strcmp(word, "static")) return STORAGE;
  if (!strcmp(word, "async")) return ASYNC;
  if (!strcmp(word, "_const")) return CONST;
  return IN_LIST(word, others) ? OTHER_MODIFIER : NO_MODIFIER;
}

typedef struct {
  bool seen[OTHER_MODIFIER + 1];
  unsigned count;
  bool names_only;
  bool name;
  bool misplaced;
  bool class_keyword;
  bool macro;
  bool member;
} Modifiers;

enum { MAX_TYPE_DEPTH = 256 };

static bool skip_group(TSLexer *l, unsigned depth, int32_t close);

static bool modifier_detail(TSLexer *l, enum Modifier kind, const char *name) {
  if (!strcmp(name, "package")) return skip_group(l, MAX_TYPE_DEPTH, ')');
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
  bool initializer = !strcmp(word, "init");
  const bool *seen = list->seen;
  if (list->misplaced) return false;
  if (seen[ASYNC] && (initializer || !strcmp(word, "func"))) return false;
  enum Token scope;
  if (seen[STORAGE] && !list->member) return false;
  if (valid[CLASS_MODIFIERS] && !initializer && strcmp(word, "deinit"))
    scope = CLASS_MODIFIERS;
  else if (valid[MEMBER_MODIFIERS] && (!list->class_keyword || list->macro))
    scope = MEMBER_MODIFIERS;
  else if (seen[STORAGE] && !list->macro) return false;
  else if (valid[ATTRIBUTED_FILE_MODIFIERS]) scope = ATTRIBUTED_FILE_MODIFIERS;
  else if (valid[FILE_MODIFIERS]) scope = FILE_MODIFIERS;
  else if (valid[LOCAL_MODIFIERS] && !seen[ACCESS]) scope = LOCAL_MODIFIERS;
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

static bool continues_operator(TSLexer *l, int32_t first) {
  bool single = true;
  while (operator_character(l, first)) {
    if (take(l, '/')) {
      if (comment_start(l)) return true;
    } else advance(l);
    single = false;
  }
  if (single && first == '?') return true;
  return take(l, ':') ? l->lookahead != ':' : right_space(l);
}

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
    return !continues_operator(l, first) && emit(l, UNSAFE_PREFIX);
  }
  return !take_word(l, "in") && emit(l, UNSAFE_PREFIX);
}

static bool keyword_label(TSLexer *l, const char *word) {
  static const char *const contextual[] = {"any", "await", "some"};
  bool keyword = IN_LIST(word, contextual) || reserved(word);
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
                       : skip_name(l, word) && !reserved(word)) &&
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
  Layout gap = skip_layout(l, false);
  if (gap.newline || !nonsending_detail(l) || !skip_gap(l)) return false;
  return (one_of(l->lookahead, "([@") || skip_type_name(l)) &&
    emit(l, gap.separated ? UNEXPECTED : BEFORE_TYPE_OPERAND);
}

static bool unknown_default(TSLexer *l) {
  return take(l, '@') &&
    skip_gap(l) &&
    take_word(l, "unknown") &&
    skip_gap(l) &&
    take_word(l, "default");
}

static bool actor_name(TSLexer *l) {
  if (!skip_gap(l)) return false;
  if (l->lookahead == '@') return !unknown_default(l);
  Keyword word;
  do
    if (!skip_gap(l) || !skip_name(l, word)) return false;
  while (declaration_keyword(word));
  return !reserved(word);
}

static bool introduces_name(TSLexer *l, const char *word) {
  if (!strcmp(word, "actor")) return actor_name(l);
  Keyword next;
  return !strcmp(word, "macro") &&
    skip_gap(l) &&
    skip_name(l, next) &&
    !reserved(next);
}

static bool read_modifiers(TSLexer *l, Keyword word, Modifiers *list) {
  static const char *const members[] = {"func", "let", "subscript", "var"};
  static const char *const others[] = {"associatedtype", "deinit", "init"};
  Modifiers before_class = {0};
  bool class_last = false, package = false;
  for (enum Modifier kind; (kind = modifier(word));) {
    bool attached = l->lookahead == '(';
    Layout layout = skip_layout(l, false);
    if (layout.incomplete || layout.slash) return false;
    package = !strcmp(word, "package");
    if ((!layout.newline || package) && take(l, '(')) {
      if (!modifier_detail(l, kind, word)) {
        list->names_only = !attached && list->count;
        return false;
      }
      list->name |= !strcmp(word, "open");
      package = false;
      if (!skip_gap(l)) return false;
    }
    class_last = !strcmp(word, "class");
    if (class_last) {
      before_class = *list;
      list->class_keyword = true;
    }
    list->seen[kind] = true;
    list->count++;
    list->misplaced = l->lookahead == '@';
    if (list->misplaced) return !unknown_default(l);
    if (!read_keyword(l, word)) word[0] = 0;
  }
  if (!list->count) return false;
  list->name |= package && !strcmp(word, "case");
  if (!*word && take(l, '#')) {
    Keyword name;
    bool expansion = member_name(l);
    read_pound_name(l, name);
    list->misplaced =
      diagnostic(name) || (directive(name) && !ends_branch(name));
    if (list->misplaced) return true;
    list->macro = expansion && pound_token(name, false) == MACRO_POUND;
    if (class_last && list->macro) return false;
  }
  list->member = list->macro || IN_LIST(word, members);
  if (list->class_keyword && !list->member) {
    *list = before_class;
    return list->count &&
      !IN_LIST(word, others) &&
      !declaration_keyword(word) &&
      !introduces_name(l, word);
  }
  bool declaration = list->member ||
    IN_LIST(word, others) ||
    (declaration_keyword(word) &&
      (list->count > 1 || strcmp(word, "operator"))) ||
    introduces_name(l, word);
  list->names_only = !declaration && list->count > 1;
  return declaration;
}

static bool modifier_list(TSLexer *l, const bool *valid, Keyword word) {
  Modifiers list = {0};
  if (!read_modifiers(l, word, &list) || (list.name && valid[STRING_OPEN]))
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
  return type_name(word) || IN_LIST(word, starters);
}

static bool specifier_type_follows(TSLexer *l, Layout gap, bool tuple_start) {
  Keyword word;
  if (gap.slash || gap.incomplete) return false;
  if (tuple_start && name_start(l->lookahead)) return take_word(l, "inout");
  if (take(l, '~')) return gap.separated && !continues_operator(l, '~');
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

static bool parameter_follows(TSLexer *l) {
  Keyword word;
  if (!read_keyword(l, word)) return true;
  bool ownership = !strcmp(word, "inout");
  if (ownership && (!skip_gap(l) || !read_keyword(l, word))) return true;
  return strcmp(word, "_const") ||
    !skip_gap(l) ||
    !name_start(l->lookahead) ||
    (!ownership && take_word(l, "inout"));
}

static unsigned
read_type_specifiers(TSLexer *l, const bool *valid, unsigned first) {
  unsigned seen = 0;
  unsigned current = first;
  while (current) {
    bool contextual = current != TYPE_INOUT || valid[OPERAND_SPECIFIERS];
    if (current == TYPE_NONSENDING) {
      if (l->lookahead != '(') break;
      if (!nonsending_detail(l)) return 0;
      contextual = false;
    }
    Layout gap = skip_layout(l, false);
    if (gap.slash || gap.incomplete) return 0;
    if (!type_start(l->lookahead)) break;
    bool suppressed = take(l, '~');
    if (
      suppressed && contextual && (!gap.separated || continues_operator(l, '~'))
    )
      return 0;
    Keyword next;
    bool named = !suppressed && name_start(l->lookahead);
    bool keyword = named && read_keyword(l, next);
    if (keyword && !type_starter(next)) break;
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
  if (valid[OPERAND_SPECIFIERS]) {
    if (first == TYPE_NONSENDING) return emit(l, BEFORE_TYPE_MODIFIER);
    if (first == TYPE_INOUT) return emit(l, OPERAND_SPECIFIERS);
  }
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

static bool word_prefix(TSLexer *l, const bool *valid, bool known_names) {
  Keyword word;
  bool initial = l->lookahead >= 128;
  if (!read_keyword(l, word))
    return valid[SUPPLEMENTARY_WORD] && supplementary_word(l, initial);
  if (valid[CONST_MODIFIER] && !strcmp(word, "_const"))
    return finish(l, CONST_MODIFIER);
  if (valid[INHERITANCE_AT] && !strcmp(word, "nonisolated")) {
    if (!valid[INHERITANCE_SPECIFIERS] && !valid[BEFORE_CONST_TYPE])
      return emit(l, BEFORE_TYPE_MODIFIER);
    if (l->lookahead != '(') {
      Layout layout = skip_layout(l, false);
      return !layout.slash &&
        (layout.newline || l->lookahead != '(') &&
        emit(l, BEFORE_TYPE_MODIFIER);
    }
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
    return specifier_type_follows(
             l,
             skip_layout(l, false),
             valid[KEYWORD_LABEL]
           ) &&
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
  return !known_names && modifier_list(l, valid, word);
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
    if (!skip_quoted(l)) return false;
  } else if (!simple) skip_word(l);
  if (!simple) name[0] = 0;
  return true;
}

static bool attribute_name(TSLexer *l, Keyword name, bool *escaped) {
  return read_name(l, name, escaped) &&
    (*escaped || !strcmp(name, "rethrows") || !reserved(name));
}

static bool bare_attribute(const char *name) {
  static const char *const names[] = {
    "Sendable",
    "concurrent",
    "noDerivative",
    "_addressable",
    "_local",
    "_noMetadata"
  };
  return IN_LIST(name, names);
}

static bool attribute_at(TSLexer *l, const bool *valid) {
  static const char *const declaration_only[] = {
    "const",
    "constInitialized",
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
    "safe",
    "testable",
    "UIApplicationMain",
    "usableFromInline",
    "used",
    "warn_unqualified_access",
    "IBOutlet",
    "IBDesignable",
    "IBAction",
    "IBInspectable",
    "IBSegueAction"
  };
  static const char *const declaration_arguments[] =
    {"c", "implementation", "nonexhaustive", "section"};
  static const char *const specifiers[] = {"__owned", "__shared", "sending"};
  static const char *const inherited[] =
    {"unchecked", "retroactive", "nonisolated", "preconcurrency", "unsafe"};
  static const struct {
    const char *name;
    enum Token token;
  } dedicated[] = {
    {"objc", OBJC_AT},
    {"inline", INLINE_AT},
    {"export", EXPORT_AT},
    {"_effects", EFFECTS_AT},
    {"attached", ATTACHED_AT},
    {"freestanding", FREESTANDING_AT},
    {"available", AVAILABLE_AT},
    {"_spi_available", AVAILABLE_AT},
    {"backDeployed", BACK_DEPLOYED_AT},
    {"_backDeploy", BACK_DEPLOYED_AT},
    {"_documentation", DOCUMENTATION_AT},
    {"_originallyDefinedIn", ORIGINALLY_DEFINED_IN_AT},
    {"specialized", SPECIALIZED_AT},
    {"_specialize", SPECIALIZED_AT},
    {"isolated", ISOLATED_AT},
    {"convention", CONVENTION_AT},
    {"escaping", ESCAPING_AT},
    {"autoclosure", AUTOCLOSURE_AT}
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
  if (!layout.slash && !layout.incomplete && take(l, ':') && take(l, ':'))
    return !(bare && valid[CONVENTION_AT]) && emit(l, ATTRIBUTE_AT);
  if (bare && (valid[CONVENTION_AT] || !modifier(name)))
    return emit(l, BARE_ATTRIBUTE_AT);
  if (!strcmp(name, "noescape")) return false;
  if (!strcmp(name, "differentiable")) {
    if (valid[DIFFERENTIABLE_AT]) return emit(l, DIFFERENTIABLE_AT);
    bool type = take(l, '(') &&
      skip_group(l, MAX_TYPE_DEPTH, ')') &&
      !specifier_type_follows(l, skip_layout(l, false), false);
    return emit(l, type ? BARE_ATTRIBUTE_AT : ATTRIBUTE_AT);
  }
  if (!escaped && IN_LIST(name, specifiers))
    return !specifier_type_follows(l, layout, false) && emit(l, ATTRIBUTE_AT);
  if (!strcmp(name, "abi")) {
    enum Token token = valid[CLASS_MODIFIERS] ? CLASS_ABI_AT
      : valid[MEMBER_MODIFIERS]               ? MEMBER_ABI_AT
                                              : FILE_ABI_AT;
    return valid[token] && emit(l, token);
  }
  for (unsigned i = 0; i < COUNT_OF(dedicated); ++i) {
    if (!strcmp(name, dedicated[i].name)) {
      enum Token token = dedicated[i].token;
      return valid[token] && emit(l, token);
    }
  }
  if (IN_LIST(name, inherited)) {
    if (valid[INHERITANCE_AT]) return emit(l, INHERITANCE_AT);
    return (!strcmp(name, "preconcurrency") || !strcmp(name, "unsafe")) &&
      valid[DECLARATION_AT] &&
      emit(l, DECLARATION_AT);
  }
  if (IN_LIST(name, declaration_only))
    return valid[DECLARATION_AT] && emit(l, DECLARATION_AT);
  if (IN_LIST(name, declaration_arguments)) {
    if (!valid[DECLARATION_AT]) return finish(l, UNEXPECTED);
    return !one_of(l->lookahead, "!&.<?") && emit(l, ATTRIBUTE_AT);
  }
  if (!escaped && !strcmp(name, "unknown"))
    return !valid[DECLARATION_AT] && emit(l, ATTRIBUTE_AT);
  enum Modifier kind = modifier(name);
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

typedef enum { CODE, INTERPOLATION, LINE_INTERPOLATION } GroupMode;

static bool read_group(
  TSLexer *l,
  unsigned depth,
  GroupMode mode,
  int32_t close,
  Keyword end
);
static Layout
read_attribute(TSLexer *l, unsigned depth, bool type, Keyword end);

static bool
skip_string(TSLexer *l, uint32_t hashes, unsigned depth, bool check) {
  unsigned quotes = 0;
  while (quotes < 3 && take(l, '"')) ++quotes;
  bool triple = quotes == 3;
  bool multiline = triple && (!hashes || eol(l->lookahead));
  if (check && multiline && !eol(l->lookahead)) return false;
  if (!multiline && quotes > 1 && take_hashes(l, hashes)) return true;
  while (!l->eof(l)) {
    if (!multiline && eol(l->lookahead) && !(multiline = triple && !check))
      return false;
    if (take(l, '\\')) {
      if (!take_hashes(l, hashes)) continue;
      if (take(l, '(')) {
        GroupMode mode = multiline ? INTERPOLATION : LINE_INTERPOLATION;
        if (
          !read_group(l, depth, mode, ')', NULL) &&
          (check || !multiline || !eol(l->lookahead))
        )
          return false;
      } else if (!multiline && eol(l->lookahead)) continue;
      else if (check) {
        if (multiline && (eol(l->lookahead) || blank(l->lookahead))) {
          if (!blank_to_eol(l)) return false;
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

static int32_t closing_bracket(int32_t open) {
  return open == '(' ? ')' : open == '[' ? ']' : open == '{' ? '}' : 0;
}

static bool read_group(
  TSLexer *l,
  unsigned depth,
  GroupMode mode,
  int32_t close,
  Keyword end
) {
  if (!depth--) return false;
  bool code = mode == CODE;
  while (!l->eof(l)) {
    if (mode == LINE_INTERPOLATION && eol(l->lookahead)) return false;
    if (take(l, close)) return true;
    if (code && l->lookahead == '}') return false;
    uint32_t hashes = take_all_hashes(l);
    int32_t c = l->lookahead;
    if (end && hashes == 1 && c == 'e') {
      if (read_pound_name(l, end) && directive(end)) return true;
      end[0] = 0;
    } else if (c == '"') {
      if (!skip_string(l, hashes, depth, false) && !end) return false;
    } else if (c == '`') {
      Keyword word;
      if (!skip_name(l, word) && !end) return false;
    } else if (take(l, '/')) {
      bool newline = false;
      if (hashes) {
        if (!extended_regex(NULL, l, hashes)) return false;
      } else if (take(l, '/')) skip_line(l);
      else if (take(l, '*') && !block_comment_body(NULL, l, &newline))
        return false;
    } else if (!hashes) {
      advance(l);
      int32_t nested = code || c == '(' ? closing_bracket(c) : 0;
      if (!nested) continue;
      if (
        !read_group(l, depth, mode, nested, end) &&
        (!code || l->lookahead != '}')
      )
        return false;
      if (end && *end) return true;
    }
  }
  return false;
}

static bool skip_group(TSLexer *l, unsigned depth, int32_t close) {
  return read_group(l, depth, CODE, close, NULL);
}

static bool skip_condition(TSLexer *l) {
  while (!read_layout(l, false, true).newline && !l->eof(l))
    if (!take(l, '(')) advance(l);
    else if (!skip_group(l, MAX_TYPE_DEPTH, ')')) return false;
  return true;
}

static bool member_branch(TSLexer *l) {
  Keyword word;
  for (;;) {
    if (!skip_condition(l) || !skip_gap(l)) return false;
    if (!take(l, '#')) break;
    if (!read_pound_name(l, word) || strcmp(word, "if")) return false;
  }
  return take(l, '.') && skip_gap(l) && member_name(l);
}

typedef struct {
  Keyword word;
  bool name;
  bool statement;
  bool conditional;
  bool condition_name;
  bool branch_end;
  bool closure_label;
  bool effect;
  bool member;
  bool modifier_name;
} LineStart;

enum ModifierContext { CHECK_MODIFIERS, IN_MODIFIERS, MODIFIER_NAMES };

static LineStart line_start(TSLexer *l, enum ModifierContext context) {
  static const char *const starters[] = {
    "break",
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
    if (read_pound_name(l, next)) {
      start.conditional = !strcmp(next, "if");
      start.branch_end = ends_branch(next);
      start.statement =
        directive(next) || diagnostic(next) || !strcmp(next, "line");
      if (start.conditional) {
        start.condition_name = actor_name(l);
        start.member = member_branch(l);
      }
    }
    return start;
  }
  const char *word = start.word;
  start.name = skip_name(l, start.word);
  if (!start.name) return start;
  start.conditional = !strcmp(word, "if") || !strcmp(word, "switch");
  start.statement = declaration_keyword(word) || IN_LIST(word, starters);
  Layout layout = skip_layout(l, false);
  if (layout.incomplete || layout.slash) return start;
  if (take(l, ':')) {
    if (l->lookahead == ':') return start;
    start.statement |= !start.conditional;
    start.closure_label = closure_after_colon(l, word);
    return start;
  }
  bool detached = layout.newline && strcmp(word, "package");
  if (start.statement || (detached && l->lookahead == '(')) return start;
  if (!strcmp(word, "repeat")) start.statement = l->lookahead == '{';
  else if (!strcmp(word, "discard"))
    start.statement = !layout.newline &&
      skip_name(l, next) &&
      strcmp(next, "as") &&
      strcmp(next, "is");
  else if (modifier(word)) {
    if (context != CHECK_MODIFIERS) {
      start.modifier_name = context == MODIFIER_NAMES && layout.newline;
      start.effect =
        !strcmp(word, "async") && (skip_arrow(l) || take_word(l, "throws"));
      return start;
    }
    Modifiers list = {0};
    memcpy(next, word, sizeof(next));
    start.statement =
      read_modifiers(l, next, &list) ? !list.name : !strcmp(next, "operator");
    start.modifier_name = layout.newline && list.names_only;
    start.effect =
      !strcmp(word, "async") && (!strcmp(next, "throws") || skip_arrow(l));
  } else start.statement = introduces_name(l, word);
  return start;
}

static bool follows_specialization(TSLexer *l) {
  static const char *const members[] =
    {"associatedtype", "deinit", "init", "subscript"};
  Layout layout = skip_layout(l, false);
  if (layout.incomplete || layout.slash) return false;
  if (l->eof(l)) return true;
  int32_t c = l->lookahead;
  if (c == '(' || c == '[') return !layout.newline;
  if (take(l, '.')) return l->lookahead != '.' && operator_ends(l);
  if (layout.separated && take(l, '&'))
    return operator_ends(l) && (comment_start(l) || right_space(l));
  if (one_of(c, ")]{},;:") || (!layout.separated && (c == '!' || c == '?')))
    return true;
  LineStart start = line_start(l, CHECK_MODIFIERS);
  if (!layout.newline)
    return !strcmp(start.word, "case") || !strcmp(start.word, "default");
  return (start.statement && !start.branch_end) ||
    start.conditional ||
    IN_LIST(start.word, members);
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
  CASE_LIST = 256,
  LIST_END = 512,
};

static const unsigned swift_version[] = {6, 4, 4};

static bool decimal_component(TSLexer *l, uint64_t limit, uint64_t *value) {
  if (!decimal(l->lookahead)) return false;
  *value = 0;
  do {
    unsigned digit = digit_value(l->lookahead);
    if (*value > (limit - digit) / 10) return false;
    *value = *value * 10 + digit;
    advance(l);
  } while (decimal(l->lookahead));
  return true;
}

static unsigned compiler_build(TSLexer *l) {
  uint32_t hashes = take_all_hashes(l);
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
    if (!decimal(l->lookahead)) return 0;
    unsigned part = 0;
    unsigned current =
      index < COUNT_OF(swift_version) ? swift_version[index] : 0;
    while (decimal(l->lookahead)) {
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
  if (!take(l, '_') || !take_digits(l)) return false;
  return quoted ? take(l, '`') : !word_continuation(l->lookahead);
}

static bool known_platform(const char *name) {
  static const char *const platforms[] = {
    "anyAppleOS",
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
  return IN_LIST(name, platforms);
}

static bool standalone_version(const char *name) {
  return !strcmp(name, "swift") ||
    !strcmp(name, "Swift") ||
    !strcmp(name, "_PackageDescription");
}

static bool condition_platform(TSLexer *l) {
  Keyword name;
  bool escaped;
  return read_name(l, name, &escaped) &&
    !standalone_version(name) &&
    (!known_platform(name) || (skip_gap(l) && decimal(l->lookahead)));
}

static bool unknown_platforms(TSLexer *l) {
  bool versioned = false;
  if (!take(l, '(')) return false;
  do {
    Keyword name;
    bool escaped;
    if (
      !skip_gap(l) ||
      !read_name(l, name, &escaped) ||
      standalone_version(name) ||
      known_platform(name) ||
      !skip_gap(l)
    )
      return false;
    versioned |= decimal(l->lookahead);
    if (!versioned) return false;
    while (decimal(l->lookahead) || l->lookahead == '.') advance(l);
    if (!skip_gap(l)) return false;
  } while (take(l, ','));
  return l->lookahead == ')';
}

static bool argument_version(TSLexer *l, bool labeled) {
  if (labeled) {
    Keyword label;
    if (
      !read_keyword(l, label) ||
      (strcmp(label, "_version") && strcmp(label, "_underlyingVersion")) ||
      !skip_gap(l) ||
      !take(l, ':') ||
      !skip_gap(l)
    )
      return false;
  }
  if (!take_digits(l) && labeled) return false;
  if (!labeled && l->lookahead != '.') return false;
  while (take(l, '.'))
    if (!take_digits(l)) return false;
  return labeled ? skip_gap(l) && one_of(l->lookahead, ",)")
                 : !word_continuation(l->lookahead);
}

static void clear_unchecked(Scanner *s) {
  if (s->unchecked_bytes) s->bytes -= 4 + s->unchecked_bytes;
  s->operand = s->unchecked_bytes = 0;
}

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

static bool close_parenthesis(TSLexer *l) {
  return (!take(l, ',') || skip_gap(l)) && take(l, ')');
}

static unsigned
condition_atom(TSLexer *l, bool unchecked, bool *newline, bool *call) {
  Keyword name;
  bool quoted;
  if (!read_name(l, name, &quoted)) return 0;
  bool known = name[0] != 0;
  *newline = read_layout(l, false, true).newline;
  while (!*newline && take(l, '.')) {
    known = false;
    if (!skip_gap(l) || !skip_name(l, name)) return 0;
    *newline = read_layout(l, false, true).newline;
  }
  if (!*newline && take(l, '(')) {
    bool build = known && !strcmp(name, "_compiler_version");
    bool version =
      build || (known && (!strcmp(name, "swift") || !strcmp(name, "compiler")));
    if (version) {
      if (!skip_gap(l)) return 0;
      unsigned value = build && !unchecked && one_of(l->lookahead, "#\"")
        ? compiler_build(l)
        : version_condition(l);
      if (value && skip_gap(l) && close_parenthesis(l)) return value;
    }
    *call = true;
    if (!skip_group(l, MAX_TYPE_DEPTH, ')')) return 0;
    return version && unchecked ? VERSION_UNMATCHED : UNMATCHED | MATCHED;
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
      if (!close_parenthesis(l)) return 0;
    } else {
      bool call = false;
      value = condition_atom(l, unchecked, &newline, &call);
      if (unchecked && call && !mark_unchecked(s, *operand)) return 0;
    }
    if (!value) return 0;
    if (inactive)
      value = value & (VERSION_MATCHED | VERSION_UNMATCHED) ? VERSION_UNMATCHED
                                                            : UNMATCHED;
    else if (negate)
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

static bool attribute_branch(const Scanner *s) {
  return s->levels &&
    s->branches[s->levels - 1] & ATTRIBUTE_LIST &&
    !(s->branches[s->levels - 1] & ITEM_LIST);
}

static bool declaration_start(TSLexer *l) {
  if (l->eof(l)) return true;
  Keyword word;
  Modifiers list = {0};
  if (!read_keyword(l, word) || !strcmp(word, "precedencegroup")) return false;
  return declaration_keyword(word) ||
    introduces_name(l, word) ||
    (read_modifiers(l, word, &list) && !list.name);
}

static unsigned conditional_list(TSLexer *l) {
  unsigned depth = 1, list = ITEM_LIST;
  bool attribute = false, first = true;
  Layout after = {0};
  for (;;) {
    Layout gap = skip_layout(l, false);
    if (gap.slash || gap.incomplete) return list;
    bool starts_line = after.newline || gap.newline;
    Keyword word = {0};
    after = (Layout){0};
    if (take(l, '@')) {
      attribute = true;
      after = read_attribute(l, MAX_TYPE_DEPTH, false, word);
      if (after.incomplete) return list;
      if (!*word) continue;
    } else if (!take(l, '#')) {
      if (!depth) return list | LIST_END;
      bool cases = first &&
        read_keyword(l, word) &&
        (!strcmp(word, "case") || !strcmp(word, "default"));
      return cases ? list | CASE_LIST : list;
    } else if (l->lookahead != '`' && !read_pound_name(l, word)) return list;
    first &= !attribute && strcmp(word, "endif");
    if (!strcmp(word, "if") || (depth && !strcmp(word, "elseif"))) {
      if (!strcmp(word, "if") && !depth++) attribute = false;
      if (!skip_condition(l)) return list;
    } else if (depth && !strcmp(word, "endif")) {
      if (!starts_line) return list;
      if (--depth) continue;
      if (!attribute) return list;
      list = ATTRIBUTE_LIST | ITEM_LIST;
    } else if (!depth || strcmp(word, "else"))
      return depth || directive(word) ? list : ATTRIBUTE_LIST;
  }
}

static bool
directive_end(Scanner *s, TSLexer *l, const bool *valid, enum Token end) {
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
  const unsigned lists = ATTRIBUTE_LIST | ITEM_LIST;
  if (end != ENDIF_END && s->levels && !(s->branches[s->levels - 1] & lists)) {
    unsigned outer = s->levels > 1 ? s->branches[s->levels - 2] : 0;
    unsigned list = outer & ATTRIBUTE_LIST ? outer : conditional_list(l);
    if (list & LIST_END && declaration_start(l)) list = ATTRIBUTE_LIST;
    s->branches[s->levels - 1] |= (uint8_t)(list & lists);
  }
  return valid[end] && emit(l, end);
}

typedef struct {
  TSLexer lexer;
  TSLexer *source;
  Scanner *scanner;
  bool high, invalid, invalid_at_end;
  uint32_t regex_hashes, matched;
  bool name, escaped, closed;
} InactiveInput;

static void inactive_advance(TSLexer *l, bool skip) {
  InactiveInput *in = (InactiveInput *)l;
  int32_t c = l->lookahead;
  if (c < 0 || in->high != between(c, 0xdc00, 0xdfff)) in->invalid = true;
  in->high = between(c, 0xd800, 0xdbff);
  in->source->advance(in->source, skip);
  l->lookahead = in->source->lookahead;
  if (in->name) {
    in->name = !eol(c);
    in->closed = c == '`';
  } else if (in->regex_hashes) {
    if (c == '/' && !in->escaped) in->matched = 1;
    else in->matched = in->matched && c == '#' ? in->matched + 1 : 0;
    in->escaped = c == '\\' && !in->escaped;
    in->closed = in->matched > in->regex_hashes;
  }
  if (in->closed) l->lookahead = 0;
  if (
    (c == '\n' || (c == '\r' && l->lookahead != '\n')) &&
    !scan_indentation(in->scanner, l, c == '\n')
  )
    in->invalid = true;
}

static bool inactive_eof(const TSLexer *l) {
  const InactiveInput *in = (const InactiveInput *)l;
  return in->closed || in->source->eof(in->source);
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
    .scanner = s,
  };
  TSLexer *l = &input.lexer;
  if (!l->eof(l) && space(l->lookahead)) {
    while (!l->eof(l) && space(l->lookahead)) advance(l);
    s->trivia = NO_TRIVIA;
    return !input.invalid && finish(source, CONTINUATION);
  }
  unsigned depth = 0, outer_depth = 0;
  bool content = false, first = true, ended = false;
  for (;;) {
    if (input.closed) {
      input.closed = input.name = false;
      input.regex_hashes = 0;
      l->lookahead = source->lookahead;
      l->mark_end(l);
      depth = outer_depth;
      ended = false;
    }
    bool pending = input.name || input.regex_hashes;
    if (l->eof(l) || (ended && !pending)) break;
    if (ended || space(l->lookahead)) {
      advance(l);
      continue;
    }
    uint32_t hashes = 0;
    while (take(l, '#')) {
      ++hashes;
      if (l->lookahead != '#') continue;
      content = true;
      l->mark_end(l);
    }
    bool comment = false;
    if (l->lookahead == '"') {
      if (!skip_string(l, hashes, MAX_TYPE_DEPTH, first) && first)
        return finish(source, UNEXPECTED);
    } else if (hashes && take(l, '/')) {
      if (first) {
        if (!extended_regex(NULL, l, hashes)) return finish(source, UNEXPECTED);
      } else {
        if (blank_to_eol(l) && !input.regex_hashes) {
          input.regex_hashes = hashes;
          input.matched = 0;
          input.escaped = false;
          outer_depth = depth;
        }
        bool closed = false;
        while (!closed && !l->eof(l) && !eol(l->lookahead))
          closed = regex_closes(l, hashes);
      }
    } else if (hashes) {
      Keyword word;
      if (read_pound_name(l, word)) {
        bool end = !strcmp(word, "endif");
        if (!strcmp(word, "if")) ++depth;
        else if (depth) depth -= end;
        else if (ends_branch(word)) {
          ended = true;
          continue;
        }
      }
    } else if (take(l, '/')) {
      if (take(l, '/')) {
        comment = true;
        skip_line(l);
      } else if (take(l, '*')) {
        comment = true;
        bool newline = false;
        if (!block_comment_body(NULL, l, &newline) && !input.closed)
          return finish(source, UNEXPECTED);
      }
    } else if (!pending && take(l, '`')) {
      input.name = true;
      outer_depth = depth;
    } else if (take(l, '\'')) {
      if (first) return finish(source, UNEXPECTED);
      while (!l->eof(l) && !eol(l->lookahead) && !take(l, '\''))
        if (!take(l, '\\') || !eol(l->lookahead)) advance(l);
    } else advance(l);
    if (!comment) first = false;
    content = true;
    l->mark_end(l);
  }
  if (!content || input.invalid_at_end) return false;
  unsigned list = s->branches[s->levels - 1];
  bool items = valid[TOP_ITEM_START] || declaration_modifiers(valid);
  bool member = valid[MEMBER_MODIFIERS] || valid[CLASS_MODIFIERS];
  bool attribute = list & ATTRIBUTE_LIST &&
    (items ? member || !(list & ITEM_LIST) : valid[INACTIVE_ATTRIBUTE]);
  enum Token token = attribute ? INACTIVE_ATTRIBUTE : INACTIVE_CODE;
  return emit(source, valid[token] ? token : UNEXPECTED);
}

static TypeEnd skip_generic_argument(TSLexer *l, unsigned depth) {
  if (!skip_gap(l)) return NO_TYPE;
  if (!take(l, '-') && !decimal(l->lookahead)) return skip_type(l, depth);
  if (!decimal(l->lookahead)) return NO_TYPE;
  skip_word(l);
  Layout layout = skip_layout(l, false);
  if (layout.slash || layout.incomplete) return NO_TYPE;
  if (layout.newline || l->lookahead != 'o') return PLAIN_TYPE;
  return take_word(l, "of") ? COUNT_TYPE : NO_TYPE;
}

static bool
skip_generic_arguments(TSLexer *l, unsigned depth, bool after_slash) {
  if (one_of(l->lookahead, "-~") || !depth--) return false;
  do {
    Layout layout = skip_layout(l, after_slash);
    if (layout.slash || layout.incomplete) return false;
    if (take(l, '>')) return true;
    if (skip_generic_argument(l, depth) != PLAIN_TYPE) return false;
    after_slash = false;
  } while (take(l, ','));
  return take(l, '>');
}

static const char *const type_operators[] = {"any", "each", "some"};

static bool skip_type_operand(TSLexer *l, unsigned depth) {
  if (!skip_gap(l)) return false;
  bool suppressed = take(l, '~');
  int32_t open = l->lookahead;
  if (suppressed || !one_of(open, "([")) return skip_type_name(l);
  advance(l);
  return skip_group(l, depth, closing_bracket(open));
}

static Layout
read_attribute(TSLexer *l, unsigned depth, bool type, Keyword end) {
  const Layout none = {.incomplete = true};
  Layout layout;
  Keyword word;
  bool escaped = l->lookahead == '`';
  if (type && escaped) {
    if (!attribute_name(l, word, &escaped)) return none;
  } else if (!skip_name(l, word) || reserved(word)) return none;
  bool operand = !escaped && IN_LIST(word, type_operators);
  bool bare = type &&
    (bare_attribute(word) ||
      !strcmp(word, "autoclosure") ||
      !strcmp(word, "escaping"));
  for (;;) {
    layout = skip_layout(l, false);
    if (layout.incomplete || layout.slash) return none;
    if (operand || take(l, '&')) {
      if (!skip_type_operand(l, depth)) return none;
      operand = false;
    } else if (take(l, '<')) {
      if (!skip_generic_arguments(l, depth, false)) return none;
    } else if (take(l, ':')) {
      if (!take(l, ':') || !skip_gap(l) || !skip_type_name(l)) return none;
    } else if (take(l, '.')) {
      if (take(l, '.')) {
        if (!take(l, '.')) return none;
        layout.separated = false;
        break;
      }
      if (!skip_gap(l) || !skip_type_name(l)) return none;
    } else if (layout.separated) return layout;
    else if (!take(l, '?') && !take(l, '!')) break;
    bare = false;
  }
  layout.incomplete =
    !bare && take(l, '(') && !read_group(l, depth, CODE, ')', end);
  return layout;
}

static bool skip_attribute(TSLexer *l, unsigned depth) {
  return !read_attribute(l, depth, false, NULL).incomplete;
}

static bool skip_attributes(TSLexer *l) {
  while (take(l, '@'))
    if (!skip_attribute(l, MAX_TYPE_DEPTH) || !skip_gap(l)) return false;
  return true;
}

static bool skip_effect(TSLexer *l, const char *word, unsigned depth) {
  static const char *const effects[] = {"async", "rethrows", "throws"};
  return IN_LIST(word, effects) &&
    skip_gap(l) &&
    (!take(l, '(') || skip_group(l, depth, ')'));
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
        if (!named || !skip_gap(l) || !skip_type_name(l)) return NO_TYPE;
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
        if (!skip_type_name(l)) return NO_TYPE;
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
        if (!strcmp(word, "of")) return layout.newline ? NO_TYPE : COUNT_TYPE;
        if (!skip_effect(l, word, depth)) return NO_TYPE;
        named = false;
        separated = true;
    }
  }
}

static const char *const type_specifiers[] =
  {"inout", "nonisolated", "repeat", "sending"};

static TypeEnd
finish_name(TSLexer *l, const char *word, unsigned depth, bool separated) {
  bool placeholder = !strcmp(word, "_");
  return placeholder || type_name(word)
    ? finish_type(l, depth, !placeholder, separated)
    : NO_TYPE;
}

static TypeEnd skip_constraint(TSLexer *l, unsigned depth, bool contextual) {
  if (!skip_gap(l)) return NO_TYPE;
  if (take(l, '~'))
    return skip_type_name(l) ? finish_type(l, depth, true, false) : NO_TYPE;
  if (take(l, '('))
    return skip_tuple_type(l, depth) ? finish_type(l, depth, false, false)
                                     : NO_TYPE;
  if (take(l, '['))
    return skip_bracket_type(l, depth) ? finish_type(l, depth, false, false)
                                       : NO_TYPE;
  Keyword word;
  return skip_name(l, word) && (contextual || !IN_LIST(word, type_operators))
    ? finish_name(l, word, depth, false)
    : NO_TYPE;
}

static TypeEnd
finish_word(TSLexer *l, const char *word, unsigned depth, bool separated) {
  return IN_LIST(word, type_operators) ? skip_constraint(l, depth, true)
                                       : finish_name(l, word, depth, separated);
}

static TypeEnd skip_tuple_element(TSLexer *l, unsigned depth) {
  static const char *const contextual[] =
    {"__owned", "__shared", "_const", "borrowing", "consuming", "isolated"};
  for (bool labeled = false;; labeled = true) {
    if (!skip_gap(l)) return NO_TYPE;
    if (!name_start(l->lookahead)) return skip_type(l, depth);
    Keyword word;
    if (!skip_name(l, word)) return NO_TYPE;
    Layout layout = skip_layout(l, false);
    if (layout.slash || layout.incomplete) return NO_TYPE;
    if (!labeled && take(l, ':')) {
      if (!take(l, ':')) continue;
      return skip_gap(l) && skip_type_name(l)
        ? finish_type(l, depth, true, false)
        : NO_TYPE;
    }
    int32_t c = l->lookahead;
    bool named = name_start(c);
    if (
      IN_LIST(word, type_specifiers) ||
      (IN_LIST(word, contextual) && type_start(c))
    )
      continue;
    if (labeled || !named || IN_LIST(word, type_operators))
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
      if (read_attribute(l, depth, true, NULL).incomplete) return NO_TYPE;
    }
    if (!name_start(l->lookahead)) return skip_constraint(l, depth, false);
    if (!skip_name(l, word)) return NO_TYPE;
    if (
      !strcmp(word, "nonisolated") && take(l, '(') && !skip_group(l, depth, ')')
    )
      return NO_TYPE;
  } while (IN_LIST(word, type_specifiers));
  return finish_word(l, word, depth, false);
}

static bool generic_arguments_follow(TSLexer *l, bool after_slash) {
  return skip_generic_arguments(l, MAX_TYPE_DEPTH, after_slash) &&
    follows_specialization(l);
}

typedef struct {
  Layout layout;
  int32_t end;
  bool specialized;
} Chain;

static Chain skip_chain(TSLexer *l, bool expect_member) {
  Chain chain = {0};
  for (;;) {
    chain.layout = skip_layout(l, false);
    if (chain.layout.incomplete) return chain;
    if (chain.layout.slash) {
      chain.end = '/';
      return chain;
    }
    int32_t first = l->lookahead;
    if (expect_member) {
      Keyword word;
      if (decimal(first)) skip_word(l);
      else if (!skip_name(l, word)) return chain;
      expect_member = false;
    } else if (take(l, '.')) {
      if (op_tail(l->lookahead) || one_of(l->lookahead, ".[")) {
        chain.end = first;
        return chain;
      }
      expect_member = true;
    } else if (take(l, ':')) {
      if (!take(l, ':')) return chain;
      expect_member = true;
    } else if (take(l, '<')) {
      if (!skip_generic_arguments(l, MAX_TYPE_DEPTH, false)) {
        chain.end = first;
        return chain;
      }
      chain.specialized = true;
      continue;
    } else if (!chain.layout.newline && one_of(first, "([")) {
      advance(l);
      if (!skip_group(l, MAX_TYPE_DEPTH, closing_bracket(first))) return chain;
    } else if (
      (chain.layout.separated && !chain.layout.bound) ||
      (!take(l, '?') && !take(l, '!'))
    ) {
      if (op_head(first)) {
        advance(l);
        chain.end = first;
      }
      return chain;
    }
    chain.specialized = false;
  }
}

static bool key_path_separator_follows(TSLexer *l, bool expect_member) {
  Chain chain = skip_chain(l, expect_member);
  return chain.end == '.' &&
    (l->lookahead == '[' ||
      (!chain.specialized && (l->lookahead == '.' || !operator_ends(l))));
}

static bool operator_follows_address(TSLexer *l) {
  Keyword word;
  uint32_t hashes = take_all_hashes(l);
  if (l->lookahead == '"') {
    if (!skip_string(l, hashes, MAX_TYPE_DEPTH, false)) return false;
  } else if (decimal(l->lookahead)) skip_word(l);
  else {
    take(l, '\\');
    skip_name(l, word);
  }
  Chain chain = skip_chain(l, false);
  while (!chain.end && take(l, '{') && skip_group(l, MAX_TYPE_DEPTH, '}'))
    chain = skip_chain(l, false);
  int32_t first = chain.end;
  if (chain.specialized)
    return first ||
      !(chain.layout.newline || l->eof(l) || one_of(l->lookahead, ")]{},;:"));
  if (!first || (one_of(first, "=?") && !op_tail(l->lookahead))) return false;
  bool left = chain.layout.separated && !chain.layout.bound;
  bool right = continues_operator(l, first) || (!left && l->lookahead == '.');
  return first == '<' || left == right;
}

static enum Token member_dot(TSLexer *l, const bool *valid, bool comment) {
  if (!valid[KEY_PATH_ROOT_DOT] || recovering(valid)) return MEMBER_DOT;
  if (!valid[MEMBER_DOT]) return KEY_PATH_ROOT_DOT;
  if (comment && !skip_after_slash(l)) return MEMBER_DOT;
  return key_path_separator_follows(l, true) ? KEY_PATH_ROOT_DOT : MEMBER_DOT;
}

static bool initial_accessor(const char *word) {
  static const char *const names[] = {"didSet", "init", "willSet"};
  return IN_LIST(word, names);
}

static bool closure_signature_follows(TSLexer *l, bool *accessor) {
  if (!skip_gap(l)) return false;
  Keyword word;
  bool prefixed = l->lookahead == '@', first = true;
  if (!skip_attributes(l)) return false;
  if (take(l, '[')) {
    while (!skip_group(l, MAX_TYPE_DEPTH, ']'))
      if (!take(l, '}')) return false;
    if (!skip_gap(l)) return false;
    prefixed = true;
    first = false;
  }
  if (take(l, '(')) {
    if (!skip_group(l, MAX_TYPE_DEPTH, ')') || !skip_gap(l)) return false;
  } else {
    do {
      if (!skip_gap(l) || !skip_name(l, word)) return false;
      if (first) *accessor = initial_accessor(word);
      first = false;
      if (!strcmp(word, "in")) return prefixed;
      if (strcmp(word, "_") && reserved(word)) return false;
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
  advance(l);
  if (!skip_group(l, MAX_TYPE_DEPTH, ')') || !skip_gap(l)) return false;
  Keyword word;
  while (read_keyword(l, word)) {
    if (!skip_effect(l, word, MAX_TYPE_DEPTH) || !skip_gap(l)) return false;
  }
  return skip_arrow(l) && emit(l, BEFORE_TYPE_OPERAND);
}

static bool argument_labels_follow(TSLexer *l) {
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
  return true;
}

static bool selector_follows(TSLexer *l) {
  Keyword word;
  bool labeled = skip_gap(l) &&
    skip_name(l, word) &&
    skip_gap(l) &&
    take(l, ':') &&
    l->lookahead != ':';
  return !labeled || !strcmp(word, "getter") || !strcmp(word, "setter");
}

static bool object_path_follows(TSLexer *l) {
  Keyword word;
  for (bool base = true; skip_gap(l) && skip_name(l, word); base = false) {
    bool self = !strcmp(word, "self") || !strcmp(word, "Self");
    if (base && !self && reserved(word)) return false;
    Layout layout = skip_layout(l, false);
    if (take(l, '(')) {
      if (!argument_labels_follow(l) || !take(l, ')')) return false;
      layout = skip_layout(l, false);
    }
    if (!take(l, '.')) return l->lookahead == ')';
    if (layout.separated != operator_space(l->lookahead)) return false;
  }
  return false;
}

static bool builtin_arguments_follow(TSLexer *l, const char *word) {
  if (!skip_gap(l) || !take(l, '(')) return false;
  if (!strcmp(word, "selector")) return selector_follows(l);
  return strcmp(word, "keyPath") || object_path_follows(l);
}

static bool initial_accessor_follows(TSLexer *l) {
  Keyword word;
  return take(l, '{') &&
    skip_gap(l) &&
    skip_attributes(l) &&
    read_keyword(l, word) &&
    initial_accessor(word);
}

static bool in_expression(const bool *valid) {
  return valid[POSTFIX_OPERATOR] ||
    valid[KEY_PATH_DOT] ||
    valid[BEFORE_TRAILING_CLOSURE];
}

static bool operator_continues(
  TSLexer *l,
  const bool *valid,
  int32_t first,
  bool operand,
  bool bound
) {
  if (first == '<' && valid[SPECIALIZE] && !in_expression(valid)) return true;
  if (first == '<' && !op_tail(l->lookahead)) {
    bool right = right_space(l);
    return (generic_arguments_follow(l, false) && valid[SPECIALIZE]) || right;
  }
  if (first == '.' && l->lookahead != '.' && operator_ends(l)) {
    bool right = comment_start(l) || operator_space(l->lookahead);
    return (valid[IMPORT_DOT] && bound != right) ||
      valid[MEMBER_DOT] ||
      valid[KEY_PATH_ROOT_DOT] ||
      valid[STRING_OPEN] ||
      valid[TYPE_QUESTION];
  }
  if (first == '-' && take(l, '>') && operator_ends(l)) return true;
  if (
    valid[TYPE_QUESTION] &&
    first == '.' &&
    take(l, '.') &&
    take(l, '.') &&
    l->lookahead != '.' &&
    !op_tail(l->lookahead)
  )
    return true;
  return (operand || one_of(first, "&=")) &&
    (bound || continues_operator(l, first));
}

static bool
scan_line(Scanner *s, TSLexer *l, const bool *valid, bool known_names) {
  static const char *const continuations[] =
    {"as", "catch", "else", "is", "rethrows", "throws", "where"};
  bool recovery = recovering(valid);
  if (!recovery && same_line(valid)) return emit(l, LINE_BREAK);
  bool block =
    valid[LINE_BREAK] && valid[DIAGNOSTIC_POUND] && valid[STRING_OPEN];
  if (!recovery && block) return emit(l, CONTINUATION);
  bool operand = valid[POSTFIX_OPERATOR] ||
    valid[ATTACHED_QUESTION] ||
    valid[BEFORE_SUBSCRIPT] ||
    valid[CONDITION_INFIX];
  bool count = valid[INLINE_OF] || valid[INTEGER_OF];
  bool decides = valid[LINE_BREAK] ||
    operand ||
    count ||
    valid[INFIX_OPERATOR] ||
    valid[BEFORE_INITIALIZED] ||
    valid[OWNERSHIP_OPERAND] ||
    valid[BEFORE_IF] ||
    valid[BEFORE_BODY] ||
    valid[BEFORE_NAME] ||
    valid[BEFORE_DECLARATION] ||
    valid[BEFORE_WHILE];
  if (!decides) return emit(l, CONTINUATION);
  enum Token end = valid[LINE_BREAK] ? LINE_BREAK : CONTINUATION;
  Layout layout = skip_layout(l, false);
  if (layout.incomplete) return emit(l, end);
  int32_t first = layout.slash ? '/' : l->lookahead;
  LineStart start = {0};
  bool accessor = false, infix = false;
  if (first == '{') accessor = initial_accessor_follows(l);
  else if (first == '.' || op_head(first)) {
    if (!layout.slash) advance(l);
    infix = operator_continues(
      l,
      valid,
      first,
      operand || valid[INFIX_OPERATOR],
      layout.bound
    );
  } else {
    enum ModifierContext context = valid[CONST_MODIFIER] ? IN_MODIFIERS
      : known_names                                      ? MODIFIER_NAMES
                                                         : CHECK_MODIFIERS;
    start = line_start(l, context);
  }
  const char *word = start.word;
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
    if (first == '#' && start.conditional) {
      if (
        valid[BEFORE_NAME] && valid[BEFORE_DECLARATION] && start.condition_name
      )
        return emit(l, BEFORE_DECLARATION);
      if (valid[BEFORE_IF] && start.member) return emit(l, BEFORE_IF);
    }
    if (first == '{') {
      bool closure = valid[BEFORE_SIGNATURE] && !valid[STRING_OPEN];
      if (
        valid[ACCESSOR_OPEN] ||
        valid[BEFORE_CONTROL_BODY] ||
        valid[BEFORE_MACRO_CLOSURE] ||
        (accessor ? valid[BEFORE_INITIALIZED] : closure)
      )
        return emit(l, CONTINUATION);
      return emit(l, valid[BEFORE_BODY] ? BEFORE_BODY : LINE_BREAK);
    }
    if (valid[THROWS_OPEN] && first == '(') return emit(l, CONTINUATION);
    if (operand && (first == '(' || first == '[')) return emit(l, LINE_BREAK);
    if (valid[BEFORE_DECLARATION] && first == '@')
      return emit(l, unknown_default(l) ? end : BEFORE_DECLARATION);
    if (start.name) {
      if (specifier && (type_name(word) || !strcmp(word, "_")))
        return emit(l, CONTINUATION);
      if (count && !strcmp(word, "of")) return emit(l, LINE_BREAK);
      if (valid[OWNERSHIP_OPERAND] && ownership_operand(word))
        return emit(l, LINE_BREAK);
      if (valid[BEFORE_DECLARATION] && declaration_keyword(word)) {
        bool name = valid[BEFORE_NAME] && !actor_name(l);
        return emit(l, name ? end : BEFORE_DECLARATION);
      }
      if (valid[BEFORE_NAME] && !reserved(word)) return emit(l, BEFORE_NAME);
      if (valid[BEFORE_WHILE] && !strcmp(word, "while"))
        return emit(l, BEFORE_WHILE);
      if (valid[BEFORE_EFFECTS] && !strcmp(word, "async"))
        return emit(l, BEFORE_EFFECTS);
      if (
        IN_LIST(word, continuations) ||
        (valid[BEFORE_CLOSURE_LABEL] && start.closure_label) ||
        start.effect
      )
        return emit(l, CONTINUATION);
    }
  }
  if (
    !recovery &&
    start.modifier_name &&
    end == LINE_BREAK &&
    s->trivia == NO_TRIVIA
  )
    set_trivia(s, BEFORE_MODIFIER_NAME);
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
  Trivia regex = bare_regex(l, false);
  return decide_operator(s, l, regex ? regex : WHOLE_OPERATOR);
}

static bool open_bare_regex(Scanner *s, TSLexer *l, Trivia regex) {
  if (!push(s, REGEX, 0)) return false;
  top(s)->ends_in_star = regex == BEFORE_REGEX_ENDING_IN_STAR;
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
  while (operator_character(l, first) && l->lookahead != '/') {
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
    (!strcmp(word, "let") || !reserved(word));
}

static bool closure_continues(TSLexer *l) {
  if (!skip_group(l, MAX_TYPE_DEPTH, '}')) return false;
  Layout layout = skip_layout(l, false);
  if (layout.incomplete) return false;
  if (layout.slash) return !layout.newline;
  int32_t c = l->lookahead;
  if (c == '{' || c == ',') return true;
  Keyword word;
  if (read_keyword(l, word))
    return !strcmp(word, "where") ||
      (!layout.newline && (!strcmp(word, "as") || !strcmp(word, "is")));
  return !layout.newline && (one_of(c, "([.") || op_head(c));
}

static bool trailing_closure_precedes_body(TSLexer *l) {
  advance(l);
  Layout layout = read_layout(l, false, true);
  if (layout.newline || layout.incomplete) return false;
  if (!layout.slash) {
    bool attributed = l->lookahead == '@';
    Keyword word;
    if (
      skip_attributes(l) &&
      read_keyword(l, word) &&
      (initial_accessor(word) || (!attributed && !strcmp(word, "case")))
    )
      return false;
  }
  return closure_continues(l);
}

static bool postfix_operator_follows(TSLexer *l, int32_t first) {
  int32_t last = first;
  unsigned length = 1;
  bool comment = false;
  while (operator_character(l, first)) {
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
  if (first == '!') return true;
  if (first == '.' || (op_head(first) && first != '/')) {
    advance(l);
    if (first == '.' && l->lookahead != '.' && !op_tail(l->lookahead))
      return true;
    return postfix_operator_follows(l, first);
  }
  Layout layout = skip_layout(l, false);
  if (layout.incomplete || layout.slash) return false;
  if (one_of(l->lookahead, "([")) return !layout.newline;
  if (take(l, '{')) return !before_body || closure_continues(l);
  if (take(l, '#')) {
    Keyword word;
    return read_pound_name(l, word) && !strcmp(word, "if") && member_branch(l);
  }
  return take(l, '.') && l->lookahead != '.' && operator_ends(l);
}

static bool fraction_follows(TSLexer *l) {
  if (!decimal(l->lookahead)) return false;
  while (decimal(l->lookahead) || l->lookahead == '_') advance(l);
  return take(l, '.') && decimal(l->lookahead);
}

static bool touches_member(TSLexer *l) {
  return take(l, '.') && name_start(l->lookahead);
}

static bool
scan_dot(TSLexer *l, const bool *valid, bool left_space, bool separated) {
  l->mark_end(l);
  bool right = operator_space(l->lookahead);
  if (valid[IMPORT_DOT] && !valid[MEMBER_DOT])
    return left_space == right && emit(l, IMPORT_DOT);
  if (!separated) {
    if (valid[DECIMAL_POINT] && decimal(l->lookahead))
      return emit(l, DECIMAL_POINT);
    if (valid[HEX_POINT] && hex_fraction(l)) return emit(l, HEX_POINT);
  }
  bool root = valid[KEY_PATH_ROOT_DOT] && !recovering(valid);
  if (left_space && !root && fraction_follows(l)) return false;
  return (valid[MEMBER_DOT] || valid[KEY_PATH_ROOT_DOT]) &&
    (left_space || !right) &&
    emit(l, member_dot(l, valid, false));
}

static bool effect_follows(TSLexer *l) {
  Keyword word;
  Layout layout = skip_layout(l, false);
  return read_keyword(l, word) &&
    (!strcmp(word, "async") || (!layout.newline && !strcmp(word, "await")));
}

static bool scan_operator(
  Scanner *s,
  TSLexer *l,
  const bool *valid,
  int32_t first,
  Trivia pending,
  bool left_space,
  bool separated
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
  if (
    first == '.' &&
    l->lookahead != '.' &&
    (!op_tail(l->lookahead) ||
      (one_of(l->lookahead, "?!") && valid[MEMBER_DOT] && !after_operand))
  )
    return scan_dot(l, valid, left_space, separated);
  bool bracket = !after_operand || !in_expression(valid);
  if (first == '<' && valid[SPECIALIZE] && bracket) {
    l->mark_end(l);
    if (in_expression(valid)) {
      bool empty = l->lookahead == '>';
      if (empty || !generic_arguments_follow(l, false)) return false;
    }
    return emit(l, SPECIALIZE);
  }
  if (first == '>' && valid[SPECIALIZE_END] && bracket)
    return finish(l, SPECIALIZE_END);
  bool question = first == '?';
  bool name = valid[OPERATOR_NAME] || valid[PREFIX_NAME] || valid[POSTFIX_NAME];
  bool mark = !left_space && (question || first == '!');
  if (mark && name && !valid[REGEX_OPEN] && !valid[RAW_PROJECTION_OPEN]) {
    if (question || valid[POSTFIX_NAME]) return false;
    return finish(l, valid[OPERATOR_NAME] ? OPERATOR_NAME : PREFIX_NAME);
  }
  if (mark && !name) {
    if (
      valid[ATTACHED_QUESTION] &&
      !valid[ATTACHED_EXCLAMATION] &&
      valid[POSTFIX_OPERATOR]
    ) {
      l->mark_end(l);
      return emit(
        l,
        question && !chain_follows(l, valid[BEFORE_CONTROL_BODY])
          ? ATTACHED_QUESTION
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
    if (op_tail(l->lookahead) || l->lookahead == '.') return decide_regex(s, l);
    l->mark_end(l);
    bool right = right_space(l);
    Trivia regex = bare_regex(l, false);
    if (regex) return open_bare_regex(s, l, regex);
    return emit_operator(l, valid, true, right);
  }
  bool arrow = first == '-' && l->lookahead == '>';
  bool range = first == '.' && l->lookahead == '.';
  bool comment = false;
  int32_t last = first;
  unsigned length = 1;
  if (!undecided) l->mark_end(l);
  while (operator_character(l, first)) {
    int32_t c = l->lookahead;
    if (c == '/' && !undecided) l->mark_end(l);
    advance(l);
    if (c == '/') {
      comment = comment_start(l);
      if (last == '*' && !comment) return false;
      if (operand && undecided)
        return (left_space || !separated) && decide_regex(s, l);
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
  if (arrow && length == 2) {
    if (valid[ARROW]) return emit(l, ARROW);
    return valid[FUNCTION_ARROW] &&
      !effect_follows(l) &&
      emit(l, FUNCTION_ARROW);
  }
  if (range && length == 3 && last == '.' && valid[TYPE_QUESTION]) return false;
  bool single = length == 1;
  bool reserved = single && (first == '=' || first == '.' || question);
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
  bool starts = left_space || !(separated || after_operand || valid[EQUAL]);
  bool right = comment || right_space(l) || (before_dot && !starts);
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
    bool matches = !decimal(l->lookahead) ? single && first == '!' && !right
      : valid[STRING_OPEN]                ? single && one_of(first, "+-")
                                          : (single && first == '<') ||
        (length == 2 && first == '>' && last == '=');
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
  if (starts && before_dot && !touches_member(l)) return false;
  if (single && first == '&' && !right && starts) {
    if (valid[ADDRESS_BEFORE_OPERATOR] && operator_follows_address(l))
      return emit(l, ADDRESS_BEFORE_OPERATOR);
    return valid[ADDRESS_OF] && emit(l, ADDRESS_OF);
  }
  if (single && first == '?')
    return left_space && valid[TERNARY_QUESTION] && emit(l, TERNARY_QUESTION);
  return emit_operator(l, valid, starts, right);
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
    (!strcmp(word, "_") || !reserved(word)) &&
    skip_gap(l);
}

static bool missing_binding_keyword(TSLexer *l) {
  return binding_pattern(l, MAX_TYPE_DEPTH) && take(l, '=') && operator_ends(l);
}

static bool declaration_follows(TSLexer *l) {
  Keyword word;
  Modifiers list = {0};
  return skip_attributes(l) &&
    read_keyword(l, word) &&
    (introduces_name(l, word) ||
      (read_modifiers(l, word, &list) && !list.name));
}

static bool operand_follows(TSLexer *l, enum Token keyword) {
  bool separated = false, same_line = true;
  while (!l->eof(l) && space(l->lookahead)) {
    separated = operator_space(l->lookahead);
    same_line &= !eol(l->lookahead);
    advance(l);
  }
  if (take(l, '/')) {
    if (!comment_start(l)) return separated || bare_regex(l, true);
    Layout layout = skip_layout(l, true);
    if (layout.slash) return true;
    separated = true;
    same_line &= !layout.newline;
  }
  if (l->lookahead == ':') return false;
  if (l->lookahead == '{' && keyword == AFTER_CONTROL_KEYWORD) return false;
  if (separated || l->lookahead == '@')
    return keyword != AFTER_TRANSFER || !same_line || !declaration_follows(l);
  if (l->lookahead == '.') return touches_member(l);
  return !op_head(l->lookahead);
}

static bool constraint_start(TSLexer *l) {
  Keyword word;
  return l->lookahead == '~' ||
    (skip_name(l, word) && strcmp(word, "_") && strcmp(word, "Self"));
}

static bool payload_start(TSLexer *l) {
  Keyword word;
  if (read_keyword(l, word)) {
    if (!strcmp(word, "_const") && skip_gap(l) && type_start(l->lookahead))
      return false;
    if (
      (!strcmp(word, "sending") || !strcmp(word, "nonisolated")) &&
      !(skip_gap(l) && l->lookahead == ':')
    )
      return false;
  }
  return emit(l, PAYLOAD_START);
}

static bool accessor_follows(TSLexer *l, Keyword word) {
  static const char *const modifiers[] =
    {"__consuming", "borrowing", "consuming", "mutating", "nonmutating"};
  static const char *const accessors[] = {
    "_modify",
    "_read",
    "borrow",
    "didSet",
    "get",
    "init",
    "mutate",
    "set",
    "unsafeAddress",
    "unsafeMutableAddress",
    "willSet",
    "yielding"
  };
  if (!skip_gap(l) || !skip_attributes(l)) return false;
  if (take(l, '#')) {
    if (!read_pound_name(l, word) || strcmp(word, "if")) return false;
    if (!skip_condition(l) || !(conditional_list(l) & LIST_END)) return false;
  }
  if (!read_keyword(l, word)) return false;
  if (IN_LIST(word, modifiers) && (!skip_gap(l) || !read_keyword(l, word)))
    return false;
  return IN_LIST(word, accessors);
}

static bool property_open(TSLexer *l) {
  advance(l);
  l->mark_end(l);
  Keyword word;
  if (!accessor_follows(l, word)) return emit(l, GETTER_OPEN);
  return strcmp(word, "willSet") &&
    strcmp(word, "didSet") &&
    emit(l, ACCESSOR_OPEN);
}

static bool scan_brace(TSLexer *l, const bool *valid) {
  if (valid[ACCESSOR_OPEN]) return property_open(l);
  if (valid[BEFORE_MACRO_CLOSURE]) return emit(l, BEFORE_MACRO_CLOSURE);
  if (valid[BEFORE_CONTROL_BODY]) {
    bool trailing = trailing_closure_precedes_body(l);
    return emit(
      l,
      trailing && valid[BEFORE_TRAILING_CLOSURE] ? BEFORE_TRAILING_CLOSURE
                                                 : BEFORE_CONTROL_BODY
    );
  }
  advance(l);
  bool closure = valid[BEFORE_SIGNATURE];
  bool accessor = false;
  bool signature = closure_signature_follows(l, &accessor);
  bool after_unsafe = valid[STRING_OPEN] && in_expression(valid);
  accessor &= !after_unsafe;
  if (valid[BEFORE_INITIALIZED] && (!closure || accessor))
    return emit(l, BEFORE_INITIALIZED);
  if (accessor && in_expression(valid)) return emit(l, UNEXPECTED);
  return closure && signature && emit(l, BEFORE_SIGNATURE);
}

static bool number_prefix(TSLexer *l, const bool *valid) {
  if (take(l, '0')) {
    if (valid[HEX_PREFIX] && take(l, 'x'))
      return digit_value(l->lookahead) < 16 && finish(l, HEX_PREFIX);
    if (valid[BINARY_PREFIX] && take(l, 'b'))
      return digit_value(l->lookahead) < 2 && finish(l, BINARY_PREFIX);
    if (valid[OCTAL_PREFIX] && take(l, 'o'))
      return digit_value(l->lookahead) < 8 && finish(l, OCTAL_PREFIX);
  }
  return !recovering(valid) &&
    valid[BEFORE_VERSION] &&
    argument_version(l, false) &&
    emit(l, BEFORE_VERSION);
}

static bool scan_pound(TSLexer *l, const bool *valid) {
  bool starts = valid[MACRO_POUND] || valid[DIAGNOSTIC_POUND];
  if (starts) l->mark_end(l);
  Keyword word;
  read_pound_name(l, word);
  if (!strcmp(word, "if") && (valid[CASE_IF_KEYWORD] || !starts)) {
    if (valid[CASE_IF_KEYWORD]) l->mark_end(l);
    bool cases = skip_condition(l) && conditional_list(l) & CASE_LIST;
    return cases == valid[CASE_IF_KEYWORD] &&
      emit(l, cases ? CASE_IF_KEYWORD : UNEXPECTED);
  }
  enum Token pound = pound_token(word, valid[DIAGNOSTIC_POUND]);
  if (pound != MACRO_POUND && word_continuation(l->lookahead)) return false;
  if (
    (pound == BUILTIN_POUND || pound == SELECTOR_POUND) &&
    !builtin_arguments_follow(l, word)
  )
    return false;
  return pound != TOKEN_COUNT && valid[pound] && emit(l, pound);
}

static void look_past_comment(TSLexer *l, const bool *valid) {
  if (l->result_symbol == LINE_COMMENT_START) skip_line(l);
  if (skip_gap(l) && valid[BEFORE_CONTROL_BODY] && l->lookahead == '{')
    trailing_closure_precedes_body(l);
}

static bool scan_source(Scanner *s, TSLexer *l, Literal *f, const bool *valid) {
  bool recovery = recovering(valid);
  l->mark_end(l);
  if (!recovery) {
    if (valid[DIGIT_SEPARATOR] && take(l, '_'))
      return finish(l, DIGIT_SEPARATOR);
    if (valid[HEX_DIGITS] && digit_value(l->lookahead) < 16) {
      do advance(l);
      while (digit_value(l->lookahead) < 16);
      return finish(l, HEX_DIGITS);
    }
    if (valid[DIGITS_END] || valid[FRACTION_END])
      return digits_end(l, valid[FRACTION_END]);
    if (valid[LINE_END]) {
      if (l->eof(l) || eol(l->lookahead)) return emit(l, LINE_END);
      if (!valid[LINE_TEXT]) return false;
      do {
        if (take_scalar(l) < 0) return false;
      } while (!l->eof(l) && !eol(l->lookahead));
      return finish(l, LINE_TEXT);
    }
    if (valid[BLOCK_END]) return block_piece(l);
    if (valid[IDENTIFIER_TEXT]) return false;
    if (f && valid[STRING_RESUME]) {
      f->suspended = false;
      f->indent_only = false;
      return emit(l, STRING_RESUME);
    }
    if ((valid[INACTIVE_CODE] || valid[INACTIVE_ATTRIBUTE]) && skip_branch(s))
      return inactive_code(s, l, valid);
    if (valid[SOURCE_START]) {
      if (take(l, '#') && take(l, '!')) return finish(l, SHEBANG_START);
      return emit(l, SOURCE_START);
    }
    enum Token keyword = valid[AFTER_KEYWORD] ? AFTER_KEYWORD
      : valid[AFTER_CONTROL_KEYWORD]          ? AFTER_CONTROL_KEYWORD
                                              : AFTER_TRANSFER;
    if (valid[keyword]) return operand_follows(l, keyword) && emit(l, keyword);
    if (valid[AFTER_BINDING_COMMA])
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
    if (at_end) return directive_end(s, l, valid, end);
    s->trivia = needs_left_space(l->lookahead, valid) ? AFTER_SPACE : NO_TRIVIA;
    return scan_line(s, l, valid, false);
  }
  bool known_names = pending == BEFORE_MODIFIER_NAME;
  if (known_names) {
    if (!valid[TOP_ITEM_START]) s->trivia = NO_TRIVIA;
  } else if (pending != NO_TRIVIA) {
    s->trivia = NO_TRIVIA;
    if (!needs_left_space(l->lookahead, valid) && valid[CONTINUATION])
      return emit(l, CONTINUATION);
  }
  while (!l->eof(l) && space(l->lookahead)) {
    left_space = operator_space(l->lookahead);
    separated = true;
    if (eol(l->lookahead)) {
      if (at_end) return directive_end(s, l, valid, end);
      bool has_lf = take_newline(l);
      l->mark_end(l);
      if (recovery) end_line_strings(s);
      bool spaced = needs_left_space(l->lookahead, valid);
      return scan_indentation(s, l, has_lf) &&
        (!spaced || set_trivia(s, AFTER_SPACE)) &&
        scan_line(s, l, valid, known_names);
    }
    l->advance(l, true);
  }
  if (l->eof(l)) return at_end && directive_end(s, l, valid, end);
  l->mark_end(l);
  if (at_end && end == ENDIF_END) {
    bool comment = take(l, '/') && comment_start(l);
    return comment ? scan_comment(s, l, valid) : finish(l, UNEXPECTED);
  }
  if (!recovery) {
    if (valid[ATTRIBUTE_END]) {
      if (take(l, '#')) {
        Keyword word;
        if (read_pound_name(l, word) && ends_branch(word)) return false;
        return emit(l, ATTRIBUTE_END);
      }
      if (name_start(l->lookahead) || one_of(l->lookahead, "@[~"))
        return emit(l, ATTRIBUTE_END);
    }
    if (valid[PAYLOAD_START] && !one_of(l->lookahead, "/)"))
      return payload_start(l);
    if (valid[AFTER_PARAMETER_COMMA] && !one_of(l->lookahead, "/)"))
      return parameter_follows(l) && emit(l, AFTER_PARAMETER_COMMA);
    if (valid[BEFORE_VERSION] && l->lookahead == '_')
      return argument_version(l, true) && emit(l, BEFORE_VERSION);
    if (valid[BEFORE_COMPILER_BUILD] && one_of(l->lookahead, "#\""))
      return compiler_build(l) && emit(l, BEFORE_COMPILER_BUILD);
    if (valid[BEFORE_PLATFORM] && name_start(l->lookahead))
      return condition_platform(l) && emit(l, BEFORE_PLATFORM);
    if (valid[BEFORE_BIT_WIDTH] && l->lookahead != '/')
      return bit_width(l) && emit(l, BEFORE_BIT_WIDTH);
    if (
      valid[UNCHECKED_CALL] &&
      s->unchecked_bytes &&
      (s->unchecked[s->operand / 8] & (1U << (s->operand % 8))) &&
      name_start(l->lookahead)
    )
      return emit(l, UNCHECKED_CALL);
    if (valid[LOCATION_CLOSE] && take(l, ')')) {
      l->mark_end(l);
      while (!l->eof(l) && space(l->lookahead) && !eol(l->lookahead))
        advance(l);
      return eol(l->lookahead) && emit(l, LOCATION_CLOSE);
    }
    if (valid[BEFORE_SUBSCRIPT] && l->lookahead == '[')
      return !(valid[KEY_PATH_ROOT_DOT] &&
               key_path_separator_follows(l, false)) &&
        emit(l, BEFORE_SUBSCRIPT);
    if (valid[BEFORE_INLINE_ARRAY] && take(l, '['))
      return skip_generic_argument(l, MAX_TYPE_DEPTH) == COUNT_TYPE &&
        emit(l, BEFORE_INLINE_ARRAY);
    if (valid[ATTACHED_MINUS] && take(l, '-'))
      return decimal(l->lookahead) && finish(l, ATTACHED_MINUS);
    if (valid[BEFORE_CONSTRAINT] && l->lookahead != '/')
      return constraint_start(l) && emit(l, BEFORE_CONSTRAINT);
    if (l->lookahead != '/' && same_line(valid)) {
      if (valid[SAME_LINE]) return emit(l, SAME_LINE);
      if (
        !separated &&
        (l->lookahead == '!' || pound_name_continuation(l->lookahead))
      )
        return false;
      return start_condition(
        s,
        l,
        valid[IF_CONDITION] ? IF_CONDITION : ELSEIF_CONDITION
      );
    }
    if (valid[BEFORE_YIELD] && one_of(l->lookahead, "yt"))
      return yield_follows(l) && emit(l, BEFORE_YIELD);
    if (
      (valid[TOP_ITEM_START] && !attribute_branch(s)) ||
      valid[YIELD_VALUE_START]
    ) {
      bool bound = !left_space && (separated || !valid[TOP_ITEM_START]);
      return item_or_yield_start(s, l, valid, bound);
    }
  }
  if (valid[MODULE_SEPARATOR] && take(l, ':')) {
    if (!take(l, ':')) return false;
    l->mark_end(l);
    return !skip_layout(l, false).newline && emit(l, MODULE_SEPARATOR);
  }
  if (l->lookahead == '@') {
    if (valid[BEFORE_TYPE_OPERAND] && !valid[DIAGNOSTIC_POUND])
      return emit(l, BEFORE_TYPE_OPERAND);
    advance(l);
    return valid[ATTRIBUTE_AT] && attribute_at(l, valid);
  }
  if (!recovery && l->lookahead == '(') {
    if (valid[ATTACHED] && !valid[STRING_OPEN] && !separated)
      return emit(
        l,
        valid[BEFORE_UNKNOWN_PLATFORMS] && unknown_platforms(l)
          ? BEFORE_UNKNOWN_PLATFORMS
          : ATTACHED
      );
    if (valid[ATTRIBUTE_END]) return emit(l, ATTRIBUTE_END);
    if (valid[BEFORE_TYPE_OPERAND]) return function_type_operand(l);
    advance(l);
    if (valid[THROWS_OPEN]) return finish(l, THROWS_OPEN);
    l->mark_end(l);
    return argument_labels_follow(l) &&
      valid[NAMES_OPEN] &&
      emit(l, NAMES_OPEN);
  }
  if (l->lookahead == '{') return !recovery && scan_brace(l, valid);
  if (
    valid[OWNERSHIP_OPERAND] && !valid[STRING_OPEN] && name_start(l->lookahead)
  )
    return operand_start(l, valid);
  enum Token marker;
  if (!separated && exponent_marker(l->lookahead, valid, &marker)) {
    advance(l);
    l->mark_end(l);
    return exponent_digits(l) && emit(l, marker);
  }
  bool guard_else =
    !recovery && valid[BEFORE_CONTROL_BODY] && l->lookahead == 'e';
  bool label =
    !recovery && valid[BEFORE_CLOSURE_LABEL] && name_start(l->lookahead);
  if (guard_else || label || (valid[CONDITIONAL_CAST] && l->lookahead == 'a')) {
    Keyword word;
    if (!skip_name(l, word)) return false;
    if (cast(l, word)) return true;
    if (label && labels_closure(l, word)) return emit(l, BEFORE_CLOSURE_LABEL);
    return guard_else && before_else(l, valid, word);
  }
  if (
    !recovery &&
    ((valid[UNSAFE_PREFIX] && l->lookahead == 'u') ||
      (valid[BEFORE_TYPE_OPERAND] && one_of(l->lookahead, "an")) ||
      valid[BEFORE_MODIFIERS] ||
      declaration_modifiers(valid) ||
      valid[BEFORE_TYPE_MODIFIER] ||
      ((valid[CONST_MODIFIER] || valid[BEFORE_CONST_TYPE]) &&
        l->lookahead == '_') ||
      (valid[SOME_NAME] && l->lookahead == 's') ||
      valid[KEYWORD_LABEL]) &&
    word_start(l->lookahead)
  )
    return word_prefix(l, valid, known_names);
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
  if (
    decimal(l->lookahead) &&
    (valid[BINARY_PREFIX] ||
      valid[OCTAL_PREFIX] ||
      valid[HEX_PREFIX] ||
      valid[BEFORE_VERSION])
  )
    return number_prefix(l, valid);
  if (
    !recovery &&
    valid[SUPPLEMENTARY_WORD] &&
    word_start(l->lookahead) &&
    l->lookahead != '$'
  )
    return supplementary_word(l, true);
  /* Preserve lookahead after node reuse even when the scan fails. */
  if (!recovery && take(l, '}')) {
    Keyword word;
    if (skip_gap(l) && skip_name(l, word)) labels_closure(l, word);
    return false;
  }
  if (!valid[RAW_IDENTIFIER_OPEN] && word_start(l->lookahead)) {
    Keyword word;
    if (!read_keyword(l, word)) return false;
    if (!modifier(word)) labels_closure(l, word);
    else if (!valid[CONST_MODIFIER]) modifier_list(l, valid, word);
    return false;
  }
  if (
    (valid[RAW_IDENTIFIER_OPEN] ||
      valid[RAW_PROJECTION_OPEN] ||
      valid[QUOTED_KEYWORD_OPEN]) &&
    take(l, '`')
  )
    return raw_identifier(l, valid);
  uint32_t hashes = take_all_hashes(l);
  int32_t first = l->lookahead;
  if (first == '"') {
    if (valid[STRING_OPEN]) return open_string(s, l, hashes, STRING_OPEN);
    if (!hashes && valid[STATIC_STRING_OPEN])
      return open_string(s, l, 0, STATIC_STRING_OPEN);
  }
  if (
    hashes == 1 &&
    (valid[MACRO_POUND] ||
      valid[DIAGNOSTIC_POUND] ||
      valid[CASE_IF_KEYWORD] ||
      valid[LINE_BREAK]) &&
    member_name(l)
  )
    return scan_pound(l, valid);
  if (hashes && first != '/') return false;
  if (first != '.' && !op_head(first)) return false;
  advance(l);
  if (hashes) {
    l->mark_end(l);
    unsigned kind = valid[REGEX_OPEN] ? extended_regex(s, l, hashes) : 0;
    return kind && push(s, (Kind)kind, hashes) && emit(l, REGEX_OPEN);
  }
  if (first == '/' && comment_start(l)) {
    if (!scan_comment(s, l, valid)) return false;
    if (
      !recovery &&
      (valid[BEFORE_CONTROL_BODY] ||
        valid[BEFORE_MACRO_CLOSURE] ||
        valid[BEFORE_TRAILING_CLOSURE])
    )
      look_past_comment(l, valid);
    return true;
  }
  return scan_operator(s, l, valid, first, pending, left_space, separated);
}

bool tree_sitter_swift_external_scanner_scan(
  void *payload,
  TSLexer *l,
  const bool *valid
) {
  Scanner *s = payload;
  Literal *f = s->depth ? top(s) : NULL;
  bool matched;
  bool unfinished =
    recovering(valid) && f && f->kind == STRING && eol(l->lookahead);
  if (!f || f->suspended || unfinished) {
    matched = scan_source(s, l, f, valid);
    if (!matched) skip_word(l);
  } else if (f->kind == STRING || f->kind == MULTILINE_STRING)
    matched = scan_string(s, l, f, valid);
  else {
    matched = scan_regex(s, l, f, valid);
    if (!matched && !l->eof(l)) advance(l);
  }
  if (l->lookahead >= 0x80) advance(l);
  return matched;
}
