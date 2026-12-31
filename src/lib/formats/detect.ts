import type { InputFormatKind } from "./types";
import { isCurlCommand } from "@/lib/curl/parseCurl";

/** True when the first lines (at least two) all hold the same number of `delimiter`-separated values. */
function hasColumns(input: string, delimiter: string): boolean {
  const lines = input
    .slice(0, 20_000)
    .split("\n")
    .filter((line) => line.trim())
    .slice(0, 5);
  const counts = lines.map((line) => line.replace(/"(?:[^"]|"")*"/g, "").split(delimiter).length);
  return counts.length > 1 && counts[0] > 1 && counts.every((n) => n === counts[0]);
}

export function detectFormat(input: string): InputFormatKind {
  const trimmed = input.trim();
  if (!trimmed) return "json";

  if (isCurlCommand(trimmed)) return "curl";

  const first = trimmed[0];
  // YAML and TOML files often open with a comment.
  const firstLine = trimmed.replace(/^(?:#.*\n\s*)+/, "").split("\n", 1)[0].trim();

  // These open with "[" or '"' like JSON, so they are checked before the JSON rule.
  if (/^\[\[?[A-Za-z_][\w.-]*\]\]?$/.test(firstLine)) return "toml";
  if (/^"(?:[^"]|"")*"\s*[,;\t]/.test(firstLine)) return "csv";

  if (first === "{" || first === "[" || (first === '"' && trimmed.includes(":"))) {
    return "json";
  }

  if (firstLine.startsWith("<?xml") || firstLine.startsWith("<")) {
    return "xml";
  }

  if (hasColumns(input, "\t")) return "csv"; // cells copied from a spreadsheet

  if (firstLine === "---" || /^\w+\s*:\s*/.test(firstLine) || /^-(?:\s|$)/.test(firstLine)) {
    return "yaml";
  }

  if (hasColumns(input, ";")) return "csv"; // how Excel saves CSV where the comma is the decimal sign

  if (/^\[[\w.]+\]\s*$/.test(firstLine) || /^\w+\s*=\s*/.test(firstLine)) {
    return "toml";
  }

  if (/,/.test(firstLine) && !firstLine.includes('"') && !firstLine.includes("'")) {
    return "csv";
  }

  return "json";
}
