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
  bool close_pending;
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
  BEFORE_MODIFIER_NAME,
  BEFORE_LOOSE_EQUAL,
  WITHIN_OPERAND,
  BEFORE_INTERPOLATION_END,
  BEFORE_ODD_INTERPOLATION_END
} Trivia;

enum { CAPTURE_NAMES = 7, PARTIAL_CAPTURE_NAMES = 15 };

enum {
  EVALUATED,
  UNEVALUATED,
  MAX_HEADS = 30,
  OPEN_HEADS = 31,
  WHOLE = 32,
  UNCHECKED = 64,
  GROUPED = 128,
  CONDITION_START = UINT8_MAX
};

typedef struct {
  uint16_t depth;
  uint16_t bytes;
  uint16_t indent_used;
  Trivia trivia;
  uint16_t levels;
  uint8_t branches[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  uint16_t operand_count;
  uint8_t operands[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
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
      (char)(7 | ((s->levels >> 8) << 3) | (s->operand_count ? 128 : 0));
    buffer[pos++] = (char)(s->levels & 255);
    memcpy(buffer + pos, s->branches, s->levels);
    pos += s->levels;
    if (s->operand_count) {
      write_u16(buffer + pos, s->operand_count);
      pos += 2;
      memcpy(buffer + pos, s->operands, s->operand_count);
      pos += s->operand_count;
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
      ((f.kind == MULTILINE_STRING ? f.close_pending : f.extended) ? 32 : 0) |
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
  s->operand_count = 0;
  s->trivia = NO_TRIVIA;
}

static bool restore(Scanner *s, const char *buffer, unsigned length) {
  if (length > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) return false;
  unsigned pos = 0;
  if (pos < length && (buffer[pos] & 7) == 7) {
    if (length - pos < 2) return false;
    bool condition = (buffer[pos] & 128) != 0;
    unsigned count =
      ((buffer[pos] & 120U) >> 3) * 256U + (uint8_t)buffer[pos + 1];
    pos += 2;
    if (!count || count > length - pos) return false;
    memcpy(s->branches, buffer + pos, count);
    s->levels = (uint16_t)count;
    pos += count;
    if (condition) {
      if (length - pos < 2) return false;
      s->operand_count = read_u16(buffer + pos);
      pos += 2;
      if (!s->operand_count || s->operand_count > length - pos) return false;
      memcpy(s->operands, buffer + pos, s->operand_count);
      pos += s->operand_count;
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
      return pos == length && s->trivia <= BEFORE_ODD_INTERPOLATION_END;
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
    if (kind == MULTILINE_STRING) f->close_pending = (flags & 32) != 0;
    else f->extended = (flags & 32) != 0;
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

static bool operator_position(const bool *valid) {
  return valid[PREFIX_OPERATOR] ||
    valid[INFIX_OPERATOR] ||
    valid[POSTFIX_OPERATOR] ||
    valid[OPERATOR_NAME] ||
    valid[OPERATOR_REFERENCE] ||
    valid[PLATFORM_OPERATOR];
}

static bool needs_left_space(int32_t c, const bool *valid) {
  enum Token marker;
  return (c == '>' ? operator_position(valid) : op_head(c)) ||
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

static bool hex_fraction(TSLexer *l) {
  if (decimal(l->lookahead)) return true;
  if (digit_value(l->lookahead) >= 16) return false;
  do advance(l);
  while (digit_value(l->lookahead) < 16 || l->lookahead == '_');
  if (!take(l, 'p') && !take(l, 'P')) return false;
  return one_of(l->lookahead, "+-") || decimal(l->lookahead);
}

static bool number_part(TSLexer *l, const bool *valid) {
  enum Token marker;
  if (exponent_marker(l->lookahead, valid, &marker)) {
    advance(l);
    l->mark_end(l);
    return exponent_digits(l) && emit(l, marker);
  }
  bool fraction = valid[LOWER_E] && !valid[DECIMAL_POINT];
  if (take(l, '.')) {
    if (valid[DECIMAL_POINT] && decimal(l->lookahead))
      return finish(l, DECIMAL_POINT);
    if (valid[HEX_POINT] && hex_fraction(l)) return emit(l, HEX_POINT);
  } else if (fraction ? decimal(l->lookahead) : word_continuation(l->lookahead))
    return false;
  return valid[DIGITS_END] && emit(l, DIGITS_END);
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
  if (multiline) l->mark_end(l);
  while (!l->eof(l)) {
    if (take(l, '"')) {
      bool delimiter = !multiline || (take(l, '"') && take(l, '"'));
      if (multiline && delimiter && f->hashes)
        while (take(l, '"')) f->indent_only = false;
      if (delimiter && take_hashes(l, f->hashes)) {
        if (content) break;
        if (multiline && !f->indent_only && !f->close_pending) {
          f->close_pending = true;
          return emit(l, UNEXPECTED);
        }
        if (!valid[STRING_CLOSE]) return false;
        pop(s);
        if (multiline) merge_indent(s, f);
        return finish(l, STRING_CLOSE);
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

typedef struct {
  int32_t first, last;
  bool regional, pictograph, joined, consonant, linked;
} Grapheme;

static bool extend_grapheme(Grapheme *g, int32_t c) {
  bool pair = g->regional && IN_SET(c, gcb_regional_indicator);
  bool extends = c > 0 &&
    !grapheme_control(g->last) &&
    !grapheme_control(c) &&
    (pair ||
      IN_SET(g->last, gcb_prepend) ||
      grapheme_extension(c) ||
      hangul_continuation(g->last, c) ||
      (g->joined && IN_SET(c, pictographs)) ||
      (g->linked && IN_SET(c, incb_consonant)));
  if (!extends) *g = (Grapheme){.first = c};
  g->last = c;
  g->regional = !pair && IN_SET(c, gcb_regional_indicator);
  g->joined = g->pictograph && IN_SET(c, gcb_zwj);
  g->pictograph =
    IN_SET(c, pictographs) || (g->pictograph && IN_SET(c, gcb_extend));
  if (g->consonant && IN_SET(c, incb_linker)) g->linked = true;
  else if (!IN_SET(c, incb_extend)) {
    g->consonant = IN_SET(c, incb_consonant);
    g->linked = false;
  }
  return extends;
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
  Grapheme cluster = {0};
  extend_grapheme(&cluster, first);
  l->mark_end(l);
  while (!l->eof(l)) {
    if (l->lookahead < 128 && !IN_SET(cluster.last, gcb_prepend)) break;
    int32_t c = take_scalar(l);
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
    if (!extend_grapheme(&cluster, c)) break;
    if (punctuation) return false;
    l->mark_end(l);
  }
  return emit(l, token);
}

static bool regex_number(int32_t c) {
  return IN_SET(c, regex_numbers);
}

static bool extend_name(Grapheme *g, int32_t c) {
  bool first = !g->last;
  if (extend_grapheme(g, c)) return g->first != '_';
  if (c < 128)
    return c == '_' ||
      between(c, 'A', 'Z') ||
      between(c, 'a', 'z') ||
      (!first && decimal(c));
  if (regex_number(c)) return !first;
  return !grapheme_extension(c) && IN_SET(c, alphabetic);
}

typedef struct {
  Grapheme cluster;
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

static int32_t take_name_scalar(TSLexer *l, const Literal *f, Grapheme *g) {
  if (l->eof(l)) return 0;
  int32_t c = take_scalar(l);
  if (c == '/' && (!f->hashes || l->lookahead == '#')) return 0;
  return extend_name(g, c) ? c : 0;
}

static bool
read_regex_name(TSLexer *l, const Literal *f, CaptureName *name, bool mark) {
  int32_t c;
  while ((c = take_name_scalar(l, f, &name->cluster))) {
    append_capture_scalar(name, c);
    if (mark) l->mark_end(l);
  }
  return name->length;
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
  CaptureName name = {.length = 0};
  if (!read_regex_name(l, top(s), &name, true)) return false;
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

static enum Token condition_open(Scanner *s, TSLexer *l) {
  if (one_of(l->lookahead, "<'")) return REGEX_CONDITION_OPEN;
  CaptureName name = {.length = 0};
  bool sign = take(l, '+') || take(l, '-');
  if (sign || l->lookahead >= 0x80 || decimal(l->lookahead)) {
    if (l->eof(l)) return REGEX_GROUP_OPEN;
    int32_t c = take_scalar(l);
    if (regex_number(c)) return REGEX_CONDITION_OPEN;
    if (sign || !extend_name(&name.cluster, c)) return REGEX_GROUP_OPEN;
    append_capture_scalar(&name, c);
  } else if (one_of(l->lookahead, "RDV")) {
    const char *keyword = l->lookahead == 'R' ? "R"
      : l->lookahead == 'D'                   ? "DEFINE"
                                              : "VERSION";
    while (*keyword && take(l, *keyword)) {
      extend_name(&name.cluster, *keyword);
      append_capture_scalar(&name, *keyword++);
    }
    if (!*keyword) {
      if (l->lookahead < 0x80) return REGEX_CONDITION_OPEN;
      int32_t c = take_scalar(l);
      if (!extend_grapheme(&name.cluster, c)) return REGEX_CONDITION_OPEN;
      append_capture_scalar(&name, c);
    }
  }
  if (!s->capture_bytes) return REGEX_GROUP_OPEN;
  if (!read_regex_name(l, top(s), &name, false)) return REGEX_GROUP_OPEN;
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
  if (valid[REGEX_ESCAPED_SPACE] && !l->eof(l) && unicode_space(l->lookahead)) {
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

static bool scan_star_name(TSLexer *l, const Literal *f, const bool *valid) {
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
  bool extra = false;
  Grapheme cluster = {0};
  int32_t c;
  while ((c = take_name_scalar(l, f, &cluster))) {
    if (!extra) {
      if (c < 128 && used < sizeof(prefix)) prefix[used++] = (char)c;
      else {
        if (used && grapheme_extension(c)) --used;
        extra = true;
      }
    }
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
    if (valid[POUND] && take(l, '#')) return finish(l, POUND);
    if (valid[REGEX_CAPTURE_NAME]) return scan_capture_name(s, l);
    if (valid[REGEX_RECURSION] && take(l, 'R'))
      return finish(l, REGEX_RECURSION);
    if (valid[REGEX_GROUP_NAME]) {
      CaptureName name = {.length = 0};
      return read_regex_name(l, f, &name, true) && emit(l, REGEX_GROUP_NAME);
    }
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
    if (valid[REGEX_CALLOUT_NAME]) return scan_star_name(l, f, valid);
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
    if (scan_count(l)) return emit(l, REGEX_COUNT_OPEN);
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
    if (*word == *words[i] && !strcmp(word, words[i])) return true;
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

static unsigned next_operand(const Scanner *s) {
  if (!s->operand_count) return EVALUATED;
  unsigned operand = s->operands[s->operand_count - 1];
  return operand == CONDITION_START ? EVALUATED : operand;
}

static bool unevaluated(const Scanner *s) {
  return next_operand(s) & OPEN_HEADS;
}

static bool starts_unevaluated_term(const Scanner *s, const bool *valid) {
  return valid[BEFORE_UNEVALUATED] &&
    valid[CONDITION_PREFIX] &&
    !valid[STRING_OPEN] &&
    unevaluated(s);
}

static bool ends_key_path(const Scanner *s, const bool *valid) {
  return valid[BEFORE_UNEVALUATED] &&
    valid[KEY_PATH_ROOT_DOT] &&
    !valid[STRING_OPEN] &&
    unevaluated(s);
}

static bool outside_heads(const Scanner *s) {
  return (next_operand(s) & OPEN_HEADS) == UNEVALUATED;
}

static bool after_term(const Scanner *s, const bool *valid) {
  return valid[BEFORE_CONTROL_BODY] && outside_heads(s) && !recovering(valid);
}

static bool only_logical_operators(const Scanner *s) {
  return s->operand_count && !(next_operand(s) & UNCHECKED);
}

static bool start_head(Scanner *s, TSLexer *l) {
  if (unevaluated(s)) {
    uint8_t *operand = &s->operands[s->operand_count - 1];
    if ((*operand & OPEN_HEADS) == MAX_HEADS) return emit(l, UNEXPECTED);
    ++*operand;
  }
  return emit(l, AFTER_CONTROL_KEYWORD);
}

static bool end_head(Scanner *s, TSLexer *l) {
  if (unevaluated(s) && !outside_heads(s)) --s->operands[s->operand_count - 1];
  return emit(l, BEFORE_CONTROL_BODY);
}

static bool
scan_else(Scanner *s, TSLexer *l, const bool *valid, const char *word) {
  if (strcmp(word, "else")) return false;
  if (valid[BEFORE_ELSE]) return emit(l, BEFORE_ELSE);
  return valid[BEFORE_CONTROL_BODY] && end_head(s, l);
}

static bool operand_start(Scanner *s, TSLexer *l, const bool *valid) {
  Keyword word;
  if (read_keyword(l, word) && !ownership_operand(word))
    return cast(l, word) || scan_else(s, l, valid, word);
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

static bool switch_label_keyword(const char *word) {
  return !strcmp(word, "case") || !strcmp(word, "default");
}

static bool diagnostic(const char *word) {
  return !strcmp(word, "warning") || !strcmp(word, "error");
}

static bool member_name(TSLexer *l) {
  return l->lookahead == '`' || word_continuation(l->lookahead);
}

static enum Token pound_token(const char *word) {
  static const char *const literals[] =
    {"column", "dsohandle", "file", "fileID", "filePath", "function", "line"};
  static const char *const builtins[] =
    {"colorLiteral", "fileLiteral", "imageLiteral"};
  if (diagnostic(word)) return DIAGNOSTIC_POUND;
  if (IN_LIST(word, builtins)) return BUILTIN_POUND;
  if (!strcmp(word, "selector")) return SELECTOR_POUND;
  if (!strcmp(word, "keyPath")) return OBJECT_PATH_POUND;
  if (!strcmp(word, "_hasSymbol")) return SYMBOL_POUND;
  if (IN_LIST(word, literals)) return LITERAL_POUND;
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

typedef struct {
  bool name;
  bool keyword;
  bool projected;
} QuotedText;

static QuotedText read_quoted_text(TSLexer *l) {
  bool dollar = take(l, '$'), nonspace = dollar, keyword = !dollar;
  bool projected = dollar && l->lookahead != '`';
  bool only_operator =
    !dollar && (op_name_head(l->lookahead) || l->lookahead == '.');
  while (l->lookahead != '`') {
    int32_t c = l->eof(l) ? 0 : take_scalar(l);
    if (c < 0x20 || c == 0x7f || c == '\\' || (c != ' ' && unicode_space(c)))
      return (QuotedText){0};
    nonspace |= !pattern_space(c);
    keyword &= word_continuation(c);
    only_operator &= op_tail(c) || c == '.';
  }
  advance(l);
  return (QuotedText){
    .name = nonspace && !only_operator,
    .keyword = nonspace && keyword,
    .projected = projected,
  };
}

static bool raw_identifier(TSLexer *l, const bool *valid) {
  l->mark_end(l);
  QuotedText text = read_quoted_text(l);
  bool call = false;
  if (text.name && valid[QUOTED_KEYWORD_OPEN] && valid[RAW_IDENTIFIER_OPEN]) {
    Layout layout = skip_layout(l, false);
    call = !layout.newline && !layout.slash && l->lookahead == '(';
  }
  if (
    text.keyword &&
    valid[QUOTED_KEYWORD_OPEN] &&
    (call || !valid[RAW_IDENTIFIER_OPEN])
  )
    return emit(l, QUOTED_KEYWORD_OPEN);
  enum Token t = text.projected ? RAW_PROJECTION_OPEN : RAW_IDENTIFIER_OPEN;
  return text.name && !call && valid[t] && emit(l, t);
}

static bool yield_follows(TSLexer *l) {
  if (l->lookahead == 't' && (!take_word(l, "try") || !skip_gap(l)))
    return false;
  if (!take_word(l, "yield")) return false;
  Layout layout = skip_layout(l, false);
  return layout.slash || !take(l, ':') || l->lookahead == ':';
}

static bool
yield_value_start(Scanner *s, TSLexer *l, const bool *valid, bool bound) {
  if (l->lookahead == '(') return false;
  if (take(l, '/')) {
    if (comment_start(l)) return scan_comment(s, l, valid);
    if (!bound) {
      if (!set_trivia(s, AFTER_SPACE)) return false;
    } else if (!bare_regex(l, true)) return false;
  } else if (bound) {
    if (op_head(l->lookahead)) return false;
    if (
      take(l, '.') &&
      (space(l->lookahead) || l->lookahead == '.' || op_tail(l->lookahead))
    )
      return false;
  }
  return emit(l, YIELD_VALUE_START);
}

static bool declaration_keyword(const char *word) {
  static const char *const keywords[] = {
    "associatedtype",
    "case",
    "class",
    "deinit",
    "enum",
    "extension",
    "fileprivate",
    "func",
    "import",
    "init",
    "internal",
    "let",
    "operator",
    "precedencegroup",
    "private",
    "protocol",
    "public",
    "static",
    "struct",
    "subscript",
    "typealias",
    "var"
  };
  return IN_LIST(word, keywords);
}

enum Modifier { NO_MODIFIER, ACCESS, STORAGE, OTHER_MODIFIER };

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
    "async",
    "_compilerInitialized",
    "_const",
    "_local"
  };
  if (IN_LIST(word, access)) return ACCESS;
  if (!strcmp(word, "class") || !strcmp(word, "static")) return STORAGE;
  return IN_LIST(word, others) ? OTHER_MODIFIER : NO_MODIFIER;
}

typedef struct {
  unsigned count;
  bool async;
  bool names_only;
  bool name;
} Modifiers;

enum { MAX_TYPE_DEPTH = 256 };

static bool skip_group(TSLexer *l, unsigned depth, int32_t close);

static bool modifier_detail(TSLexer *l, enum Modifier kind, const char *name) {
  if (!strcmp(name, "package")) return skip_group(l, MAX_TYPE_DEPTH, ')');
  Keyword detail;
  bool quoted;
  if (!skip_gap(l) || !read_name(l, detail, &quoted)) return false;
  if (kind == ACCESS) {
    if (quoted) return false;
  } else if (!strcmp(name, "unowned")) {
    if (strcmp(detail, "safe") && strcmp(detail, "unsafe")) return false;
  } else if (!strcmp(name, "nonisolated")) {
    if (strcmp(detail, "unsafe") && strcmp(detail, "nonsending")) return false;
  } else return false;
  return skip_gap(l) && take(l, ')');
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

static bool unsafe_prefix(TSLexer *l, const bool *valid) {
  l->mark_end(l);
  Layout layout = skip_layout(l, false);
  if (!valid[UNSAFE_PREFIX]) return layout.newline && emit(l, AMBIGUOUS_UNSAFE);
  if (layout.incomplete || layout.newline) return false;
  if (layout.slash)
    return layout.separated &&
      !continues_operator(l, '/') &&
      emit(l, UNSAFE_PREFIX);
  int32_t first = l->lookahead;
  if (take(l, ':')) {
    if (!take(l, ':')) return false;
    bool operator_name = skip_layout(l, false).slash ||
      l->lookahead == '.' ||
      op_head(l->lookahead);
    return !operator_name && emit(l, UNSAFE_PREFIX);
  }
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

static bool introduces_name(TSLexer *l, const char *word) {
  Keyword next;
  return (!strcmp(word, "actor") || !strcmp(word, "macro")) &&
    skip_gap(l) &&
    skip_name(l, next) &&
    !reserved(next);
}

static bool read_modifiers(TSLexer *l, Keyword word, Modifiers *list) {
  Modifiers before_class = {0};
  bool class_seen = false;
  for (enum Modifier kind; (kind = modifier(word));) {
    bool attached = l->lookahead == '(';
    Layout layout = skip_layout(l, false);
    if (layout.incomplete || layout.slash) return false;
    if ((!layout.newline || !strcmp(word, "package")) && take(l, '(')) {
      if (!modifier_detail(l, kind, word)) {
        list->names_only = !attached && list->count;
        return false;
      }
      list->name |= !strcmp(word, "open");
      if (!skip_gap(l)) return false;
    }
    if (!strcmp(word, "class")) {
      before_class = *list;
      class_seen = true;
    }
    list->async |= !strcmp(word, "async");
    list->count++;
    if (!read_keyword(l, word)) word[0] = 0;
  }
  if (!list->count) return false;
  if (!*word && take(l, '#')) {
    Keyword name;
    bool expansion = member_name(l);
    read_pound_name(l, name);
    if (expansion && pound_token(name) == MACRO_POUND) return true;
  }
  if (
    (declaration_keyword(word) && strcmp(word, "operator")) ||
    introduces_name(l, word)
  ) {
    list->name |= !strcmp(word, "case");
    return true;
  }
  if (class_seen) {
    *list = before_class;
    return list->count;
  }
  list->names_only = list->count > 1 && strcmp(word, "operator");
  return false;
}

static bool modified_declaration(TSLexer *l, Keyword word, Modifiers *list) {
  return read_modifiers(l, word, list) || !strcmp(word, "operator");
}

static bool modifier_list(TSLexer *l, const bool *valid, Keyword word) {
  Modifiers list = {0};
  // Rescans still need the full modifier lookahead.
  if (!read_modifiers(l, word, &list) || (list.name && valid[STRING_OPEN]))
    return false;
  if (!valid[BEFORE_MODIFIERS]) return false;
  if (list.async) {
    if (list.count == 1 && !strcmp(word, "let")) return false;
    if (!strcmp(word, "func") || !strcmp(word, "init"))
      return !valid[STRING_OPEN] && emit(l, UNEXPECTED);
  }
  return emit(l, BEFORE_MODIFIERS);
}

static bool type_start(int32_t c) {
  return word_start(c) || one_of(c, "([`@~");
}

static bool type_starter(const char *word) {
  static const char *const starters[] = {"_", "inout", "let", "var"};
  return type_name(word) || IN_LIST(word, starters);
}

static bool specifier_type_follows(TSLexer *l, Layout gap) {
  Keyword word;
  if (gap.slash || gap.incomplete) return false;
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
  TYPE_KEYWORDS = TYPE_OWNERSHIP | TYPE_ISOLATED | TYPE_SENDING,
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

static unsigned read_type_specifiers(TSLexer *l, unsigned first) {
  unsigned seen = 0;
  unsigned current = first;
  while (current) {
    bool contextual = current != TYPE_INOUT;
    if (current == TYPE_NONSENDING) {
      if (l->lookahead != '(') break;
      if (!nonsending_detail(l)) return 0;
      contextual = false;
    }
    Layout gap = skip_layout(l, false);
    if (gap.slash || gap.incomplete || !type_start(l->lookahead)) break;
    bool suppressed = take(l, '~');
    if (
      suppressed && contextual && (!gap.separated || continues_operator(l, '~'))
    )
      return seen & TYPE_KEYWORDS ? 0 : seen;
    Keyword next;
    bool named = !suppressed && name_start(l->lookahead);
    bool keyword = named && read_keyword(l, next);
    if (keyword && !type_starter(next)) break;
    if (current & TYPE_OWNERSHIP) {
      if (seen & (TYPE_OWNERSHIP | TYPE_SENDING)) return 0;
    } else if (current != TYPE_CONST && (seen & current)) return 0;
    if (current == TYPE_SENDING && (seen & TYPE_BORROWING)) return 0;
    seen |= current;
    current = keyword ? type_specifier(next) : 0;
  }
  return seen;
}

static bool scan_type_specifiers(
  const Scanner *s,
  TSLexer *l,
  const bool *valid,
  unsigned first
) {
  unsigned seen = read_type_specifiers(l, first);
  if (!seen) return false;
  if (
    !(seen & TYPE_KEYWORDS) || (valid[BEFORE_UNEVALUATED] && unevaluated(s))
  ) {
    enum Token token = first == TYPE_CONST ? BEFORE_CONST_TYPE
      : first == TYPE_NONSENDING           ? BEFORE_TYPE_MODIFIER
                                           : BEFORE_UNEVALUATED;
    return valid[token] && emit(l, token);
  }
  if (valid[INHERITANCE_SPECIFIERS])
    return !(seen & (TYPE_OWNERSHIP | TYPE_SENDING)) &&
      emit(l, INHERITANCE_SPECIFIERS);
  enum Token token = seen & (TYPE_OWNERSHIP | TYPE_ISOLATED)
    ? PARAMETER_SPECIFIERS
    : RESULT_SPECIFIERS;
  return valid[token] && emit(l, token);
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
    "preconcurrency",
    "unsafe",
    "_addressable",
    "_local",
    "_noMetadata"
  };
  return IN_LIST(name, names);
}

static bool bare_type_attribute(const char *name) {
  static const char *const names[] =
    {"autoclosure", "escaping", "nonisolated", "retroactive", "unchecked"};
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
    {"c", "implementation", "nonexhaustive", "section", "storageRestrictions"};
  static const char *const obsolete[] =
    {"_unsafeMainActor", "_unsafeSendable", "warn_unused_result"};
  static const struct {
    const char *name;
    enum Token token;
  } dedicated[] = {
    {"abi", ABI_AT},
    {"objc", OBJC_AT},
    {"inline", INLINE_AT},
    {"export", EXPORT_AT},
    {"_effects", TOKENS_AT},
    {"_lifetime", TOKENS_AT},
    {"lifetime", TOKENS_AT},
    {"derivative", TOKENS_AT},
    {"transpose", TOKENS_AT},
    {"_dynamicReplacement", TOKENS_AT},
    {"_implements", TOKENS_AT},
    {"_specialize", TOKENS_AT},
    {"attached", ATTACHED_AT},
    {"freestanding", FREESTANDING_AT},
    {"available", AVAILABLE_AT},
    {"_spi_available", AVAILABLE_AT},
    {"backDeployed", BACK_DEPLOYED_AT},
    {"_backDeploy", BACK_DEPLOYED_AT},
    {"_documentation", DOCUMENTATION_AT},
    {"_originallyDefinedIn", ORIGINALLY_DEFINED_IN_AT},
    {"specialized", SPECIALIZED_AT},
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
  if (layout.separated && l->lookahead == '(' && valid[BEFORE_MODIFIERS])
    return finish(l, UNEXPECTED);
  if (!name[0]) return emit(l, ATTRIBUTE_AT);
  if (!layout.slash && !layout.incomplete && take(l, ':') && take(l, ':'))
    return emit(l, ATTRIBUTE_AT);
  bool type = valid[CONVENTION_AT];
  if (bare_attribute(name) && (type || !modifier(name)))
    return emit(l, BARE_ATTRIBUTE_AT);
  if (bare_type_attribute(name)) return type && emit(l, BARE_ATTRIBUTE_AT);
  if (!strcmp(name, "differentiable")) {
    if (valid[DIFFERENTIABLE_AT]) return emit(l, DIFFERENTIABLE_AT);
    bool bare = take(l, '(') &&
      skip_group(l, MAX_TYPE_DEPTH, ')') &&
      !specifier_type_follows(l, skip_layout(l, false));
    return emit(l, bare ? BARE_ATTRIBUTE_AT : ATTRIBUTE_AT);
  }
  for (unsigned i = 0; i < COUNT_OF(dedicated); ++i) {
    if (!strcmp(name, dedicated[i].name)) {
      enum Token token = dedicated[i].token;
      return valid[token] && emit(l, token);
    }
  }
  if (IN_LIST(name, declaration_only))
    return valid[DECLARATION_AT] && emit(l, DECLARATION_AT);
  if (IN_LIST(name, declaration_arguments)) {
    if (!valid[DECLARATION_AT]) return finish(l, UNEXPECTED);
    return !one_of(l->lookahead, "!&.<?") && emit(l, ATTRIBUTE_AT);
  }
  if (valid[OBSOLETE_AT] && IN_LIST(name, obsolete))
    return emit(l, OBSOLETE_AT);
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
  COUNT_TYPE,
  KEY_TYPE,
  OPERAND_TYPE
} TypeEnd;

static const char *const ordered_specifiers[] =
  {"repeat", "inout", "sending", "nonisolated"};

enum {
  ANY_SPECIFIER,
  AFTER_REPEAT,
  NO_SPECIFIER = COUNT_OF(ordered_specifiers)
};

static TypeEnd skip_type(TSLexer *l, unsigned depth);
static TypeEnd
skip_specified_type(TSLexer *l, unsigned depth, unsigned first, bool attached);
static bool skip_tuple_type(TSLexer *l, unsigned depth);
static bool skip_bracket_type(TSLexer *l, unsigned depth);

typedef enum { CODE, INTERPOLATION, LINE_INTERPOLATION } GroupMode;

typedef struct {
  Keyword word;
  unsigned blocks;
} BranchEnd;

static bool read_group(
  TSLexer *l,
  unsigned depth,
  GroupMode mode,
  int32_t close,
  BranchEnd *end
);
enum AttributeOwner { DECLARATION, CLOSURE, TYPE };

typedef struct Sequence Sequence;

static Layout read_attribute(
  TSLexer *l,
  unsigned depth,
  enum AttributeOwner owner,
  BranchEnd *end,
  Sequence *outer
);

static bool check_group(
  TSLexer *l,
  unsigned depth,
  int32_t close,
  bool arguments,
  Sequence *outer
);

static bool skip_unchecked(
  TSLexer *l,
  unsigned depth,
  bool operand,
  Layout gap,
  int32_t close
);

static bool skip_string(
  TSLexer *l,
  uint32_t hashes,
  unsigned depth,
  bool check,
  Sequence *outer
) {
  int32_t quote = l->lookahead;
  unsigned quotes = 0, most = quote == '"' ? 3 : 1;
  while (quotes < most && take(l, quote)) ++quotes;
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
        bool closed = outer ? check_group(l, depth, ')', true, outer)
                            : read_group(l, depth, mode, ')', NULL);
        if (!closed && (check || !multiline || !eol(l->lookahead)))
          return false;
      } else if (!multiline && eol(l->lookahead)) continue;
      else if (check) {
        if (multiline && (eol(l->lookahead) || blank(l->lookahead))) {
          if (!blank_to_eol(l)) return false;
        } else if (!escaped_character(l)) return false;
      } else advance(l);
    } else if (take(l, quote)) {
      quotes = 1;
      while ((hashes || (multiline && quotes < 3)) && take(l, quote)) ++quotes;
      if ((!multiline || quotes >= 3) && take_hashes(l, hashes)) return true;
    } else advance(l);
  }
  return false;
}

static int32_t closing_bracket(int32_t open) {
  return open == '(' ? ')' : open == '[' ? ']' : open == '{' ? '}' : 0;
}

typedef struct {
  unsigned count;
  char closers[MAX_TYPE_DEPTH + 1];
} Nesting;

static bool nest(Nesting *nesting, unsigned depth, GroupMode mode, int32_t c) {
  bool code = mode == CODE;
  char *closers = nesting->closers;
  if (code && c == '}')
    while (nesting->count > 1 && closers[nesting->count - 1] != '}')
      --nesting->count;
  int32_t close = code || c == '(' ? closing_bracket(c) : 0;
  if (nesting->count && c == closers[nesting->count - 1]) --nesting->count;
  else if (close && nesting->count <= depth)
    closers[nesting->count++] = (char)close;
  else return false;
  return true;
}

typedef struct {
  TSLexer lexer;
  TSLexer *source;
  unsigned position;
  unsigned length;
  bool recording;
  int32_t characters[1024];
} NameInput;

static void name_advance(TSLexer *l, bool skip) {
  NameInput *in = (NameInput *)l;
  if (in->position < in->length) {
    l->lookahead = in->characters[in->position++];
    return;
  }
  in->source->advance(in->source, skip);
  l->lookahead = in->source->lookahead;
  if (!in->recording) return;
  in->recording = in->length < COUNT_OF(in->characters);
  if (in->recording) in->characters[in->length++] = l->lookahead;
  in->position = in->length;
}

static bool name_eof(const TSLexer *l) {
  const NameInput *in = (const NameInput *)l;
  return in->position == in->length && in->source->eof(in->source);
}

static TSLexer *name_input(NameInput *in, TSLexer *l) {
  if (l->advance == name_advance) return l;
  in->lexer = (TSLexer){
    .lookahead = l->lookahead,
    .advance = name_advance,
    .eof = name_eof,
  };
  in->source = l;
  in->position = in->length = 0;
  in->recording = false;
  return &in->lexer;
}

static void skip_backtick(TSLexer *l) {
  advance(l);
  if (l->advance != name_advance) {
    skip_quoted(l);
    return;
  }
  NameInput *in = (NameInput *)l;
  if (in->position == in->length) in->position = in->length = 0;
  unsigned position = in->position;
  int32_t first = l->lookahead;
  in->recording = true;
  bool name = read_quoted_text(l).name;
  if (!name && in->recording) {
    in->position = position;
    l->lookahead = first;
  }
  in->recording = false;
}

static bool
skip_piece(TSLexer *l, unsigned depth, BranchEnd *end, Sequence *outer) {
  uint32_t hashes = take_all_hashes(l);
  int32_t c = l->lookahead;
  if (end && hashes == 1 && one_of(c, "ei")) {
    Keyword word;
    if (!read_pound_name(l, word)) return true;
    if (!strcmp(word, "if")) ++end->blocks;
    else if (ends_branch(word) && !end->blocks)
      memcpy(end->word, word, sizeof(Keyword));
    else if (!strcmp(word, "endif")) --end->blocks;
    return true;
  }
  if (c == '"' || c == '\'')
    return skip_string(l, c == '"' ? hashes : 0, depth, false, outer);
  if (c == '`') {
    skip_backtick(l);
    return true;
  }
  if (take(l, '/')) {
    bool newline = false;
    if (hashes) return extended_regex(NULL, l, hashes) != 0;
    if (take(l, '*')) return block_comment_body(NULL, l, &newline);
    if (take(l, '/')) skip_line(l);
    return true;
  }
  if (!hashes) advance(l);
  return true;
}

static bool read_group(
  TSLexer *l,
  unsigned depth,
  GroupMode mode,
  int32_t close,
  BranchEnd *end
) {
  Nesting nesting;
  nesting.count = 1;
  nesting.closers[0] = (char)close;
  while (!l->eof(l) && nesting.count <= depth) {
    int32_t c = l->lookahead;
    if (mode == LINE_INTERPOLATION && eol(c)) return false;
    if (nest(&nesting, depth, mode, c)) {
      advance(l);
      if (!nesting.count) return true;
    } else {
      if (mode == CODE && c == '}') return false;
      bool skipped = skip_piece(l, depth - nesting.count, end, NULL);
      if (!skipped && (mode != CODE || !eol(l->lookahead))) return false;
      if (end && *end->word) return true;
    }
  }
  return false;
}

static bool skip_group(TSLexer *l, unsigned depth, int32_t close) {
  return read_group(l, depth, CODE, close, NULL);
}

typedef struct {
  bool closed;
  bool empty;
  bool comma;
  bool newline;
  bool separated;
  bool types;
  bool operands;
} ArgumentList;

static ArgumentList
read_argument_list(TSLexer *l, bool after_slash, bool negative) {
  static const char *const effects[] = {"async", "rethrows", "throws"};
  static const char *const prefixes[] = {"each", "repeat"};
  ArgumentList list = {.types = !negative, .operands = true};
  bool operand = false, sending = false, contextual = false;
  unsigned first = 0;
  list.empty = !negative;
  for (unsigned depth = 1; depth; after_slash = false) {
    Layout gap = skip_layout(l, after_slash);
    int32_t c = l->lookahead, close = closing_bracket(c);
    list.newline |= gap.newline;
    list.separated = gap.separated;
    if (gap.slash || gap.incomplete || l->eof(l) || one_of(c, ";)]}"))
      return list;
    if (
      !operand && (c == ',' || (list.empty && op_tail(c) && !one_of(c, "-~>")))
    )
      return list;
    list.empty = false;
    if ((sending && one_of(c, ",>")) || (contextual && type_start(c)))
      list.types = false;
    sending = contextual = false;
    if (close || c == '"') {
      if (close) advance(l);
      if (
        close ? !skip_group(l, MAX_TYPE_DEPTH, close)
              : !skip_string(l, 0, MAX_TYPE_DEPTH, false, NULL)
      )
        return list;
      operand = true;
    } else if (word_start(c) || c == '`') {
      Keyword word;
      if (!skip_name(l, word)) return list;
      bool effect = operand && IN_LIST(word, effects);
      unsigned specifier = type_specifier(word);
      if (!first || !specifier) first = specifier;
      sending = specifier == TYPE_SENDING;
      contextual =
        specifier && !sending && !(first & (TYPE_INOUT | TYPE_NONSENDING));
      if ((operand && !effect) || !strcmp(word, "nonisolated"))
        list.operands = false;
      operand = !effect && !IN_LIST(word, prefixes);
    } else if (decimal(c)) {
      while (word_continuation(l->lookahead)) advance(l);
      operand = true;
    } else {
      advance(l);
      if (c == '-') take(l, '>');
      if (c == '<') {
        ++depth;
        if (l->lookahead == '-') list.types = false;
      }
      if (c == '>') --depth;
      if (c == ',') list.comma = true;
      if (c == '@') list.operands = false;
      operand &= one_of(c, "?!>");
      first = 0;
    }
  }
  list.closed = true;
  return list;
}

typedef enum {
  NO_OPERAND,
  LINE_END_REACHED,
  SEQUENCE_END,
  NEXT_STATEMENT,
  BRANCH_COLON,
  UNRESOLVED,
  LOGICAL_AND,
  LOGICAL_OR,
  TERNARY,
  CAST,
  ASSIGNMENT,
  EXPRESSION_ARROW,
  OTHER_OPERATOR
} Infix;

struct Sequence {
  Infix left;
  unsigned branches;
  bool hidden;
  bool invalid;
  bool version;
  bool untyped;
  bool member_line;
  bool binding;
  bool repeats;
};

typedef enum { IN_BRACKETS, ON_LINE, IN_HEAD } Extent;

static bool argument_labels_follow(TSLexer *l);

static Infix infix_kind(int32_t first, int32_t last, unsigned length) {
  if (length == 1)
    return first == '?' ? TERNARY : first == '=' ? ASSIGNMENT : OTHER_OPERATOR;
  if (length != 2) return OTHER_OPERATOR;
  if (first == last && one_of(first, "&|"))
    return first == '&' ? LOGICAL_AND : LOGICAL_OR;
  return first == '-' && last == '>' ? EXPRESSION_ARROW : OTHER_OPERATOR;
}

static void skip_number(TSLexer *l) {
  bool hex = take(l, '0') && l->lookahead == 'x';
  while (word_continuation(l->lookahead)) {
    bool exponent = one_of(l->lookahead, hex ? "pP" : "eE");
    advance(l);
    if (exponent && one_of(l->lookahead, "+-")) advance(l);
  }
}

static bool plain_word(const char *word, bool member) {
  return !reserved(word) && (member || strcmp(word, "await"));
}

static bool operand_word(const char *word) {
  static const char *const operands[] = {
    "Any",
    "Self",
    "false",
    "init",
    "nil",
    "rethrows",
    "self",
    "super",
    "throws",
    "true",
    "_"
  };
  return IN_LIST(word, operands);
}

static bool type_word(const char *word, bool member) {
  static const char *const words[] =
    {"Any", "inout", "repeat", "rethrows", "throws", "_"};
  return !strcmp(word, "Self") ||
    !strcmp(word, "self") ||
    (!member && IN_LIST(word, words));
}

static bool contextual_prefix(const char *word) {
  static const char *const prefixes[] = {"consume", "copy", "each", "unsafe"};
  return IN_LIST(word, prefixes);
}

static bool type_prefix(const char *word, Layout gap, int32_t next) {
  bool existential = !strcmp(word, "any");
  return (existential || !strcmp(word, "inout")) &&
    type_start(next) &&
    !(existential && (gap.newline || one_of(next, "([")));
}

static bool head_word(const char *word) {
  static const char *const words[] =
    {"catch", "for", "guard", "if", "switch", "while"};
  return IN_LIST(word, words);
}

static bool version_name(const char *word) {
  static const char *const names[] = {"_compiler_version", "compiler", "swift"};
  return IN_LIST(word, names);
}

static bool else_follows(TSLexer *l) {
  Keyword word;
  return skip_gap(l) &&
    l->lookahead == 'e' &&
    read_keyword(l, word) &&
    !strcmp(word, "else");
}

static Infix next_infix(
  TSLexer *l,
  unsigned depth,
  bool operand,
  Layout gap,
  Extent extent,
  Sequence *outer
) {
  bool started = operand, member = false, selected = false, key_path = false;
  bool version = false, branch = false, type = false, nonsending = false;
  bool value = false;
  Keyword word = "";
  Layout after = {0};
  for (;; started = true, gap = after, after = (Layout){0}) {
    bool separated = gap.separated, newline = gap.newline;
    if (!gap.slash) gap = read_layout(l, false, extent == ON_LINE && operand);
    gap.separated |= separated;
    gap.newline |= newline;
    bool prefix = contextual_prefix(word) && !gap.newline;
    bool unsafe = prefix && *word == 'u';
    bool applied = prefix && name_start(l->lookahead);
    value |= applied && *word != 'e';
    outer->untyped |= value && l->lookahead != ':';
    bool specifier = nonsending ? type_start(l->lookahead)
                                : type_prefix(word, gap, l->lookahead);
    type |= specifier;
    nonsending = false;
    word[0] = 0;
    if (specifier || applied) operand = false;
    bool ended = extent == ON_LINE && gap.newline && (operand || !started);
    if (ended && branch && else_follows(l)) {
      operand = false;
      continue;
    }
    if (gap.incomplete || l->eof(l) || ended)
      return started ? LINE_END_REACHED : NO_OPERAND;
    if (gap.slash) {
      if (operand || !bare_regex(l, false)) return OTHER_OPERATOR;
      operand = outer->untyped = true;
      continue;
    }
    int32_t c = l->lookahead;
    if (one_of(c, ",;)]}")) return started ? SEQUENCE_END : NO_OPERAND;
    if (operand && (c == '@' || (c == '{' && extent == IN_HEAD)))
      return SEQUENCE_END;
    if (take(l, '@')) {
      type = true;
      after = read_attribute(l, depth, TYPE, NULL, outer);
      continue;
    }
    if (take(l, ':')) {
      if (!take(l, ':')) return BRANCH_COLON;
      member = selected = true;
      continue;
    }
    if (c == '.' || op_head(c)) {
      advance(l);
      member = c == '.' && l->lookahead != '.';
      selected = false;
      bool attached = operand && !gap.separated;
      outer->untyped |= member && !operand;
      outer->member_line |= member && operand && gap.newline && !type;
      if (member || (attached && one_of(c, "?!"))) continue;
      int32_t last = c;
      unsigned length = 1;
      if (operand && c == '<' && l->lookahead != '>') {
        bool negative = take(l, '-');
        if (negative) {
          last = '-';
          ++length;
        }
        bool postfix = attached && right_space(l);
        ArgumentList list = {.empty = true};
        if (!negative || decimal(l->lookahead))
          list = read_argument_list(l, false, negative);
        after = (Layout){.separated = list.separated, .newline = list.newline};
        if (list.empty && postfix) continue;
        after = (Layout){0};
        if (list.closed) continue;
        if (!list.empty)
          return extent == ON_LINE && list.newline ? LINE_END_REACHED
                                                   : OTHER_OPERATOR;
      }
      for (; operator_character(l, c); ++length) {
        last = l->lookahead;
        advance(l);
        if (last != '/') continue;
        if (comment_start(l)) return SEQUENCE_END;
        if (!operand && (operand = bare_regex(l, false) != NO_TRIVIA)) break;
      }
      bool arrow = infix_kind(c, last, length) == EXPRESSION_ARROW;
      if (type && (arrow || (c == '&' && length == 1))) {
        operand = false;
        continue;
      }
      bool right = right_space(l);
      if (operand && last != '/') {
        if (gap.separated == right || (c == '?' && length == 1))
          return infix_kind(c, last, length);
        if (!right && !unsafe) return SEQUENCE_END;
        operand = right;
      }
      outer->untyped |= !type;
      continue;
    }
    bool starts_line = operand && !member && gap.newline;
    int32_t close = closing_bracket(c);
    bool arguments =
      c == '(' || (c == '[' && (member || (operand && !gap.newline)));
    outer->version |= version && c == '(';
    version = false;
    bool skipped;
    if (close) {
      advance(l);
      bool call = key_path && operand && c == '(' && !argument_labels_follow(l);
      Sequence hidden = {0};
      skipped = check_group(l, depth, close, arguments, call ? &hidden : outer);
      if (call) return skipped ? UNRESOLVED : SEQUENCE_END;
    } else if (name_start(c)) {
      skipped = skip_name(l, word) || c == '$';
      version = (selected || !started) && version_name(word);
      bool binds = !strcmp(word, "let") ||
        !strcmp(word, "var") ||
        (extent == IN_HEAD && !strcmp(word, "case"));
      outer->binding = (outer->binding && !starts_line) || (binds && !member);
      bool first = !operand || starts_line || !strcmp(word, "catch");
      if (first && !member && head_word(word) && l->lookahead != ':') {
        branch = !strcmp(word, "if") || !strcmp(word, "switch");
        skipped = check_group(l, depth, '{', true, outer);
      }
      if (!operand && l->lookahead == '(' && !strcmp(word, "nonisolated")) {
        nonsending = nonsending_detail(l);
        skipped = nonsending || check_group(l, depth, ')', true, outer);
      }
      if (!operand && !member && !strcmp(word, "repeat")) {
        outer->left = SEQUENCE_END;
        outer->repeats = true;
      }
      if (
        outer->left == EXPRESSION_ARROW &&
        !started &&
        !gap.newline &&
        (!strcmp(word, "await") || !strcmp(word, "try"))
      )
        return NO_OPERAND;
    } else if (decimal(c)) {
      skip_number(l);
      skipped = true;
    } else skipped = skip_piece(l, depth, NULL, outer);
    if (!skipped) return SEQUENCE_END;
    if (selected && !strcmp(word, "_")) {
      if (!outer->branches) return UNRESOLVED;
      outer->hidden = true;
      return skip_unchecked(l, depth, true, (Layout){0}, ':') ? BRANCH_COLON
                                                              : SEQUENCE_END;
    }
    if (operand && !member && (!strcmp(word, "as") || !strcmp(word, "is")))
      return CAST;
    bool leaves =
      member || strcmp(word, "else") ? starts_line && c != '{' : !branch;
    if (leaves) return NEXT_STATEMENT;
    bool plain = plain_word(word, member);
    value = !plain && !type_word(word, member);
    outer->untyped |=
      !name_start(c) && ((operand && !type) || !one_of(c, "(["));
    key_path |= c == '\\';
    operand = member ||
      (c != '\\' &&
        !(c == '#' && name_start(l->lookahead)) &&
        (plain || operand_word(word)));
    if (member) word[0] = 0;
    member = selected = false;
  }
}

static bool folds(Infix left, Infix right) {
  if (right == OTHER_OPERATOR) return false;
  if (left == LOGICAL_AND || left == LOGICAL_OR)
    return right == LOGICAL_AND || right == LOGICAL_OR;
  return left == SEQUENCE_END || left == CAST;
}

static void add_infix(Sequence *sequence, Infix right) {
  if (right == BRANCH_COLON) {
    sequence->left = sequence->branches ? TERNARY : SEQUENCE_END;
    sequence->branches -= sequence->branches > 0;
  } else if (right == ASSIGNMENT && sequence->binding) {
    sequence->left = SEQUENCE_END;
    sequence->binding = false;
  } else {
    sequence->invalid |= !folds(sequence->left, right);
    sequence->untyped |= right != EXPRESSION_ARROW;
    sequence->branches += right == TERNARY;
    sequence->left = right == TERNARY ? SEQUENCE_END : right;
  }
}

static bool skip_unchecked(
  TSLexer *l,
  unsigned depth,
  bool operand,
  Layout gap,
  int32_t close
) {
  Sequence ignored = {0};
  for (;; gap = (Layout){0}) {
    bool single_line = !close && !ignored.branches;
    Extent extent = single_line ? ON_LINE
      : close == '{'            ? IN_HEAD
                                : IN_BRACKETS;
    Infix infix = next_infix(l, depth, operand, gap, extent, &ignored);
    operand = infix == UNRESOLVED || infix == NEXT_STATEMENT;
    if (operand) continue;
    if (infix == BRANCH_COLON && close == ':' && !ignored.branches) return true;
    if (infix >= BRANCH_COLON) {
      add_infix(&ignored, infix);
      continue;
    }
    int32_t c = l->lookahead;
    bool ends =
      infix == LINE_END_REACHED || (single_line && !one_of(c, ",;)]}@"));
    if (ends || l->eof(l)) return !close && infix != NO_OPERAND;
    if (close && (c == close || one_of(c, ")]}"))) return c == close;
    advance(l);
  }
}

static void skip_condition(TSLexer *l) {
  skip_unchecked(l, MAX_TYPE_DEPTH, false, (Layout){0}, 0);
}

static bool check_group(
  TSLexer *l,
  unsigned depth,
  int32_t close,
  bool arguments,
  Sequence *outer
) {
  if (!depth--) return false;
  bool head = close == '{', operand = false, closed = false;
  Extent extent = head ? IN_HEAD : IN_BRACKETS;
  Sequence sequence = {.left = SEQUENCE_END};
  while (!closed) {
    Infix infix = next_infix(l, depth, operand, (Layout){0}, extent, &sequence);
    operand = infix == UNRESOLVED || infix == NEXT_STATEMENT;
    sequence.untyped |= infix == UNRESOLVED;
    if (infix == UNRESOLVED && arguments) {
      sequence.hidden = true;
      if (!skip_unchecked(l, depth, true, (Layout){0}, close)) return false;
      if (!head) take(l, close);
      break;
    }
    if (infix > UNRESOLVED || infix == BRANCH_COLON) {
      add_infix(&sequence, infix);
      continue;
    }
    if (infix == LINE_END_REACHED) return false;
    if (infix != UNRESOLVED) {
      sequence.left = SEQUENCE_END;
      sequence.branches = 0;
    }
    if (operand) continue;
    closed = head ? l->lookahead == close : take(l, close);
    if (closed) break;
    if (l->eof(l) || one_of(l->lookahead, ")]}")) return false;
    if (one_of(l->lookahead, ",;@")) advance(l);
  }
  outer->hidden |= sequence.hidden;
  outer->invalid |= sequence.invalid;
  outer->untyped |= sequence.untyped;
  return true;
}

static bool sequence_folds(
  const Scanner *s,
  TSLexer *l,
  const bool *valid,
  Infix left,
  Layout gap
) {
  bool checked = only_logical_operators(s);
  if (!checked && left != EXPRESSION_ARROW) return true;
  bool head = !outside_heads(s);
  bool ends_line = !head &&
    (valid[BEFORE_CONTROL_BODY] || valid[CONDITION_END]) &&
    !(next_operand(s) & GROUPED);
  Sequence sequence = {.left = left, .branches = left == TERNARY};
  for (;; gap = (Layout){0}) {
    Extent extent = head                ? IN_HEAD
      : ends_line && !sequence.branches ? ON_LINE
                                        : IN_BRACKETS;
    Infix right = next_infix(l, MAX_TYPE_DEPTH, false, gap, extent, &sequence);
    if (right == NO_OPERAND || !checked) return right != NO_OPERAND;
    if (!sequence.branches)
      return right <= UNRESOLVED ||
        right == OTHER_OPERATOR ||
        folds(sequence.left, right) ||
        ((left == ASSIGNMENT || right == ASSIGNMENT) &&
          head &&
          !valid[BEFORE_CONTROL_BODY] &&
          check_group(l, MAX_TYPE_DEPTH, '{', true, &sequence));
    if (right == LINE_END_REACHED || right == SEQUENCE_END) return true;
    add_infix(&sequence, right);
  }
}

static bool member_branch(TSLexer *l) {
  Keyword word;
  for (;;) {
    skip_condition(l);
    if (!skip_gap(l)) return false;
    if (!take(l, '#')) break;
    if (!read_pound_name(l, word) || strcmp(word, "if")) return false;
  }
  return take(l, '.') && skip_gap(l) && member_name(l);
}

static bool conditional_member(TSLexer *l) {
  Keyword word;
  return read_pound_name(l, word) && !strcmp(word, "if") && member_branch(l);
}

typedef struct {
  Keyword word;
  bool name;
  bool statement;
  bool conditional;
  bool branch_end;
  bool closure_label;
  bool effect;
  bool member;
  bool modifier_name;
} LineStart;

enum ModifierContext {
  CHECK_MODIFIERS,
  BEHIND_ATTRIBUTES,
  IN_MODIFIERS,
  MODIFIER_NAMES
};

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
      start.statement = directive(next) || diagnostic(next);
      if (start.conditional) start.member = member_branch(l);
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
    if (context == IN_MODIFIERS || context == MODIFIER_NAMES) {
      start.modifier_name = context == MODIFIER_NAMES && layout.newline;
      start.effect =
        !strcmp(word, "async") && (skip_arrow(l) || take_word(l, "throws"));
      return start;
    }
    Modifiers list = {0};
    memcpy(next, word, sizeof(next));
    start.statement = modified_declaration(l, next, &list) &&
      (!list.name || context == BEHIND_ATTRIBUTES);
    start.modifier_name = layout.newline && list.names_only;
    start.effect =
      !strcmp(word, "async") && (!strcmp(next, "throws") || skip_arrow(l));
  } else start.statement = introduces_name(l, word);
  return start;
}

static bool follows_specialization(TSLexer *l, bool *newline, bool statements) {
  Layout layout = skip_layout(l, false);
  *newline = layout.newline;
  if (layout.incomplete || layout.slash) return false;
  if (l->eof(l)) return true;
  int32_t c = l->lookahead;
  if (c == '(' || c == '[') return !layout.newline;
  if (take(l, '.')) return l->lookahead != '.' && operator_ends(l);
  if (layout.separated && take(l, '&'))
    return operator_ends(l) && (comment_start(l) || right_space(l));
  if (one_of(c, ")]{},;:") || (!layout.separated && (c == '!' || c == '?')))
    return true;
  if (!statements) return false;
  LineStart start = line_start(l, CHECK_MODIFIERS);
  if (!layout.newline) return switch_label_keyword(start.word);
  return (start.statement && !start.branch_end) || start.conditional;
}

enum {
  UNMATCHED = 1,
  MATCHED = 2,
  VERSION_UNMATCHED = 4,
  VERSION_MATCHED = 8,
  PREVIOUS_MATCH = 16,
  PREVIOUS_VERSION = 32,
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

static bool skip_unspaced_gap(TSLexer *l) {
  return !one_of(l->lookahead, "\v\f") || skip_gap(l);
}

static bool take_marks(TSLexer *l) {
  if (!take(l, 0xFEFF)) return false;
  while (take(l, 0xFEFF)) continue;
  return true;
}

static unsigned version_condition(TSLexer *l) {
  bool less = take(l, '<');
  if ((!less && !take_text(l, ">=")) || !skip_unspaced_gap(l)) return 0;
  take_marks(l);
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

static bool availability_option(const char *name) {
  static const char *const options[] = {
    "introduced",
    "deprecated",
    "obsoleted",
    "message",
    "renamed",
    "unavailable"
  };
  return IN_LIST(name, options);
}

static bool language_version(const char *name) {
  return !strcmp(name, "swift") || !strcmp(name, "_PackageDescription");
}

static enum Token platform_list(TSLexer *l, bool attribute) {
  bool first = true;
  bool language = false;
  bool platform = false;
  bool wildcard = false;
  advance(l);
  do {
    if (!skip_gap(l)) return BEFORE_PLATFORMS;
    if (take(l, '*')) {
      if (attribute && first) return ATTACHED;
      wildcard = true;
    } else {
      Keyword name;
      bool quoted;
      if (!read_name(l, name, &quoted) || !skip_gap(l)) return BEFORE_PLATFORMS;
      bool version = decimal(l->lookahead);
      if (
        !strcmp(name, "Swift") ||
        (language_version(name) && (!attribute || (version && !first))) ||
        (known_platform(name) && !attribute && !version) ||
        (availability_option(name) && !version && !first)
      )
        return UNEXPECTED;
      if (attribute && first && !version) return ATTACHED;
      language |= first && language_version(name);
      platform |= version && known_platform(name);
      while (decimal(l->lookahead) || l->lookahead == '.') advance(l);
    }
    first = false;
    if (!skip_gap(l)) return BEFORE_PLATFORMS;
  } while (take(l, ','));
  bool complete = language ? !platform && !wildcard : !platform || wildcard;
  return complete || !attribute || l->lookahead != ')' ? BEFORE_PLATFORMS
                                                       : UNEXPECTED;
}

static bool version_argument_ends(TSLexer *l) {
  while (take(l, '.'))
    if (!take_digits(l)) return false;
  return !word_continuation(l->lookahead) &&
    skip_gap(l) &&
    one_of(l->lookahead, ",)");
}

static bool version_argument(TSLexer *l) {
  return take_digits(l) && version_argument_ends(l);
}

static bool labeled_version(TSLexer *l) {
  Keyword label;
  if (
    !read_keyword(l, label) ||
    (strcmp(label, "_version") && strcmp(label, "_underlyingVersion")) ||
    !skip_gap(l) ||
    !take(l, ':') ||
    !skip_gap(l)
  )
    return false;
  if (one_of(l->lookahead, "+-")) advance(l);
  return version_argument(l);
}

static bool push_operand(Scanner *s, uint8_t operand) {
  unsigned size = s->operand_count ? 1 : 3;
  if (s->bytes + size > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) return false;
  s->bytes += (uint16_t)size;
  s->operands[s->operand_count++] = operand;
  return true;
}

static uint8_t pop_operand(Scanner *s) {
  s->bytes -= s->operand_count > 1 ? 1 : 3;
  return s->operands[--s->operand_count];
}

static void end_condition(Scanner *s) {
  while (s->operand_count && pop_operand(s) != CONDITION_START) continue;
  if (!s->operand_count) return;
  uint8_t selection = pop_operand(s);
  unsigned level = s->levels;
  while (level && s->branches[level - 1]) --level;
  if (level) s->branches[level - 1] = selection;
}

typedef struct {
  Keyword word;
  Layout gap;
  bool quoted;
  bool selected;
  bool unresolved;
} ConditionName;

static bool close_parenthesis(TSLexer *l) {
  return (!take(l, ',') || skip_gap(l)) && take(l, ')');
}

static bool condition_name(TSLexer *l, ConditionName *name) {
  name->selected = false;
  for (;; name->selected = true) {
    if (!read_name(l, name->word, &name->quoted)) return false;
    name->unresolved =
      name->selected && !name->quoted && !strcmp(name->word, "_");
    name->gap = read_layout(l, false, true);
    if (name->selected || name->gap.slash) return true;
    if ((name->gap.newline && !skip_gap(l)) || !take(l, ':')) return true;
    if (!take(l, ':') || !skip_gap(l)) return false;
    take_marks(l);
  }
}

static unsigned condition_atom(TSLexer *l, Sequence *term, Layout *gap) {
  ConditionName name, argument;
  if (!condition_name(l, &name)) return 0;
  *gap = name.gap;
  term->hidden = name.unresolved;
  if (name.unresolved) return UNCHECKED;
  if (gap->newline || gap->slash || !take(l, '('))
    return !name.selected && !name.quoted && !strcmp(name.word, "true")
      ? MATCHED
      : UNMATCHED;
  *gap = (Layout){0};
  if (version_name(name.word)) {
    if (!skip_gap(l)) return 0;
    bool build = *name.word == '_' && one_of(l->lookahead, "#\"");
    unsigned value = build ? compiler_build(l) : version_condition(l);
    if (value && skip_gap(l) && close_parenthesis(l)) return value;
  } else if (skip_gap(l))
    term->hidden = condition_name(l, &argument) && argument.unresolved;
  return skip_group(l, MAX_TYPE_DEPTH, ')') ? UNMATCHED | MATCHED : 0;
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

static Infix logical_operator(TSLexer *l) {
  int32_t c = l->lookahead;
  if (!one_of(c, "&|")) return SEQUENCE_END;
  advance(l);
  return take(l, c) ? infix_kind(c, c, 2) : OTHER_OPERATOR;
}

static Infix skip_term(
  TSLexer *l,
  unsigned depth,
  bool operand,
  Layout gap,
  bool single_line,
  Sequence *term
) {
  for (;; gap = (Layout){0}) {
    bool nested = term->branches;
    Extent extent = single_line && !nested ? ON_LINE : IN_BRACKETS;
    Infix infix = next_infix(l, depth, operand, gap, extent, term);
    if (
      infix < BRANCH_COLON ||
      infix == UNRESOLVED ||
      (!nested &&
        !term->repeats &&
        (infix == LOGICAL_AND || infix == LOGICAL_OR))
    )
      return infix;
    add_infix(term, infix);
    operand = false;
  }
}

static unsigned condition_value(
  Scanner *s,
  TSLexer *l,
  unsigned depth,
  bool after_slash,
  bool inactive,
  bool listed,
  Sequence *outer
) {
  bool top = depth == MAX_TYPE_DEPTH;
  uint8_t unevaluated = top ? UNEVALUATED : GROUPED | UNEVALUATED;
  unsigned disjunction = 0, conjunction = 0;
  Sequence term = {.left = SEQUENCE_END};
  for (;; after_slash = false) {
    Layout gap = skip_layout(l, after_slash);
    bool evaluated = !inactive &&
      disjunction != VERSION_MATCHED &&
      conjunction != VERSION_UNMATCHED;
    if (gap.incomplete || (gap.slash && evaluated)) return 0;
    if (listed && !evaluated && !push_operand(s, unevaluated)) return 0;
    gap = (Layout){.slash = gap.slash};
    bool negate = !gap.slash && take(l, '!');
    while (
      !evaluated && !gap.slash && op_tail(l->lookahead) && l->lookahead != '/'
    )
      advance(l);
    take_marks(l);
    unsigned value = 0;
    if (!gap.slash && take(l, '(')) {
      if (!depth) return 0;
      bool nested = evaluated && listed;
      value =
        condition_value(s, l, depth - 1, false, !evaluated, nested, &term);
      if (!close_parenthesis(l)) {
        if (evaluated || !check_group(l, depth, ')', true, &term)) return 0;
      }
    } else if (evaluated) {
      if (listed && !push_operand(s, EVALUATED)) return 0;
      value = condition_atom(l, &term, &gap);
    }
    Infix next;
    if (!value && evaluated) return 0;
    if (value == UNCHECKED) next = UNRESOLVED;
    else if (top && gap.newline) next = LINE_END_REACHED;
    else if (!evaluated) next = skip_term(l, depth, value, gap, top, &term);
    else if (read_layout(l, false, top).newline && top) next = LINE_END_REACHED;
    else next = logical_operator(l);
    if (!value) value = term.version ? VERSION_UNMATCHED : UNMATCHED;
    if (next == UNRESOLVED) {
      term.hidden = true;
      if (listed) {
        uint8_t *operand = &s->operands[s->operand_count - 1];
        *operand = UNEVALUATED | unevaluated | WHOLE;
      }
      if (value != UNCHECKED) gap = (Layout){0};
      if (!skip_unchecked(l, depth, true, gap, top ? 0 : ')')) return 0;
      value = UNMATCHED;
      next = top ? LINE_END_REACHED : SEQUENCE_END;
    }
    if (listed && term.repeats) s->operands[s->operand_count - 1] |= WHOLE;
    if (listed && term.hidden && !term.invalid)
      s->operands[s->operand_count - 1] |= UNCHECKED;
    if (outer && !listed) {
      outer->hidden |= term.hidden;
      outer->invalid |= term.invalid;
    }
    if (inactive)
      value = value & (VERSION_MATCHED | VERSION_UNMATCHED) ? VERSION_UNMATCHED
                                                            : UNMATCHED;
    else if (negate)
      value = ((value & (MATCHED | VERSION_MATCHED)) >> 1) |
        ((value & (UNMATCHED | VERSION_UNMATCHED)) << 1);
    conjunction = combine_conditions(conjunction, value, true);
    term = (Sequence){.left = next};
    if (next == LOGICAL_AND) continue;
    disjunction = combine_conditions(disjunction, conjunction, false);
    if (next != LOGICAL_OR)
      return next == OTHER_OPERATOR ||
          (top && next != LINE_END_REACHED && !l->eof(l))
        ? 0
        : disjunction;
    conjunction = 0;
  }
}

static unsigned outer_branch(const Scanner *s) {
  unsigned level = s->levels - 1U;
  while (level && !s->branches[level - 1]) --level;
  return level ? s->branches[level - 1] : MATCHED;
}

static unsigned leave_branch(Scanner *s) {
  uint8_t *branch = &s->branches[s->levels - 1];
  if (!*branch) end_condition(s);
  unsigned selection = *branch;
  *branch = 0;
  return selection;
}

static uint8_t
next_selection(unsigned previous, unsigned outer, unsigned condition) {
  unsigned next = 0;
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
  return (uint8_t)next;
}

static bool
start_condition(Scanner *s, TSLexer *l, const bool *valid, bool after_slash) {
  enum Token token = valid[IF_CONDITION] ? IF_CONDITION : ELSEIF_CONDITION;
  unsigned previous = UNMATCHED;
  if (token == IF_CONDITION) {
    unsigned size = s->levels ? 1 : 3;
    if (s->bytes + size > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) return false;
    s->bytes += (uint16_t)size;
    s->branches[s->levels++] = 0;
  } else if (!s->levels) return false;
  else previous = leave_branch(s);
  if (!push_operand(s, 0) || !push_operand(s, CONDITION_START)) return false;
  unsigned first = s->operand_count, outer = outer_branch(s);
  bool inactive = !(outer & (MATCHED | VERSION_MATCHED));
  unsigned value =
    condition_value(s, l, MAX_TYPE_DEPTH, after_slash, inactive, true, NULL);
  s->operands[first - 2] =
    next_selection(previous, outer, value ? value : MATCHED | UNMATCHED);
  while (next_operand(s) == EVALUATED && s->operand_count > first)
    pop_operand(s);
  for (unsigned last = s->operand_count; first + 1 < last; ++first) {
    uint8_t operand = s->operands[--last];
    s->operands[last] = s->operands[first];
    s->operands[first] = operand;
  }
  return emit(l, token);
}

static bool skip_branch(const Scanner *s) {
  unsigned selection = s->levels ? s->branches[s->levels - 1] : 0;
  return selection && !(selection & ~(VERSION_UNMATCHED | PREVIOUS_VERSION));
}

static bool declaration_start(TSLexer *l) {
  Keyword word;
  Modifiers list = {0};
  if (!read_keyword(l, word)) return false;
  return declaration_keyword(word) ||
    introduces_name(l, word) ||
    modified_declaration(l, word, &list);
}

enum BlockKind { ITEM_BLOCK, CASE_BLOCK, ATTRIBUTE_BLOCK };

static enum BlockKind block_kind(TSLexer *l, bool statement) {
  unsigned depth = 1;
  bool attribute = false, first = true;
  Layout after = {0};
  for (;;) {
    Layout gap = skip_layout(l, false);
    if (gap.slash || gap.incomplete) return ITEM_BLOCK;
    bool starts_line = after.newline || gap.newline;
    BranchEnd end = {0};
    char *word = end.word;
    after = (Layout){0};
    if (take(l, '@')) {
      attribute = true;
      after = read_attribute(l, MAX_TYPE_DEPTH, DECLARATION, &end, NULL);
      if (after.incomplete) return ITEM_BLOCK;
      if (!*word) continue;
    } else if (!take(l, '#')) {
      if (!depth)
        return !statement || declaration_start(l) ? ATTRIBUTE_BLOCK
                                                  : ITEM_BLOCK;
      bool cases = first && read_keyword(l, word) && switch_label_keyword(word);
      return cases ? CASE_BLOCK : ITEM_BLOCK;
    } else if (l->lookahead != '`' && !read_pound_name(l, word))
      return ITEM_BLOCK;
    first &= !attribute && strcmp(word, "endif");
    if (!strcmp(word, "if") || (depth && !strcmp(word, "elseif"))) {
      if (!strcmp(word, "if")) ++depth;
      skip_condition(l);
    } else if (depth && !strcmp(word, "endif")) {
      if (!starts_line || (!--depth && !attribute)) return ITEM_BLOCK;
    } else if (!depth || strcmp(word, "else"))
      return depth || directive(word) ? ITEM_BLOCK : ATTRIBUTE_BLOCK;
  }
}

static bool selects_name(TSLexer *l, const bool *valid) {
  return valid[MODULE_SEPARATOR] &&
    skip_gap(l) &&
    take(l, ':') &&
    l->lookahead == ':';
}

static bool
directive_end(Scanner *s, TSLexer *l, const bool *valid, enum Token end) {
  l->mark_end(l);
  if (selects_name(l, valid))
    return set_trivia(s, WITHIN_OPERAND) && emit(l, CONTINUATION);
  if (end == CONDITION_END) end_condition(s);
  else if (s->levels && end == ELSE_END) {
    unsigned previous = leave_branch(s), value = 0;
    if (previous & UNMATCHED) value |= MATCHED;
    if (previous & VERSION_UNMATCHED) value |= VERSION_MATCHED;
    s->branches[s->levels - 1] =
      next_selection(previous, outer_branch(s), value);
  } else if (s->levels && end == ENDIF_END) {
    leave_branch(s);
    --s->levels;
    s->bytes -= s->levels ? 1 : 3;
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

static bool inactive_code(Scanner *s, TSLexer *source) {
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
      if (!skip_string(l, hashes, MAX_TYPE_DEPTH, first, NULL) && first)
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
  return emit(source, INACTIVE_CODE);
}

static bool
skip_generic_arguments(TSLexer *l, unsigned depth, bool after_slash) {
  if (one_of(l->lookahead, "-~") || !depth--) return false;
  do {
    Layout layout = skip_layout(l, after_slash);
    if (layout.slash || layout.incomplete) return false;
    if (take(l, '>')) return true;
    if (skip_type(l, depth) != PLAIN_TYPE) return false;
    after_slash = false;
  } while (take(l, ','));
  return take(l, '>');
}

static const char *const type_operators[] = {"any", "each", "some"};

static bool skip_type_operand(TSLexer *l, unsigned depth) {
  if (!skip_gap(l)) return false;
  if (take(l, '~')) return skip_type_name(l);
  int32_t open = l->lookahead;
  if (one_of(open, "([")) {
    advance(l);
    return skip_group(l, depth, closing_bracket(open));
  }
  Keyword word;
  return skip_name(l, word) && (!strcmp(word, "_") || type_name(word));
}

static Layout read_attribute(
  TSLexer *l,
  unsigned depth,
  enum AttributeOwner owner,
  BranchEnd *end,
  Sequence *outer
) {
  const Layout none = {.incomplete = true};
  Layout layout;
  Keyword word;
  bool escaped;
  if (
    !attribute_name(l, word, &escaped) ||
    (owner != DECLARATION && !escaped && reserved(word))
  )
    return none;
  bool operand = !escaped && IN_LIST(word, type_operators);
  bool bare =
    owner == TYPE && (bare_attribute(word) || bare_type_attribute(word));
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
  if (bare || !take(l, '(')) layout.incomplete = false;
  else
    layout.incomplete = outer ? !check_group(l, depth, ')', true, outer)
                              : !read_group(l, depth, CODE, ')', end);
  return layout;
}

static bool skip_attributes(TSLexer *l, enum AttributeOwner owner) {
  while (take(l, '@'))
    if (
      read_attribute(l, MAX_TYPE_DEPTH, owner, NULL, NULL).incomplete ||
      !skip_gap(l)
    )
      return false;
  return true;
}

static bool attributed_type(TSLexer *l) {
  return skip_attributes(l, DECLARATION) &&
    l->lookahead != '#' &&
    !line_start(l, BEHIND_ATTRIBUTES).statement;
}

static bool skip_effect(TSLexer *l, const char *word, unsigned depth) {
  static const char *const effects[] = {"async", "rethrows", "throws"};
  return IN_LIST(word, effects) &&
    skip_gap(l) &&
    (!take(l, '(') || skip_group(l, depth, ')'));
}

static bool skip_function_arrow(TSLexer *l, unsigned depth) {
  Keyword word;
  while (read_keyword(l, word))
    if (!skip_effect(l, word, depth) || !skip_gap(l)) return false;
  return skip_arrow(l);
}

static TypeEnd
finish_type(TSLexer *l, unsigned depth, bool named, bool separated) {
  for (;;) {
    while (!separated && (take(l, '?') || take(l, '!'))) named = false;
    Layout layout = skip_layout(l, false);
    if (layout.incomplete) return NO_TYPE;
    if (layout.slash) return OPERAND_TYPE;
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
        if (!named) return OPERAND_TYPE;
        advance(l);
        if (!skip_generic_arguments(l, depth, false)) return NO_TYPE;
        named = separated = false;
        break;
      case '.':
        advance(l);
        if (take(l, '.')) {
          bool variadic = take(l, '.') &&
            operator_ends(l) &&
            (comment_start(l) ? skip_after_slash(l) : skip_gap(l));
          return variadic ? PLAIN_TYPE : OPERAND_TYPE;
        }
        if (separated && !skip_gap(l)) return NO_TYPE;
        if (!skip_type_name(l)) return NO_TYPE;
        named = true;
        separated = false;
        break;
      case '&':
        advance(l);
        if (!operator_ends(l)) return OPERAND_TYPE;
        if (
          comment_start(l) ? !skip_after_slash(l) : separated && !right_space(l)
        )
          return NO_TYPE;
        return depth ? skip_specified_type(l, depth - 1, NO_SPECIFIER, false)
                     : NO_TYPE;
      case '-':
        if (!skip_arrow(l)) return OPERAND_TYPE;
        return depth ? skip_type(l, depth - 1) : NO_TYPE;
      default:
        if (!word_start(l->lookahead)) return PLAIN_TYPE;
        if (!read_keyword(l, word)) return OPERAND_TYPE;
        if (!strcmp(word, "of") && !layout.newline) return COUNT_TYPE;
        if (
          !skip_effect(l, word, depth) ||
          !skip_gap(l) ||
          !skip_function_arrow(l, depth)
        )
          return OPERAND_TYPE;
        return depth ? skip_type(l, depth - 1) : NO_TYPE;
    }
  }
}

static TypeEnd
finish_name(TSLexer *l, const char *word, unsigned depth, bool separated) {
  bool placeholder = !strcmp(word, "_");
  return placeholder || type_name(word)
    ? finish_type(l, depth, !placeholder, separated)
    : NO_TYPE;
}

static bool skip_integer(TSLexer *l) {
  if (!decimal(l->lookahead)) return false;
  const char *exponent = take(l, '0') && take(l, 'x') ? "Pp" : "Ee";
  while (word_continuation(l->lookahead)) {
    if (one_of(l->lookahead, exponent)) return false;
    advance(l);
  }
  return true;
}

static TypeEnd skip_constraint(TSLexer *l, unsigned depth, bool attached) {
  Layout gap = skip_layout(l, false);
  if (gap.slash || gap.incomplete) return NO_TYPE;
  if (take(l, '~'))
    return (gap.separated || !attached) && skip_type_name(l)
      ? finish_type(l, depth, true, false)
      : NO_TYPE;
  if (take(l, '-') || decimal(l->lookahead))
    return skip_integer(l) ? finish_type(l, depth, false, false) : NO_TYPE;
  if (take(l, '('))
    return skip_tuple_type(l, depth) ? finish_type(l, depth, false, false)
                                     : NO_TYPE;
  if (take(l, '['))
    return skip_bracket_type(l, depth) ? finish_type(l, depth, false, false)
                                       : NO_TYPE;
  Keyword word;
  return skip_name(l, word) ? finish_name(l, word, depth, false) : NO_TYPE;
}

static TypeEnd
finish_word(TSLexer *l, const char *word, unsigned depth, bool separated) {
  return IN_LIST(word, type_operators) ? skip_constraint(l, depth, !separated)
                                       : finish_name(l, word, depth, separated);
}

static TypeEnd
skip_specified_type(TSLexer *l, unsigned depth, unsigned first, bool attached) {
  for (;;) {
    Layout gap = skip_layout(l, false);
    if (gap.slash || gap.incomplete) return NO_TYPE;
    attached &= !gap.separated;
    if (take(l, '@')) {
      gap = read_attribute(l, depth, TYPE, NULL, NULL);
      if (gap.incomplete) return NO_TYPE;
      attached = !gap.separated;
      continue;
    }
    if (!name_start(l->lookahead)) return skip_constraint(l, depth, attached);
    Keyword word;
    if (!skip_name(l, word)) return NO_TYPE;
    while (first < NO_SPECIFIER && strcmp(word, ordered_specifiers[first]))
      ++first;
    if (first == NO_SPECIFIER) return finish_word(l, word, depth, false);
    if (++first == NO_SPECIFIER && !nonsending_detail(l)) return NO_TYPE;
    attached = true;
  }
}

static TypeEnd skip_type(TSLexer *l, unsigned depth) {
  return skip_specified_type(l, depth, ANY_SPECIFIER, false);
}

static TypeEnd skip_tuple_element(TSLexer *l, unsigned depth) {
  static const char *const keywords[] = {"inout", "nonisolated", "sending"};
  static const char *const contextual[] =
    {"__owned", "__shared", "_const", "borrowing", "consuming", "isolated"};
  bool attached = false;
  for (bool labeled = false;; labeled = true) {
    if (!skip_gap(l)) return NO_TYPE;
    if (!name_start(l->lookahead))
      return skip_specified_type(l, depth, ANY_SPECIFIER, attached);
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
    attached = !layout.separated;
    if (!strcmp(word, "repeat"))
      return skip_specified_type(l, depth, AFTER_REPEAT, attached);
    int32_t c = l->lookahead;
    bool named = name_start(c);
    if (IN_LIST(word, keywords) || (IN_LIST(word, contextual) && type_start(c)))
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
    if (skip_tuple_element(l, depth) != PLAIN_TYPE) return false;
  } while (take(l, ','));
  return take(l, ')');
}

static bool skip_bracket_type(TSLexer *l, unsigned depth) {
  if (!depth--) return false;
  TypeEnd end = skip_type(l, depth);
  if (end == COUNT_TYPE) end = skip_type(l, depth);
  else if (end == KEY_TYPE || (end == PLAIN_TYPE && take(l, ':')))
    end = skip_type(l, depth);
  return end == PLAIN_TYPE && take(l, ']');
}

static bool generic_arguments_follow(
  const Scanner *s,
  TSLexer *l,
  const bool *valid,
  bool left_space,
  bool after_slash,
  bool negative
) {
  bool newline, infix = left_space == (after_slash || right_space(l));
  if (!only_logical_operators(s))
    return skip_generic_arguments(l, MAX_TYPE_DEPTH, after_slash) &&
      follows_specialization(l, &newline, true);
  bool term = after_term(s, valid) && !(next_operand(s) & GROUPED);
  ArgumentList list = read_argument_list(l, after_slash, negative);
  if (!list.closed) return false;
  bool brackets = !infix && !list.separated;
  bool follows = follows_specialization(l, &newline, term || brackets);
  if (follows && list.types) return true;
  bool ends = term && newline && !list.newline && infix && !list.separated;
  return (follows || ends) &&
    list.operands &&
    !(list.comma && (term || valid[LINE_BREAK]));
}

static bool initial_accessor(const char *word) {
  static const char *const names[] = {"didSet", "init", "willSet"};
  return IN_LIST(word, names);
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
  return !layout.newline &&
    (one_of(c, "([.:") || (op_head(c) && !skip_arrow(l)));
}

enum BraceKind { BODY_BRACE, ACCESSOR_BRACE, CLOSURE_BRACE };

static enum BraceKind brace_kind(TSLexer *source) {
  NameInput input;
  TSLexer *l = name_input(&input, source);
  advance(l);
  Layout layout = read_layout(l, false, true);
  if (layout.incomplete) return BODY_BRACE;
  if (!layout.slash) {
    bool attributed = l->lookahead == '@';
    Keyword word;
    if (skip_attributes(l, DECLARATION) && read_keyword(l, word)) {
      if (initial_accessor(word)) return ACCESSOR_BRACE;
      if (!attributed && !strcmp(word, "case")) return BODY_BRACE;
    }
  }
  return !layout.newline && closure_continues(l) ? CLOSURE_BRACE : BODY_BRACE;
}

static bool key_path_separator_follows(TSLexer *source, bool expect_member) {
  NameInput input;
  TSLexer *l = name_input(&input, source);
  bool specialized = false;
  for (;;) {
    Layout layout = skip_layout(l, false);
    if (layout.incomplete || layout.slash) return false;
    int32_t first = l->lookahead;
    if (expect_member) {
      Keyword word;
      if (decimal(first)) skip_word(l);
      else if (!skip_name(l, word)) return false;
      expect_member = false;
    } else if (take(l, '.')) {
      if (l->lookahead == '[') return true;
      if (l->lookahead == '.' || op_tail(l->lookahead))
        return !specialized && (l->lookahead == '.' || !operator_ends(l));
      expect_member = true;
    } else if (take(l, ':')) {
      if (!take(l, ':')) return false;
      expect_member = true;
    } else if (take(l, '<')) {
      if (!skip_generic_arguments(l, MAX_TYPE_DEPTH, false)) return false;
      specialized = true;
      continue;
    } else if (!layout.newline && one_of(first, "([")) {
      advance(l);
      if (!skip_group(l, MAX_TYPE_DEPTH, closing_bracket(first))) return false;
    } else if (first == '{') {
      if (brace_kind(l) != CLOSURE_BRACE) return false;
    } else if (
      (layout.separated && !layout.bound) || (!take(l, '?') && !take(l, '!'))
    )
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

static bool
closure_signature_follows(TSLexer *source, bool *accessor, bool unevaluated) {
  NameInput input;
  TSLexer *l = name_input(&input, source);
  if (!skip_gap(l)) return false;
  Keyword word;
  bool prefixed = l->lookahead == '@', first = true;
  if (!skip_attributes(l, CLOSURE)) return false;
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
  return skip_arrow(l) &&
    (!unevaluated || skip_type(l, MAX_TYPE_DEPTH) != NO_TYPE);
}

static bool nonsending_operand(TSLexer *l) {
  if (!nonsending_detail(l)) return false;
  Layout gap = skip_layout(l, false);
  if (gap.slash || gap.incomplete) return false;
  bool type = gap.newline && l->lookahead == '@'
    ? attributed_type(l)
    : skip_specified_type(l, MAX_TYPE_DEPTH, NO_SPECIFIER, !gap.separated);
  return type && emit(l, BEFORE_TYPE_OPERAND);
}

static bool function_type_operand(const Scanner *s, TSLexer *l) {
  bool term = unevaluated(s);
  Sequence type = {0};
  advance(l);
  bool closed = term ? check_group(l, MAX_TYPE_DEPTH, ')', true, &type)
                     : skip_group(l, MAX_TYPE_DEPTH, ')');
  if (!closed || !skip_gap(l)) return false;
  bool effects = l->lookahead != '-';
  if (!skip_function_arrow(l, MAX_TYPE_DEPTH)) return false;
  if (term) {
    Extent extent = outside_heads(s) ? IN_BRACKETS : IN_HEAD;
    Infix right =
      next_infix(l, MAX_TYPE_DEPTH, false, (Layout){0}, extent, &type);
    if (right >= UNRESOLVED || (type.untyped && !effects)) return false;
    if (
      type.member_line && right == SEQUENCE_END && !one_of(l->lookahead, ";}")
    )
      return false;
    if (type.invalid && only_logical_operators(s)) return false;
  }
  return emit(l, BEFORE_TYPE_OPERAND);
}

static bool word_prefix(
  const Scanner *s,
  TSLexer *l,
  const bool *valid,
  bool known_names,
  bool branch
) {
  Keyword word;
  bool initial = l->lookahead >= 128;
  if (!read_keyword(l, word))
    return valid[SUPPLEMENTARY_WORD] && supplementary_word(l, initial);
  if (valid[BEFORE_ISOLATION] && !strcmp(word, "nonisolated")) {
    if (!valid[INHERITANCE_SPECIFIERS] && !valid[BEFORE_CONST_TYPE])
      return emit(l, BEFORE_ISOLATION);
    if (l->lookahead != '(') {
      Layout layout = skip_layout(l, false);
      return !layout.slash &&
        (layout.newline || l->lookahead != '(') &&
        emit(l, BEFORE_ISOLATION);
    }
  }
  if (valid[BEFORE_TYPE_OPERAND]) {
    if (!strcmp(word, "any")) return existential_operand(l);
    if (!strcmp(word, "inout"))
      return specifier_type_follows(l, skip_layout(l, false)) &&
        emit(l, BEFORE_TYPE_OPERAND);
    if (!strcmp(word, "nonisolated") && !valid[DECLARATION_AT])
      return nonsending_operand(l);
  }
  if (
    valid[PARAMETER_SPECIFIERS] ||
    valid[RESULT_SPECIFIERS] ||
    valid[INHERITANCE_SPECIFIERS] ||
    (valid[BEFORE_TYPE_MODIFIER] && valid[BEFORE_UNEVALUATED] && unevaluated(s))
  ) {
    unsigned first = type_specifier(word);
    if (first) return scan_type_specifiers(s, l, valid, first);
  }
  if (valid[BEFORE_CONST_TYPE] && !strcmp(word, "_const")) {
    return specifier_type_follows(l, skip_layout(l, false)) &&
      emit(l, BEFORE_CONST_TYPE);
  }
  if (branch && (!strcmp(word, "if") || !strcmp(word, "switch")))
    return emit(l, BEFORE_UNEVALUATED);
  if (valid[AMBIGUOUS_UNSAFE] && !strcmp(word, "unsafe"))
    return unsafe_prefix(l, valid);
  if (valid[BEFORE_TYPE_MODIFIER] && !strcmp(word, "nonisolated"))
    return read_type_specifiers(l, TYPE_NONSENDING) &&
      emit(l, BEFORE_TYPE_MODIFIER);
  if (valid[KEYWORD_LABEL]) return keyword_label(l, word);
  return !known_names && modifier_list(l, valid, word);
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

static bool builtin_arguments_follow(TSLexer *l, enum Token pound) {
  return skip_gap(l) &&
    take(l, '(') &&
    (pound != SELECTOR_POUND || selector_follows(l));
}

static bool initial_accessor_follows(TSLexer *l) {
  Keyword word;
  return take(l, '{') &&
    skip_gap(l) &&
    skip_attributes(l, DECLARATION) &&
    read_keyword(l, word) &&
    initial_accessor(word);
}

static bool in_expression(const bool *valid) {
  return valid[POSTFIX_OPERATOR] ||
    valid[KEY_PATH_DOT] ||
    valid[BEFORE_TRAILING_CLOSURE];
}

static bool operator_continues(
  const Scanner *s,
  TSLexer *l,
  const bool *valid,
  int32_t first,
  bool member,
  bool operand,
  bool bound
) {
  if (first == '<' && valid[SPECIALIZE] && !in_expression(valid)) return true;
  if (first == '<' && !op_tail(l->lookahead)) {
    bool right = right_space(l);
    return (generic_arguments_follow(s, l, valid, true, false, false) &&
             valid[SPECIALIZE]) ||
      right;
  }
  if (member) {
    bool right = comment_start(l) || operator_space(l->lookahead);
    return (valid[PATH_DOT] && bound != right) ||
      valid[MEMBER_DOT] ||
      valid[KEY_PATH_ROOT_DOT] ||
      valid[STRING_OPEN] ||
      valid[TYPE_QUESTION];
  }
  if (first == '-' && take(l, '>') && operator_ends(l)) return true;
  return (operand || one_of(first, "&=")) &&
    (bound || continues_operator(l, first));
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
  if (!skip_gap(l) || !skip_attributes(l, DECLARATION)) return false;
  if (take(l, '#')) {
    if (!read_pound_name(l, word) || strcmp(word, "if")) return false;
    skip_condition(l);
    if (block_kind(l, false) != ATTRIBUTE_BLOCK) return false;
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

static bool after_key_path(const bool *valid) {
  return valid[BEFORE_TRAILING_CLOSURE] && !valid[BEFORE_SIGNATURE];
}

static bool
scan_brace(Scanner *s, TSLexer *l, const bool *valid, bool starts_line) {
  if (valid[ACCESSOR_OPEN]) return property_open(l);
  if (valid[BEFORE_MACRO_CLOSURE]) return emit(l, BEFORE_MACRO_CLOSURE);
  bool key_path = after_key_path(valid);
  if (valid[BEFORE_CONTROL_BODY] || key_path) {
    enum Token closure = valid[BEFORE_CALL_CLOSURE] ? BEFORE_CALL_CLOSURE
                                                    : BEFORE_TRAILING_CLOSURE;
    bool trailing =
      ((next_operand(s) & GROUPED) && outside_heads(s) && !key_path) ||
      brace_kind(l) == CLOSURE_BRACE;
    trailing &= !starts_line || !s->operand_count || valid[BEFORE_CALL_CLOSURE];
    if (trailing && valid[closure]) return emit(l, closure);
    if (valid[BEFORE_CONTROL_BODY]) return end_head(s, l);
    return valid[BEFORE_INITIALIZED] && emit(l, BEFORE_INITIALIZED);
  }
  advance(l);
  bool closure = valid[BEFORE_SIGNATURE];
  bool accessor = false;
  bool signature = closure_signature_follows(l, &accessor, unevaluated(s));
  bool after_unsafe = valid[STRING_OPEN] && in_expression(valid);
  accessor &= !after_unsafe;
  if (valid[BEFORE_INITIALIZED] && (!closure || accessor))
    return emit(l, BEFORE_INITIALIZED);
  if (accessor && in_expression(valid)) return emit(l, UNEXPECTED);
  return closure && signature && emit(l, BEFORE_SIGNATURE);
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
    valid[CONDITION_INFIX] ||
    valid[BEFORE_IF];
  bool specifier = valid[TYPE_QUESTION] && valid[CONVENTION_AT];
  bool name = valid[ATTRIBUTE_END] || valid[SUPPLEMENTARY_WORD];
  bool count = (valid[TYPE_QUESTION] && !name) || valid[INTEGER_OF];
  bool decides = valid[LINE_BREAK] ||
    operand ||
    s->operand_count ||
    valid[INFIX_OPERATOR] ||
    valid[BEFORE_INITIALIZED] ||
    valid[OWNERSHIP_OPERAND] ||
    valid[BEFORE_BODY] ||
    valid[BEFORE_NAME] ||
    valid[BEFORE_DECLARATION] ||
    valid[BEFORE_WHILE];
  if (!decides) {
    bool separator =
      count && !read_layout(l, false, true).newline && take_word(l, "of");
    return emit(l, separator ? LINE_BREAK : CONTINUATION);
  }
  enum Token end = valid[LINE_BREAK] ? LINE_BREAK : CONTINUATION;
  Layout layout = skip_layout(l, false);
  if (layout.incomplete) return emit(l, end);
  int32_t first = layout.slash ? '/' : l->lookahead;
  bool grouped = !recovery && s->operand_count && !valid[LINE_BREAK];
  LineStart start = {0};
  bool in_modifiers = valid[BEFORE_DECLARATION] && !valid[LINE_BREAK];
  bool closure = valid[BEFORE_SIGNATURE] && !valid[STRING_OPEN];
  bool accessor = false, infix = false;
  if (first == '{') {
    if (valid[BEFORE_CONTROL_BODY] && !recovery && !outside_heads(s))
      return scan_brace(s, l, valid, true);
    if (after_key_path(valid)) {
      enum BraceKind kind = brace_kind(l);
      closure = kind == CLOSURE_BRACE;
      accessor = kind == ACCESSOR_BRACE;
    } else accessor = initial_accessor_follows(l);
  } else if (first == '.' || op_head(first)) {
    if (!layout.slash) advance(l);
    start.member = first == '.' && l->lookahead != '.' && operator_ends(l);
    infix = operator_continues(
      s,
      l,
      valid,
      first,
      start.member,
      operand || valid[INFIX_OPERATOR],
      layout.bound
    );
  } else {
    enum ModifierContext context = in_modifiers ? IN_MODIFIERS
      : known_names                             ? MODIFIER_NAMES
                                                : CHECK_MODIFIERS;
    start = line_start(l, context);
  }
  const char *word = start.word;
  if (!recovery && valid[LINE_BREAK] && valid[STRING_OPEN] && !operand) {
    bool statement = first == '@'
      ? !attributed_type(l)
      : start.statement || (valid[BEFORE_YIELD] && !strcmp(word, "yield"));
    return emit(l, statement ? LINE_BREAK : CONTINUATION);
  }
  if (grouped && (operand || !unevaluated(s))) {
    bool trailing = valid[BEFORE_CALL_CLOSURE] || valid[BEFORE_MACRO_CLOSURE];
    if (start.member || (first == '{' && !trailing)) return emit(l, UNEXPECTED);
  }
  if (first == '.' || op_head(first))
    return emit(l, infix ? CONTINUATION : end);
  if (!recovery) {
    if (specifier && (first == '(' || first == '[' || first == '@'))
      return emit(l, CONTINUATION);
    if (valid[BEFORE_IF] && start.member) return emit(l, BEFORE_IF);
    if (first == '{') {
      if (
        valid[ACCESSOR_OPEN] ||
        valid[BEFORE_CONTROL_BODY] ||
        valid[BEFORE_MACRO_CLOSURE] ||
        (accessor ? valid[BEFORE_INITIALIZED] : closure)
      )
        return emit(l, CONTINUATION);
      return emit(l, valid[BEFORE_BODY] ? BEFORE_BODY : end);
    }
    if (valid[THROWS_OPEN] && first == '(') return emit(l, CONTINUATION);
    if (operand && (first == '(' || first == '[')) return emit(l, LINE_BREAK);
    if (valid[OWNERSHIP_OPERAND] && first == '$') return emit(l, LINE_BREAK);
    if (start.name) {
      if (specifier && (type_name(word) || !strcmp(word, "_")))
        return emit(l, CONTINUATION);
      if (count && !strcmp(word, "of")) return emit(l, LINE_BREAK);
      if (valid[OWNERSHIP_OPERAND] && ownership_operand(word))
        return emit(l, LINE_BREAK);
      bool declaration = in_modifiers
        ? declaration_keyword(word)
        : !strcmp(word, "let") || !strcmp(word, "operator");
      if (valid[BEFORE_DECLARATION] && declaration)
        return emit(l, BEFORE_DECLARATION);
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
  if (valid[OPERATOR_NAME] && !recovering(valid)) token = OPERATOR_NAME;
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
  if (valid[PATH_DOT] && !valid[MEMBER_DOT])
    return left_space == right && emit(l, PATH_DOT);
  if (!separated) {
    if (valid[DECIMAL_POINT] && decimal(l->lookahead))
      return emit(l, DECIMAL_POINT);
  }
  bool root = valid[KEY_PATH_ROOT_DOT] && !recovering(valid);
  if (left_space && !root && fraction_follows(l)) return false;
  return (valid[MEMBER_DOT] || valid[KEY_PATH_ROOT_DOT]) &&
    (left_space || !right) &&
    emit(l, member_dot(l, valid, false));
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
  bool recovery = recovering(valid);
  bool after_operand = valid[INFIX_OPERATOR] || valid[POSTFIX_OPERATOR];
  if (
    first == '.' &&
    l->lookahead == '.' &&
    valid[KEY_PATH_DOT] &&
    !recovery &&
    (left_space || !only_logical_operators(s))
  )
    return finish(l, KEY_PATH_DOT);
  if (
    first == '.' &&
    l->lookahead != '.' &&
    (!op_tail(l->lookahead) ||
      (one_of(l->lookahead, "?!") && valid[MEMBER_DOT] && !after_operand))
  )
    return scan_dot(l, valid, left_space, separated);
  if (
    first == '<' &&
    valid[SPECIALIZE] &&
    (!after_operand || !in_expression(valid))
  ) {
    l->mark_end(l);
    if (in_expression(valid) && !ends_key_path(s, valid)) {
      bool empty = l->lookahead == '>';
      if (
        empty ||
        !generic_arguments_follow(s, l, valid, left_space, false, false)
      )
        return false;
    }
    return emit(l, SPECIALIZE);
  }
  bool question = first == '?';
  bool name = !recovery &&
    (valid[OPERATOR_NAME] || valid[PREFIX_NAME] || valid[POSTFIX_NAME]);
  bool mark = !left_space && (question || first == '!');
  if (mark && name && !valid[REGEX_OPEN] && !valid[RAW_PROJECTION_OPEN]) {
    if (question || valid[POSTFIX_NAME]) return false;
    return finish(l, valid[OPERATOR_NAME] ? OPERATOR_NAME : PREFIX_NAME);
  }
  if (mark && !name) {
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
  bool negative = first == '<' && last == '-' && length == 2;
  if (
    !undecided &&
    after_operand &&
    negative &&
    decimal(l->lookahead) &&
    valid[SPECIALIZE] &&
    only_logical_operators(s)
  )
    return emit(
      l,
      generic_arguments_follow(s, l, valid, left_space, false, true)
        ? SPECIALIZE
        : UNEXPECTED
    );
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
    if (!valid[FUNCTION_ARROW])
      return !recovery &&
        valid[INFIX_OPERATOR] &&
        !valid[TYPE_AMPERSAND] &&
        !valid[TYPE_QUESTION] &&
        unevaluated(s) &&
        sequence_folds(s, l, valid, EXPRESSION_ARROW, (Layout){0}) &&
        emit(l, INFIX_OPERATOR);
    return (skip_layout(l, false).newline || !take_word(l, "await")) &&
      emit(l, FUNCTION_ARROW);
  }
  bool single = length == 1;
  bool reserved = single && (first == '=' || first == '.' || question);
  if (valid[PLATFORM_OPERATOR] && !recovery) {
    return !reserved &&
      !(single && first == '*') &&
      (comment || right_space(l)) &&
      emit(l, PLATFORM_OPERATOR);
  }
  if (name) {
    if (valid[OPERATOR_NAME] && (!reserved || valid[STRING_OPEN]))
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
  }
  bool before_dot = l->lookahead == '.';
  bool equal = single && first == '=';
  bool starts = left_space || !(separated || after_operand || equal);
  bool right = comment || right_space(l) || (before_dot && !starts);
  bool logical = length == 2 &&
    first == last &&
    (first == '&' || first == '|') &&
    left_space == right;
  if (valid[CONDITION_INFIX] && !recovery) {
    if (!logical) return false;
    Layout gap = skip_layout(l, comment);
    if (valid[CONDITION_END] && gap.newline) return false;
    if (
      s->operand_count && s->operands[s->operand_count - 1] != CONDITION_START
    )
      pop_operand(s);
    bool folds =
      !unevaluated(s) || sequence_folds(s, l, valid, LOGICAL_AND, gap);
    return emit(l, folds ? CONDITION_INFIX : UNEXPECTED);
  }
  bool comparison =
    single ? first == '<' : length == 2 && first == '>' && last == '=';
  if (valid[CONDITION_PREFIX] && !valid[PREFIX_OPERATOR]) {
    if (!starts || !skip_unspaced_gap(l)) return emit(l, UNEXPECTED);
    take_marks(l);
    bool matches = !decimal(l->lookahead) ? single && first == '!' && !right
      : valid[STRING_OPEN]                ? single && one_of(first, "+-")
                                          : comparison;
    return matches && emit(l, CONDITION_PREFIX);
  }
  if (
    !recovery &&
    valid[CONDITION_PREFIX] &&
    s->operand_count &&
    comparison &&
    starts &&
    decimal(l->lookahead)
  )
    return emit(l, version_argument(l) ? CONDITION_PREFIX : PREFIX_OPERATOR);
  if (
    single &&
    first == '<' &&
    after_operand &&
    generic_arguments_follow(s, l, valid, left_space, comment, false) &&
    valid[SPECIALIZE]
  )
    return emit(l, SPECIALIZE);
  if (equal) {
    bool folds = !valid[INFIX_OPERATOR] ||
      sequence_folds(s, l, valid, ASSIGNMENT, (Layout){0});
    return (left_space != right || !folds) && emit(l, UNEXPECTED);
  }
  if (single && first == '.' && comment) {
    if (recovery) return false;
    enum Token dot = valid[MEMBER_DOT] || valid[KEY_PATH_ROOT_DOT]
      ? member_dot(l, valid, true)
      : PATH_DOT;
    return valid[dot] && (left_space || valid[STRING_OPEN]) && emit(l, dot);
  }
  if (single && first == '&' && valid[TYPE_AMPERSAND])
    return (right || !left_space) && emit(l, TYPE_AMPERSAND);
  if (starts && before_dot && !touches_member(l)) return false;
  if (single && first == '&' && !right && starts)
    return valid[ADDRESS_OF] && emit(l, ADDRESS_OF);
  if (single && first == '?')
    return left_space &&
      valid[TERNARY_QUESTION] &&
      emit(
        l,
        sequence_folds(s, l, valid, TERNARY, (Layout){0}) ? TERNARY_QUESTION
                                                          : UNEXPECTED
      );
  if (
    valid[INFIX_OPERATOR] &&
    only_logical_operators(s) &&
    starts == right &&
    (!logical || !sequence_folds(s, l, valid, LOGICAL_AND, (Layout){0}))
  )
    return emit(l, UNEXPECTED);
  if (emit_operator(l, valid, starts, right)) return true;
  // The generated lexer can split a longer operator here.
  bool equality = first == '=' && last == '=' && length == 2;
  return !mark &&
    first != '>' &&
    !equality &&
    length > (first == '.' ? 3 : 1) &&
    !recovery &&
    emit(l, UNEXPECTED);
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

static bool label_follows(TSLexer *l) {
  Keyword word;
  return skip_gap(l) && read_keyword(l, word) && switch_label_keyword(word);
}

static bool location_boundary(TSLexer *l, bool cases, bool bare) {
  Layout layout = read_layout(l, false, true);
  if (layout.newline) return true;
  if (bare || layout.slash) return false;
  if (l->eof(l) || l->lookahead == '}') return true;
  Keyword word;
  if (take(l, '#'))
    return read_pound_name(l, word) &&
      (ends_branch(word) || (cases && !strcmp(word, "if")));
  if (!cases) return false;
  if (take(l, '@')) return skip_gap(l) && take_word(l, "unknown");
  return label_follows(l);
}

static bool declaration_follows(TSLexer *l) {
  Keyword word;
  Modifiers list = {0};
  return skip_attributes(l, DECLARATION) &&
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
  int32_t first = l->lookahead;
  if (first == ':')
    return keyword == AFTER_KEYWORD && take(l, ':') && take(l, ':');
  if (keyword == AFTER_TRANSFER && same_line && declaration_follows(l))
    return false;
  if (separated || !(first == '.' || op_head(first))) return true;
  return first == '.' && touches_member(l);
}

static bool constraint_start(TSLexer *l) {
  Keyword word;
  return l->lookahead == '~' ||
    (skip_name(l, word) && (!reserved(word) || !strcmp(word, "Any")));
}

static bool scan_annotation(TSLexer *l) {
  static const char *const prefixes[] =
    {"any", "async", "each", "inout", "repeat", "rethrows", "sending", "some"};
  bool complete = false, some = false, opaque = false, error = false;
  advance(l);
  for (unsigned depth = 0;;) {
    Layout gap = skip_layout(l, false);
    int32_t c = l->lookahead;
    if (gap.slash || gap.incomplete || l->eof(l)) return false;
    opaque |= some && type_start(c);
    if (!depth && complete && gap.newline && type_start(c)) return false;
    some = false;
    if (name_start(c)) {
      Keyword word;
      bool escaped;
      if (!read_name(l, word, &escaped)) return false;
      some = !escaped && !strcmp(word, "some");
      error = !strcmp(word, "throws");
      complete = !error && !IN_LIST(word, prefixes);
      continue;
    }
    if (decimal(c)) {
      skip_word(l);
      continue;
    }
    advance(l);
    if (error && c == '(') {
      if (!skip_group(l, MAX_TYPE_DEPTH, ')')) return false;
    } else if (one_of(c, "([<")) ++depth;
    else if (one_of(c, ")]>")) {
      if (!depth--) return false;
    } else if (c == '-') {
      if (!take(l, '>')) return false;
    } else if (c == '.') {
      if (take(l, '.')) {
        if (!take(l, '.')) return false;
        if (!depth)
          return opaque &&
            l->lookahead != '.' &&
            operator_ends(l) &&
            emit(l, BEFORE_VARIADIC);
      }
    } else if (!one_of(c, depth ? "?!&~@:," : "?!&~@:")) return false;
    complete = one_of(c, ")]>?!") && !error;
    error = false;
  }
}

static bool number_prefix(const Scanner *s, TSLexer *l, const bool *valid) {
  if (take(l, '0')) {
    if (valid[HEX_PREFIX] && take(l, 'x'))
      return digit_value(l->lookahead) < 16 && finish(l, HEX_PREFIX);
    if (valid[BINARY_PREFIX] && take(l, 'b'))
      return digit_value(l->lookahead) < 2 && finish(l, BINARY_PREFIX);
    if (valid[OCTAL_PREFIX] && take(l, 'o'))
      return digit_value(l->lookahead) < 8 && finish(l, OCTAL_PREFIX);
  }
  if (recovering(valid) || !s->operand_count || !valid[BEFORE_VERSION])
    return false;
  take_digits(l);
  return l->lookahead == '.' &&
    version_argument_ends(l) &&
    emit(l, BEFORE_VERSION);
}

static bool scan_if(TSLexer *l, const bool *valid) {
  bool attributes = valid[ATTRIBUTE_IF_KEYWORD], cases = valid[CASE_IF_KEYWORD];
  bool operand = valid[MACRO_POUND] && !valid[LINE_BREAK];
  if ((operand || valid[DIAGNOSTIC_POUND]) && !attributes && !cases)
    return false;
  l->mark_end(l);
  if (attributes && !valid[DIAGNOSTIC_POUND])
    return emit(l, ATTRIBUTE_IF_KEYWORD);
  skip_condition(l);
  enum BlockKind kind = block_kind(l, valid[STRING_OPEN]);
  if (attributes && kind == ATTRIBUTE_BLOCK)
    return emit(l, ATTRIBUTE_IF_KEYWORD);
  if (cases) return kind == CASE_BLOCK && emit(l, CASE_IF_KEYWORD);
  return !attributes && kind != CASE_BLOCK && emit(l, UNEXPECTED);
}

static bool scan_pound(TSLexer *l, const bool *valid) {
  if (valid[MACRO_POUND] || valid[DIAGNOSTIC_POUND]) l->mark_end(l);
  Keyword word;
  read_pound_name(l, word);
  if (!strcmp(word, "if")) return scan_if(l, valid);
  enum Token pound = pound_token(word);
  if (pound != MACRO_POUND && word_continuation(l->lookahead)) return false;
  if (
    (pound == BUILTIN_POUND ||
      pound == SELECTOR_POUND ||
      pound == OBJECT_PATH_POUND) &&
    !builtin_arguments_follow(l, pound)
  )
    return false;
  return pound != TOKEN_COUNT && valid[pound] && emit(l, pound);
}

static void look_past_comment(TSLexer *l, const bool *valid) {
  if (l->result_symbol == LINE_COMMENT_START) skip_line(l);
  if (!skip_gap(l)) return;
  if (valid[BEFORE_CONTROL_BODY] && l->lookahead == '{') brace_kind(l);
  else if (valid[BEFORE_IF] && take(l, '#')) conditional_member(l);
  else if (valid[BEFORE_NAME]) {
    Keyword word;
    skip_name(l, word);
  }
}

static bool end_term(Scanner *s, TSLexer *l, const bool *valid) {
  bool single_line = !(next_operand(s) & GROUPED);
  Layout layout = read_layout(l, false, single_line);
  int32_t c = l->lookahead;
  if (!layout.slash && !layout.incomplete) {
    bool line_end = single_line && layout.newline;
    bool continues = line_end &&
      (selects_name(l, valid) || (valid[BEFORE_ELSE] && else_follows(l)));
    bool ends = line_end ? !continues : l->eof(l) || one_of(c, ",)");
    if (!line_end && one_of(c, "&|") && !(next_operand(s) & WHOLE)) {
      advance(l);
      ends = take(l, c) && operator_ends(l);
    }
    if (ends) return emit(l, BEFORE_CONTROL_BODY);
  }
  return set_trivia(s, WITHIN_OPERAND) && emit(l, CONTINUATION);
}

// Column parity detects whether the lexer consumed ')' after #endif.
static Trivia before_interpolation_end(TSLexer *l) {
  return l->get_column(l) % 2 ? BEFORE_ODD_INTERPOLATION_END
                              : BEFORE_INTERPOLATION_END;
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
    if (valid[DIGITS_END] || valid[LOWER_P]) return number_part(l, valid);
    if (valid[LINE_END]) {
      if (l->eof(l) || eol(l->lookahead) || s->trivia == AFTER_NEWLINE)
        return emit(l, LINE_END);
      if (!valid[LINE_TEXT]) return false;
      do {
        if (take_scalar(l) < 0) return false;
      } while (!l->eof(l) && !eol(l->lookahead));
      return finish(l, LINE_TEXT);
    }
    if (valid[BLOCK_END]) return block_piece(l);
    if (valid[IDENTIFIER_TEXT]) return false;
    if (f && valid[STRING_RESUME]) {
      s->trivia = NO_TRIVIA;
      f->suspended = false;
      f->indent_only = false;
      return emit(l, STRING_RESUME);
    }
    if (valid[INACTIVE_CODE] && skip_branch(s)) return inactive_code(s, l);
    if (valid[SOURCE_START]) {
      if (take(l, '#') && take(l, '!')) return finish(l, SHEBANG_START);
      return emit(l, SOURCE_START);
    }
    if (valid[AFTER_KEYWORD] || valid[AFTER_CONTROL_KEYWORD]) {
      if (!operand_follows(l, AFTER_KEYWORD)) return false;
      bool control = valid[AFTER_CONTROL_KEYWORD] &&
        (!valid[AFTER_KEYWORD] || l->lookahead == '{');
      return control ? start_head(s, l) : emit(l, AFTER_KEYWORD);
    }
    if (valid[AFTER_TRANSFER])
      return operand_follows(l, AFTER_TRANSFER) && emit(l, AFTER_TRANSFER);
    if (valid[AFTER_LOCATION] || valid[AFTER_MEMBER_LOCATION]) {
      bool cases = valid[AFTER_LOCATION], bare = valid[SAME_LINE];
      if (!location_boundary(l, cases, bare))
        return emit(l, bare ? SAME_LINE : UNEXPECTED);
      return emit(l, cases ? AFTER_LOCATION : AFTER_MEMBER_LOCATION);
    }
    if (valid[AFTER_BINDING_COMMA])
      return emit(
        l,
        missing_binding_keyword(l) ? UNEXPECTED : AFTER_BINDING_COMMA
      );
  }
  Trivia pending = s->trivia;
  if (pending >= BEFORE_INTERPOLATION_END && !recovery)
    return pending != before_interpolation_end(l) && emit(l, UNEXPECTED);
  if (pending == NO_TRIVIA && after_term(s, valid))
    return end_term(s, l, valid);
  bool left_space = pending == AFTER_SPACE ||
    pending == AFTER_NEWLINE ||
    pending == WHOLE_OPERATOR;
  bool separated = pending == AFTER_SPACE;
  enum Token end = recovery ? CONDITION_END
    : valid[ENDIF_END]      ? ENDIF_END
    : valid[ELSE_END]       ? ELSE_END
    : valid[CONDITION_END]  ? CONDITION_END
                            : DIRECTIVE_END;
  bool at_end =
    valid[end] && (!recovery || s->operand_count) && pending != WITHIN_OPERAND;
  if (pending == AFTER_NEWLINE) {
    if (at_end) return directive_end(s, l, valid, end);
    s->trivia = needs_left_space(l->lookahead, valid) ? AFTER_SPACE : NO_TRIVIA;
    return scan_line(s, l, valid, false);
  }
  bool known_names = pending == BEFORE_MODIFIER_NAME;
  bool loose = pending == BEFORE_LOOSE_EQUAL;
  s->trivia = NO_TRIVIA;
  if (pending != NO_TRIVIA && !known_names && !loose) {
    bool within = pending == WITHIN_OPERAND &&
      (valid[BEFORE_CONTROL_BODY] || valid[MODULE_SEPARATOR]);
    if (
      !within && !needs_left_space(l->lookahead, valid) && valid[CONTINUATION]
    )
      return emit(l, CONTINUATION);
  }
  bool root = ends_key_path(s, valid);
  while (!l->eof(l) && space(l->lookahead)) {
    left_space = operator_space(l->lookahead);
    separated = true;
    if (eol(l->lookahead)) {
      if (root) return emit(l, BEFORE_UNEVALUATED);
      if (recovery) end_line_strings(s);
      if (at_end) return directive_end(s, l, valid, end);
      bool has_lf = take_newline(l);
      l->mark_end(l);
      if (loose)
        return scan_indentation(s, l, has_lf) &&
          set_trivia(s, pending) &&
          emit(l, CONTINUATION);
      bool spaced = needs_left_space(l->lookahead, valid);
      return scan_indentation(s, l, has_lf) &&
        (!spaced || set_trivia(s, AFTER_SPACE)) &&
        scan_line(s, l, valid, known_names);
    }
    l->advance(l, true);
  }
  bool ends_root = !one_of(l->lookahead, separated ? ".[/" : ".[/<?!") &&
    (l->lookahead != ':' || !valid[MODULE_SEPARATOR]);
  if (root && ends_root) return emit(l, BEFORE_UNEVALUATED);
  if (l->eof(l)) return at_end && directive_end(s, l, valid, end);
  l->mark_end(l);
  if (loose && l->lookahead != '/') {
    bool before_value = l->lookahead != '=' && !take_word(l, "operator");
    return before_value && emit(l, CONTINUATION);
  }
  if (at_end && end == ENDIF_END) {
    if (f && l->lookahead == ')')
      return directive_end(s, l, valid, end) &&
        set_trivia(s, before_interpolation_end(l));
    bool comment = take(l, '/') && comment_start(l);
    return comment ? scan_comment(s, l, valid) : finish(l, UNEXPECTED);
  }
  if (!recovery) {
    if (s->operand_count && !unevaluated(s) && take_marks(l)) {
      bool token = l->lookahead == '(' || word_continuation(l->lookahead);
      return token ? finish(l, CONTINUATION) : emit(l, UNEXPECTED);
    }
    if (valid[ATTRIBUTE_END]) {
      if (take(l, '#')) {
        Keyword word;
        if (read_pound_name(l, word) && ends_branch(word)) return false;
        return emit(l, ATTRIBUTE_END);
      }
      if (name_start(l->lookahead) || one_of(l->lookahead, "@[~"))
        return emit(l, ATTRIBUTE_END);
    }
    if (s->operand_count && valid[BEFORE_VERSION_LABEL] && l->lookahead == '_')
      return labeled_version(l) && emit(l, BEFORE_VERSION_LABEL);
    if (valid[BEFORE_COMPILER_BUILD] && one_of(l->lookahead, "#\""))
      return compiler_build(l) && emit(l, BEFORE_COMPILER_BUILD);
    if (valid[BEFORE_BIT_WIDTH] && l->lookahead != '/')
      return bit_width(l) && emit(l, BEFORE_BIT_WIDTH);
    unsigned operand = next_operand(s);
    if (
      valid[BEFORE_UNEVALUATED] &&
      !valid[CONDITION_PREFIX] &&
      operand == UNCHECKED &&
      l->lookahead == '('
    ) {
      s->operands[s->operand_count - 1] |= GROUPED | UNEVALUATED;
      return emit(l, BEFORE_UNEVALUATED);
    }
    if (starts_unevaluated_term(s, valid) && l->lookahead != '/') {
      bool grouped = (operand & WHOLE) && (operand & GROUPED);
      bool negated = grouped && take(l, '!');
      if (!grouped || l->lookahead != '(') return emit(l, BEFORE_UNEVALUATED);
      if (negated) return finish(l, CONDITION_PREFIX);
    }
    if (valid[BEFORE_SUBSCRIPT] && l->lookahead == '[')
      return !(valid[KEY_PATH_ROOT_DOT] &&
               key_path_separator_follows(l, false)) &&
        emit(l, BEFORE_SUBSCRIPT);
    if (valid[BEFORE_INLINE_ARRAY] && take(l, '['))
      return skip_type(l, MAX_TYPE_DEPTH) == COUNT_TYPE &&
        emit(l, BEFORE_INLINE_ARRAY);
    if (valid[ATTACHED_MINUS] && take(l, '-'))
      return decimal(l->lookahead) && finish(l, ATTACHED_MINUS);
    if (valid[BEFORE_VARIADIC] && l->lookahead == ':')
      return scan_annotation(l);
    if (valid[BEFORE_CONSTRAINT] && l->lookahead != '/')
      return constraint_start(l) && emit(l, BEFORE_CONSTRAINT);
    if (l->lookahead != '/' && same_line(valid)) {
      if (valid[SAME_LINE]) return emit(l, SAME_LINE);
      if (
        l->lookahead == '!'
          ? !left_space
          : !separated && pound_name_continuation(l->lookahead)
      )
        return false;
      return start_condition(s, l, valid, false);
    }
    if (valid[BEFORE_YIELD] && one_of(l->lookahead, "yt"))
      return yield_follows(l) && emit(l, BEFORE_YIELD);
    if (valid[YIELD_VALUE_START])
      return yield_value_start(s, l, valid, !left_space);
  }
  if (valid[MODULE_SEPARATOR] && take(l, ':')) {
    if (!take(l, ':')) return root && emit(l, BEFORE_UNEVALUATED);
    l->mark_end(l);
    return !skip_layout(l, false).newline && emit(l, MODULE_SEPARATOR);
  }
  if (l->lookahead == '@') {
    bool operand = valid[BEFORE_TYPE_OPERAND] && !valid[DIAGNOSTIC_POUND];
    l->mark_end(l);
    advance(l);
    if (!operand) {
      if (valid[ATTRIBUTE_AT]) return attribute_at(l, valid);
      l->mark_end(l);
    }
    bool unknown = skip_gap(l) && take_word(l, "unknown");
    if (unknown && (!operand || label_follows(l))) return false;
    if (operand) return emit(l, BEFORE_TYPE_OPERAND);
    return !valid[POUND] && emit(l, UNEXPECTED);
  }
  if (!recovery && l->lookahead == '(') {
    bool attached = valid[ATTACHED] && !valid[STRING_OPEN] && !separated;
    if (valid[BEFORE_PLATFORMS] && attached == valid[ATTACHED])
      return emit(l, platform_list(l, attached));
    if (attached) return emit(l, ATTACHED);
    if (valid[ATTRIBUTE_END]) return emit(l, ATTRIBUTE_END);
    if (valid[BEFORE_TYPE_OPERAND]) return function_type_operand(s, l);
    advance(l);
    if (valid[THROWS_OPEN]) return finish(l, THROWS_OPEN);
    l->mark_end(l);
    return argument_labels_follow(l) &&
      valid[NAMES_OPEN] &&
      emit(l, NAMES_OPEN);
  }
  if (l->lookahead == '{') return !recovery && scan_brace(s, l, valid, false);
  if (
    valid[OWNERSHIP_OPERAND] && !valid[STRING_OPEN] && name_start(l->lookahead)
  )
    return operand_start(s, l, valid);
  bool before_else = !recovery &&
    (valid[BEFORE_CONTROL_BODY] || valid[BEFORE_ELSE]) &&
    l->lookahead == 'e';
  bool label =
    !recovery && valid[BEFORE_CLOSURE_LABEL] && name_start(l->lookahead);
  if (
    before_else || label || (valid[CONDITIONAL_CAST] && l->lookahead == 'a')
  ) {
    Keyword word;
    if (!skip_name(l, word)) return false;
    if (cast(l, word)) return true;
    if (label && labels_closure(l, word)) return emit(l, BEFORE_CLOSURE_LABEL);
    return before_else && scan_else(s, l, valid, word);
  }
  bool branch = valid[BEFORE_UNEVALUATED] &&
    valid[STRING_OPEN] &&
    !valid[DIAGNOSTIC_POUND] &&
    unevaluated(s);
  if (
    !recovery &&
    ((branch && one_of(l->lookahead, "is")) ||
      ((valid[UNSAFE_PREFIX] ||
         (s->operand_count && valid[AMBIGUOUS_UNSAFE])) &&
        l->lookahead == 'u') ||
      (valid[BEFORE_TYPE_OPERAND] && one_of(l->lookahead, "ain")) ||
      valid[BEFORE_MODIFIERS] ||
      valid[BEFORE_TYPE_MODIFIER] ||
      valid[BEFORE_ISOLATION] ||
      (valid[BEFORE_CONST_TYPE] && l->lookahead == '_') ||
      valid[KEYWORD_LABEL]) &&
    word_start(l->lookahead)
  )
    return word_prefix(s, l, valid, known_names, branch);
  if (!recovery && valid[TRY_MEMBER] && l->lookahead == 't') {
    if (!take_word(l, "try")) return false;
    l->mark_end(l);
    return one_of(l->lookahead, "!?") && emit(l, TRY_MEMBER);
  }
  if (l->lookahead == 'o' && valid[INTEGER_OF] && separated)
    return take_word(l, "of") && finish(l, INTEGER_OF);
  if (
    decimal(l->lookahead) &&
    (valid[BINARY_PREFIX] ||
      valid[OCTAL_PREFIX] ||
      valid[HEX_PREFIX] ||
      valid[BEFORE_VERSION])
  )
    return number_prefix(s, l, valid);
  if (
    !recovery &&
    valid[SUPPLEMENTARY_WORD] &&
    word_start(l->lookahead) &&
    l->lookahead != '$'
  ) {
    if (l->lookahead != 'o') return supplementary_word(l, true);
    if (!take_word(l, "operator")) return supplementary_word(l, false);
    return skip_gap(l) &&
      take(l, '=') &&
      operator_ends(l) &&
      set_trivia(s, BEFORE_LOOSE_EQUAL) &&
      emit(l, CONTINUATION);
  }
  if (!recovery && take(l, '}')) {
    Keyword word;
    if (skip_gap(l) && skip_name(l, word)) labels_closure(l, word);
    return false;
  }
  if (!valid[RAW_IDENTIFIER_OPEN] && word_start(l->lookahead)) {
    Keyword word;
    if (!read_keyword(l, word)) return false;
    if (!modifier(word)) labels_closure(l, word);
    else if (!valid[BEFORE_DECLARATION]) modifier_list(l, valid, word);
    return false;
  }
  if (
    (valid[RAW_IDENTIFIER_OPEN] ||
      valid[RAW_PROJECTION_OPEN] ||
      valid[QUOTED_KEYWORD_OPEN]) &&
    take(l, '`')
  )
    return raw_identifier(l, valid);
  uint32_t hashes = take(l, '#');
  if (hashes) l->mark_end(l);
  hashes += take_all_hashes(l);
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
      valid[ATTRIBUTE_IF_KEYWORD] ||
      valid[LINE_BREAK]) &&
    member_name(l)
  )
    return scan_pound(l, valid);
  if (hashes && first != '/')
    return !recovery && valid[POUND] && emit(l, POUND);
  if (first != '.' && !op_head(first)) return false;
  if (
    first == '>' &&
    !operator_position(valid) &&
    !valid[PREFIX_NAME] &&
    !valid[POSTFIX_NAME] &&
    !valid[CONDITION_PREFIX]
  )
    return false;
  advance(l);
  if (hashes) {
    l->mark_end(l);
    unsigned kind = valid[REGEX_OPEN] ? extended_regex(s, l, hashes) : 0;
    return kind && push(s, (Kind)kind, hashes) && emit(l, REGEX_OPEN);
  }
  if (first == '/' && comment_start(l)) {
    if (!scan_comment(s, l, valid)) return false;
    if (loose) return set_trivia(s, pending);
    if (
      !recovery &&
      (valid[BEFORE_NAME] ||
        valid[BEFORE_IF] ||
        valid[BEFORE_CONTROL_BODY] ||
        valid[BEFORE_MACRO_CLOSURE] ||
        valid[BEFORE_TRAILING_CLOSURE])
    )
      look_past_comment(l, valid);
    return true;
  }
  if (!recovery && (valid[IF_CONDITION] || valid[ELSEIF_CONDITION]))
    return start_condition(s, l, valid, true);
  if (!recovery && starts_unevaluated_term(s, valid))
    return emit(l, BEFORE_UNEVALUATED);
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
    bool stray =
      !valid[REGEX_SPECIAL_CONTROL] && space(l->lookahead) && !l->eof(l);
    matched = scan_regex(s, l, f, valid);
    if (!matched && stray) return emit(l, UNEXPECTED);
    if (!matched && !l->eof(l)) advance(l);
  }
  if (l->lookahead >= 0x80) advance(l);
  return matched;
}
