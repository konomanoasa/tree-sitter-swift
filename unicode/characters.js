import data from "./properties.json" with { type: "json" };
import { characterRanges } from "./ranges.js";

export const unicodeVersion = data.version;
export const whiteSpace = data.properties.White_Space;
export const patternWhiteSpace = data.properties.Pattern_White_Space;

const { Letter, Mark, Number: numbers } = data.properties;
const regexLetters = characterRanges(Letter);
export const regexReferenceName = new RegExp(
  `[${regexLetters}_][${regexLetters}${characterRanges(Mark)}${characterRanges(numbers)}_]*`,
  "u",
);
export const regexQuotedCharacter = new RegExp(
  String.raw`\\[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e${characterRanges(whiteSpace)}]`,
  "u",
);
