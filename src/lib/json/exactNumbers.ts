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
const NUMBER = /-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/y;
const STRING_OR_NUMBER_START = /["\-\d]/g;

/** Index after the string that opens at `start`. A regex for this runs out of stack on millions of escapes. */
function stringEnd(text: string, start: number): number {
  for (let quote = text.indexOf('"', start + 1); quote !== -1; quote = text.indexOf('"', quote + 1)) {
    let slashes = 0;
    while (text[quote - 1 - slashes] === "\\") slashes++;
    if (slashes % 2 === 0) return quote + 1;
  }
  return text.length;
}

/** `JSON.parse` for valid JSON text, with marked numbers where digits would be lost. */
export function parseExactJson(text: string): JsonValue {
  const plain = JSON.parse(text) as JsonValue;
  if (!MAYBE_LOSSY.test(text)) return plain;
  const parts: string[] = [];
  let copied = 0;
  STRING_OR_NUMBER_START.lastIndex = 0;
  for (let m = STRING_OR_NUMBER_START.exec(text); m; m = STRING_OR_NUMBER_START.exec(text)) {
    let end: number;
    if (m[0] === '"') {
      end = stringEnd(text, m.index);
    } else {
      NUMBER.lastIndex = m.index;
      const token = NUMBER.exec(text)![0];
      end = m.index + token.length;
      if (losesDigits(token)) {
        parts.push(text.slice(copied, m.index), JSON.stringify(MARK + token));
        copied = end;
      }
    }
    STRING_OR_NUMBER_START.lastIndex = end;
  }
  if (!parts.length) return plain;
  parts.push(text.slice(copied));
  return JSON.parse(parts.join("")) as JsonValue;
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

/** Sign, digits without leading/trailing zeros, and power of ten; null when `digits` is not a number. */
function decompose(digits: string): { sign: string; digits: string; power: number } | null {
  const m = /^([-+]?)(\d+)(?:\.(\d+))?(?:[eE]([-+]?\d+))?$/.exec(digits);
  if (!m) return null;
  const all = (m[2] + (m[3] ?? "")).replace(/^0+/, "");
  const significant = all.replace(/0+$/, "");
  if (!significant) return { sign: "", digits: "0", power: 0 };
  return { sign: m[1] === "-" ? "-" : "", digits: significant, power: Number(m[4] ?? 0) - (m[3]?.length ?? 0) + all.length - significant.length };
}

/** One text per value, so 1.10, 1.1 and 11e-1 compare equal. */
function normalized(digits: string): string {
  const d = decompose(digits);
  if (!d) return digits;
  return d.digits === "0" ? "0" : `${d.sign}${d.digits}e${d.power}`;
}

/**
 * One readable spelling per value: 01 and 1.0 are "1", and a whole number of up to 40 digits is written out
 * in full however it was typed. Other values are spelled as a double prints them, or with every digit when a
 * double can't hold them.
 */
export function canonicalNumber(digits: string): string {
  const d = decompose(digits);
  if (!d) return digits;
  if (d.power >= 0 && d.digits.length + d.power <= 40) return d.sign + d.digits + "0".repeat(d.power);
  const asDouble = String(Number(digits));
  if (normalized(asDouble) === normalized(digits)) return asDouble;
  const point = d.digits.length + d.power;
  if (d.power < 0 && point > 0) return `${d.sign}${d.digits.slice(0, point)}.${d.digits.slice(point)}`;
  return `${d.sign}${d.digits}e${d.power}`;
}

/** Comparison key: the plain number when the value is the same (1.10 is 1.1), otherwise its digits. */
export function exactNumberKey(marked: string): string {
  const digits = exactDigits(marked);
  const asDouble = String(Number(digits));
  const key = normalized(digits);
  return key === normalized(asDouble) ? (asDouble === "0" || Object.is(Number(digits), -0) ? "0" : asDouble) : key;
}
