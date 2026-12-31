import TOML from "@iarna/toml";
import type { FormatAdapter } from "./types";
import type { JsonValue } from "@/lib/json/core";
import { exactOf, mapExactNumbers, markNumber, plainNumbers } from "@/lib/json/exactNumbers";

const tomlValueToJson = (obj: unknown): JsonValue => {
  if (obj === null || obj === undefined) return null;
  // @iarna/toml returns integers beyond 2^53 as BigInt.
  if (typeof obj === "bigint") return markNumber(String(obj));
  if (typeof obj !== "object") return obj as JsonValue;
  if (obj instanceof Date) return obj.toISOString() as unknown as JsonValue;
  if (Array.isArray(obj)) return obj.map(tomlValueToJson) as JsonValue;
  const result: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    result[k] = tomlValueToJson(v);
  }
  return result;
};

// @iarna/toml writes 460078 as 460_078 with no opt-out; strip the separators outside of strings.
const DIGIT_SEPARATORS = /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')|(?<![\w.])-?\d{1,3}(?:_\d{3})+(?!\w)/g;
const stripDigitSeparators = (toml: string) =>
  toml.replace(DIGIT_SEPARATORS, (m, str) => str ?? m.replaceAll("_", ""));

/**
 * TOML.stringify only takes real numbers, so digits it would change go in as i.7182818284 and are put
 * back afterwards. Integers go in as BigInt, which it prints in full.
 */
const STAND_IN = /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')|(?<![\w.])(\d+)\.7182818284(?!\d)/g;

function writeToml(data: JsonValue): string {
  const kept: string[] = [];
  const value = mapExactNumbers(data, (digits) =>
    /^-?[1-9]\d*$/.test(digits) ? BigInt(digits) : Number(`${kept.push(digits)}.7182818284`),
  );
  const obj = Array.isArray(value) ? { data: value } : (value as Record<string, unknown>);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out = stripDigitSeparators(TOML.stringify(obj as any));
  return kept.length ? out.replace(STAND_IN, (m, str, n) => str ?? kept[Number(n) - 1] ?? m) : out;
}

const parseToml = (input: string): JsonValue => tomlValueToJson(TOML.parse(input));

export const tomlAdapter: FormatAdapter = {
  kind: "toml",
  parse(input: string): JsonValue {
    return plainNumbers(parseToml(input));
  },
  parseExact: parseToml,
  stringify(data: JsonValue, options?: Parameters<FormatAdapter["stringify"]>[1]): string {
    let out = writeToml(exactOf(data));
    if (options?.minify) {
      out = out.replace(/\n{2,}/g, "\n").trim();
    }
    return out;
  },
};
