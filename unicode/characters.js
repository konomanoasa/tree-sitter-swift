import data from "./properties.json" with { type: "json" };
import { characterRanges } from "./ranges.js";

export const unicodeVersion = data.version;
export const combiningMarks = data.properties.Mark;
export const pictographs = data.properties.Extended_Pictographic;
export const regexExtensions = [
  [0x1160, 0x11ff],
  [0x200c, 0x200c],
  [0xd7b0, 0xd7fb],
  [0x1f3fb, 0x1f3ff],
  [0xe0020, 0xe007f],
];
export const regexCharacterTail = `[${characterRanges([...combiningMarks, ...regexExtensions])}]|\\u200d[${characterRanges(pictographs)}]?`;
export const identifierHeads = [
  [0x41, 0x5a],
  [0x5f, 0x5f],
  [0x61, 0x7a],
  [0xa8, 0xa8],
  [0xaa, 0xaa],
  [0xad, 0xad],
  [0xaf, 0xaf],
  [0xb2, 0xb5],
  [0xb7, 0xba],
  [0xbc, 0xbe],
  [0xc0, 0xd6],
  [0xd8, 0xf6],
  [0xf8, 0x2ff],
  [0x370, 0x167f],
  [0x1681, 0x180d],
  [0x180f, 0x1dbf],
  [0x1e00, 0x1fff],
  [0x200b, 0x200d],
  [0x202a, 0x202e],
  [0x203f, 0x2040],
  [0x2054, 0x2054],
  [0x2060, 0x206f],
  [0x2070, 0x20cf],
  [0x2100, 0x218f],
  [0x2460, 0x24ff],
  [0x2776, 0x2793],
  [0x2c00, 0x2dff],
  [0x2e80, 0x2fff],
  [0x3004, 0x3007],
  [0x3021, 0x302f],
  [0x3031, 0x303f],
  [0x3040, 0xd7ff],
  [0xf900, 0xfd3d],
  [0xfd40, 0xfdcf],
  [0xfdf0, 0xfe1f],
  [0xfe30, 0xfe44],
  [0xfe47, 0xfff8],
  ...Array.from({ length: 14 }, (_, i) => [
    (i + 1) * 0x10000,
    (i + 2) * 0x10000 - 3,
  ]),
];
export const identifierExtras = [
  [0x24, 0x24],
  [0x300, 0x36f],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
];
export const whiteSpace = data.properties.White_Space;
export const patternWhiteSpace = data.properties.Pattern_White_Space;

export const alphabetic = data.properties.Alphabetic;
export const nameNumbers = data.properties.Number;
const letters = characterRanges(alphabetic);
const suffixes = characterRanges([...combiningMarks, ...nameNumbers]);
export const regexReferenceName = `[_[[${letters}]--[${suffixes}]]][_${letters}${suffixes}]*`;
export const regexQuotedCharacter = new RegExp(
  String.raw`\\[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e${characterRanges(
    whiteSpace,
  )}]`,
  "u",
);
