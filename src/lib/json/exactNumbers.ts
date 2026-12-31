/**
 * Numbers a JavaScript double can't write back as typed: 1234567890123456789, 1.10, 1e3.
 *
 * An "exact" tree is an ordinary JsonValue in which each of those numbers is a marked string holding the
 * original digits (everything else, 42 included, stays a plain number). A marked string survives
 * postMessage and passes untouched through sort, flatten, dedupe and the like. The writers (JSON, YAML,
 * XML, TOML, CSV, tables, SQL) print the digits.
 *
 * Code that computes with values (queries, schema validation, type inference) works on the plain tree
 * from `plainNumbers`. That tree remembers its exact source, so a writer handed the plain tree still
 * prints the original digits (`exactOf`).
 */
import type { JsonValue } from "./streaming";

/** Starts with a NUL, so text someone would really have in a document does not match. */
const MARK = "\u0000formaty-number:";

/** A marked string. The brand lets the type checker tell it from ordinary text. */
export type ExactNumber = string & { readonly __exactNumber: true };

export const markNumber = (digits: string): string => MARK + digits;

export function isExactNumber(value: unknown): value is ExactNumber {
  return typeof value === "string" && value.startsWith(MARK);
}

/** The digits of a marked number. */
export const exactDigits = (marked: string): string => marked.slice(MARK.length);

/** True when a double prints `digits` differently from how they were typed. */
export const losesDigits = (digits: string): boolean => String(Number(digits)) !== digits;

/** Cheap test that keeps documents of ordinary numbers on the single-parse path. */
const MAYBE_LOSSY = /\d[\d.]{15}|\.\d*0(?!\d)|\d[eE][-+\d]|-0|\.0{6}/;
const STRING_OR_NUMBER = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g;

/** `JSON.parse` for valid JSON text, with marked numbers where digits would be lost. */
export function parseExactJson(text: string): JsonValue {
  const plain = JSON.parse(text) as JsonValue;
  if (!MAYBE_LOSSY.test(text)) return plain;
  let found = false;
  const marked = text.replace(STRING_OR_NUMBER, (token) => {
    if (token[0] === '"' || !losesDigits(token)) return token;
    found = true;
    return JSON.stringify(MARK + token);
  });
  return found ? (JSON.parse(marked) as JsonValue) : plain;
}

/**
 * Walks with its own stack, so nesting depth is no concern for documents without marked numbers. Each
 * container is visited once: YAML aliases can share a value, or point back at their own parent.
 */
function hasExactNumber(root: JsonValue): boolean {
  const stack: JsonValue[] = [root];
  const seen = new Set<object>();
  while (stack.length > 0) {
    const value = stack.pop()!;
    if (typeof value === "string") {
      if (isExactNumber(value)) return true;
    } else if (value !== null && typeof value === "object" && !seen.has(value)) {
      seen.add(value);
      for (const child of Array.isArray(value) ? value : Object.values(value)) stack.push(child);
    }
  }
  return false;
}

/** Copy of `value` with every marked number replaced by `replace(digits)`; the same value when it has none. */
export function mapExactNumbers<T>(value: JsonValue, replace: (digits: string) => T): JsonValue {
  const copies = new Map<object, JsonValue>();
  const visit = (v: JsonValue): JsonValue => {
    if (typeof v === "string") return isExactNumber(v) ? (replace(exactDigits(v)) as JsonValue) : v;
    if (v === null || typeof v !== "object") return v;
    const done = copies.get(v);
    if (done !== undefined) return done;
    if (Array.isArray(v)) {
      const list: JsonValue[] = [];
      copies.set(v, list);
      for (const child of v) list.push(visit(child));
      return list;
    }
    const copy: Record<string, JsonValue> = {};
    copies.set(v, copy);
    for (const [key, child] of Object.entries(v)) {
      // Plain assignment would set the prototype; JSON.parse keeps this key as data.
      if (key === "__proto__") Object.defineProperty(copy, key, { value: visit(child), enumerable: true, configurable: true, writable: true });
      else copy[key] = visit(child);
    }
    return copy;
  };
  return hasExactNumber(value) ? visit(value) : value;
}

const exactSource = new WeakMap<object, JsonValue>();

/** The tree as ordinary JavaScript numbers, remembering where the exact digits are. */
export function plainNumbers(exact: JsonValue): JsonValue {
  const plain = mapExactNumbers(exact, Number);
  if (plain !== exact && plain !== null && typeof plain === "object") exactSource.set(plain, exact);
  return plain;
}

/** The exact tree behind a value from `plainNumbers`, or the value itself. */
export function exactOf(value: JsonValue): JsonValue {
  return value !== null && typeof value === "object" ? (exactSource.get(value) ?? value) : value;
}

/** Digits without leading/trailing zeros plus a power of ten, so 1.10, 1.1 and 11e-1 compare equal. */
function normalized(digits: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([-+]?\d+))?$/.exec(digits);
  if (!m) return digits;
  const all = (m[2] + (m[3] ?? "")).replace(/^0+/, "");
  const significant = all.replace(/0+$/, "");
  if (!significant) return "0";
  return `${m[1]}${significant}e${Number(m[4] ?? 0) - (m[3]?.length ?? 0) + all.length - significant.length}`;
}

/**
 * One spelling per value: what a double prints (01 and 1.0 are "1"), or the typed digits when a double
 * can't hold the value or would switch a long whole number to 1e+21 form.
 */
export function canonicalNumber(digits: string): string {
  const text = digits.replace(/^\+/, "").replace(/^(-?)0+(?=\d)/, "$1");
  if (/^-?[1-9]\d*$/.test(text)) return text;
  const asDouble = String(Number(text));
  if (asDouble === text || asDouble === "0" && normalized(text) === "0") return asDouble;
  return normalized(text) === normalized(asDouble) ? asDouble : text;
}

/** Comparison key: the plain number when the value is the same (1.10 is 1.1), otherwise its digits. */
export function exactNumberKey(marked: string): string {
  const digits = exactDigits(marked);
  const asDouble = String(Number(digits));
  const key = normalized(digits);
  return key === normalized(asDouble) ? (asDouble === "0" || Object.is(Number(digits), -0) ? "0" : asDouble) : key;
}
