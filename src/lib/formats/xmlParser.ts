import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { FormatAdapter } from "./types";
import { inferCell } from "./csvParser";
import { toXml, type JsonValue } from "@/lib/json/core";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  // Numbers and booleans only when they print back identically, so "49.00" and "007" stay strings.
  parseTagValue: false,
  tagValueProcessor: (_name: string, value: string) => inferCell(value),
  trimValues: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  // Also reads character codes such as &#65;.
  htmlEntities: true,
});

/** The leading `<?xml …?>` declaration of `text` (after optional BOM/whitespace), or undefined. */
export function xmlDeclarationOf(text: string): string | undefined {
  return /^[﻿\s]*(<\?xml\s[^>]*?\?>)/.exec(text)?.[1];
}

export const xmlAdapter: FormatAdapter = {
  kind: "xml",
  parse(input: string): JsonValue {
    if (!input.includes("<")) throw new Error("No XML elements found");
    // The parser takes broken XML and guesses. A BOM or blank line at the top is fine; the validator thinks not.
    const start = input.search(/[^\uFEFF\s]/);
    const checked = XMLValidator.validate(input.slice(start));
    if (checked !== true) {
      const { msg, line, col } = checked.err;
      throw new Error(`${msg} (${input.slice(0, start).split("\n").length - 1 + line}:${col})`);
    }
    return parser.parse(input) as JsonValue;
  },
  stringify(data: JsonValue, options?: Parameters<FormatAdapter["stringify"]>[1]): string {
    const minify = options?.minify ?? false;
    const body = toXml(data, { indentation: options?.indentation, minify });
    return options?.xmlDeclaration ? options.xmlDeclaration + (minify ? "" : "\n") + body : body;
  },
};
