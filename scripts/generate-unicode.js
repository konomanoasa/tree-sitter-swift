import { readFileSync, writeFileSync } from "node:fs";
import { mergeRanges } from "../unicode/ranges.js";

const output = new URL("../unicode/properties.json", import.meta.url);
const version = "17.0.0";
const sources = [
  `https://www.unicode.org/Public/${version}/ucd/DerivedCoreProperties.txt`,
  `https://www.unicode.org/Public/${version}/ucd/PropList.txt`,
  `https://www.unicode.org/Public/${version}/ucd/UnicodeData.txt`,
  `https://www.unicode.org/Public/${version}/ucd/auxiliary/GraphemeBreakProperty.txt`,
  `https://www.unicode.org/Public/${version}/ucd/emoji/emoji-data.txt`,
  `https://www.unicode.org/Public/${version}/ucd/extracted/DerivedNumericType.txt`,
];

async function readUcd(source, version) {
  const response = await fetch(source, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${source} returned ${response.status}`);
  const text = await response.text();
  const name = source.split("/").at(-1).slice(0, -4);
  if (name === "UnicodeData") {
    const rows = text.trimEnd().split("\n");
    if (
      !rows[0].startsWith("0000;<control>;") ||
      !rows.at(-1)?.startsWith("10FFFD;<Plane 16 Private Use, Last>;") ||
      rows.some((row) => row.split(";").length !== 15)
    )
      throw new Error(`Invalid or incomplete UCD data from ${source}`);
    return text;
  }
  const header =
    name === "emoji-data" ? "# emoji-data.txt" : `# ${name}-${version}.txt`;
  if (
    !text.startsWith(header) ||
    !/#\s*EOF$/.test(text.trimEnd()) ||
    (name === "emoji-data" &&
      !text.includes(`# Version: ${version.slice(0, -2)}\n`))
  )
    throw new Error(`Invalid or incomplete UCD data from ${source}`);
  return text;
}

function propertyRanges(text, property) {
  const pattern = /^([0-9A-F]+)(?:\.\.([0-9A-F]+))?[ \t]*;[ \t]*([^#\r\n]+)/gm;
  const ranges = [];
  for (const [, lo, hi = lo, name] of text.matchAll(pattern)) {
    if (property.test(name.trim()))
      ranges.push([Number.parseInt(lo, 16), Number.parseInt(hi, 16)]);
  }
  if (!ranges.length) throw new Error(`Missing UCD property ${property}`);
  return mergeRanges(ranges);
}

function canonicalMappings(text) {
  const rows = [];
  for (const line of text.trimEnd().split("\n")) {
    const [point, , , order, , mapping] = line.split(";");
    const parts = mapping && !mapping.startsWith("<") ? mapping.split(" ") : [];
    if (parts.length > 2)
      throw new Error(`Unexpected canonical mapping for U+${point}`);
    if (Number(order) || parts.length)
      rows.push([
        Number.parseInt(point, 16),
        Number(order),
        ...parts.map((part) => Number.parseInt(part, 16)),
      ]);
  }
  return rows;
}

const check = process.argv[2] === "--check";
if (process.argv.length !== (check ? 3 : 2))
  throw new Error("Usage: node scripts/generate-unicode.js [--check]");

const [core, propList, unicodeData, graphemes, emoji, numbers] =
  await Promise.all(sources.map((source) => readUcd(source, version)));
const properties = {
  Alphabetic: propertyRanges(core, /^Alphabetic$/),
  Extended_Pictographic: propertyRanges(emoji, /^Extended_Pictographic$/),
  ...Object.fromEntries(
    [
      "Control",
      "Extend",
      "L",
      "LV",
      "LVT",
      "Prepend",
      "Regional_Indicator",
      "SpacingMark",
      "T",
      "V",
      "ZWJ",
    ].map((value) => [
      `Grapheme_Cluster_Break_${value}`,
      propertyRanges(graphemes, new RegExp(`^${value}$`)),
    ]),
  ),
  InCB_Consonant: propertyRanges(core, /^InCB;\s*Consonant$/),
  InCB_Extend: propertyRanges(core, /^InCB;\s*Extend$/),
  InCB_Linker: propertyRanges(core, /^InCB;\s*Linker$/),
  Numeric_Type: propertyRanges(numbers, /^(?:Decimal|Digit|Numeric)$/),
  Pattern_White_Space: propertyRanges(propList, /^Pattern_White_Space$/),
  White_Space: propertyRanges(propList, /^White_Space$/),
};
const data = {
  version,
  sources,
  properties,
  canonicalMappings: canonicalMappings(unicodeData),
};
const json = JSON.stringify(data, null, 2).replace(
  /\[\n +([0-9]+(?:,\n +[0-9]+)*)\n +\]/g,
  (_, row) => `[${row.replaceAll(/,\n +/g, ", ")}]`,
);
const generated = `${json}\n`;
if (check) {
  if (readFileSync(output, "utf8") !== generated)
    throw new Error(
      "unicode/properties.json is stale. Run npm run generate:unicode.",
    );
} else writeFileSync(output, generated);
