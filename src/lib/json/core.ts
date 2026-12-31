import { XMLBuilder } from "fast-xml-parser";
import { JSONPath } from "jsonpath-plus";
import yaml from "js-yaml";
import {
  exactDigits,
  exactOf,
  isExactNumber,
  losesDigits,
  mapExactNumbers,
  markNumber,
  parseExactJson,
  plainNumbers,
} from "./exactNumbers";
import {
  cellText,
  flattenJsonIter,
  formatJsonIter,
  getStableKey,
  minifyJsonIter,
  type JsonValue as IterJsonValue,
} from "./streaming";

// Generators live in lib/json/generate/ - re-exported here so existing
// callers (worker, UI, tests) keep importing from a single place.
export {
  generateSql,
  type SqlDialect,
  type SqlGenerateOptions,
} from "./generate/sql";
export {
  generateTypes,
  generateTypeScript,
  type TypeTargetLanguage,
} from "./generate/types";
export { generateOpenApiSpec, inferJsonSchema } from "./generate/schema";
export { toHtmlTable, toMarkdownTable } from "./generate/table";
export { exactOf, plainNumbers } from "./exactNumbers";

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type SearchMode = "key" | "value" | "type" | "jsonpath";

export interface SearchMatch {
  path: string;
  valuePreview: string;
}


/** True when the next character that is not whitespace closes an object or array. */
function closesAfter(input: string, from: number): boolean {
  let i = from;
  while (i < input.length && /\s/.test(input[i])) i++;
  return input[i] === "}" || input[i] === "]";
}

/**
 * Convert Python/JS-style single-quoted strings to double-quoted JSON strings.
 * Leaves already double-quoted segments intact; strips trailing commas.
 */
function normalizeLooseJson(input: string): string {
  let out = "";
  let i = 0;
  const n = input.length;
  while (i < n) {
    const c = input[i];
    if (c === '"') {
      out += c;
      i++;
      while (i < n) {
        if (input[i] === "\\") {
          out += input[i] + (input[i + 1] ?? "");
          i += 2;
          continue;
        }
        out += input[i];
        if (input[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (c === "'") {
      out += '"';
      i++;
      while (i < n) {
        if (input[i] === "\\") {
          const next = input[i + 1];
          if (next === "'") {
            out += "'";
            i += 2;
            continue;
          }
          out += input[i] + (next ?? "");
          i += 2;
          continue;
        }
        if (input[i] === "'") {
          out += '"';
          i++;
          break;
        }
        if (input[i] === '"') {
          out += '\\"';
          i++;
          continue;
        }
        out += input[i];
        i++;
      }
      continue;
    }
    // Only here, outside strings, is a comma before a closing bracket a trailing one.
    if (c !== "," || !closesAfter(input, i + 1)) out += c;
    i++;
  }
  return out;
}

/** Parse JSON; accepts common loose forms (single quotes, trailing commas) and JSON Lines. */
export function parseJsonInput(input: string): JsonValue {
  return plainNumbers(parseJsonExact(input));
}

/** `parseJsonInput` that keeps every number's digits as typed. The result is for writers: see exactNumbers.ts. */
export function parseJsonExact(input: string): JsonValue {
  try {
    return parseExactJson(input);
  } catch (strictErr) {
    const lines = parseJsonLines(input);
    if (lines) return lines;
    try {
      return parseExactJson(normalizeLooseJson(input));
    } catch {
      throw strictErr;
    }
  }
}

/** True when `input` starts as JSON Lines: one object or list per line, as in logs and exports. */
export const looksLikeJsonLines = (input: string): boolean => /^\s*[{[][^\n]*[}\]]\s*\n\s*[{[]/.test(input);

/** JSON Lines as a list, or null when `input` is something else. */
function parseJsonLines(input: string): JsonValue[] | null {
  if (!looksLikeJsonLines(input)) return null;
  const lines = input.split("\n").filter((line) => line.trim());
  try {
    return lines.map((line) => {
      const value = parseExactJson(line);
      if (value === null || typeof value !== "object") throw new Error("not a record");
      return value;
    });
  } catch {
    return null;
  }
}

export interface FormatJsonOptions {
  indentation?: number;
  quoteStyle?: "single" | "double";
  sortKeys?: boolean;
}

function normalizeIndentation(indentation: number | undefined): number {
  if (!Number.isFinite(indentation)) return 2;
  return Math.max(0, Math.min(12, Math.floor(indentation ?? 2)));
}

function toSingleQuotedJsonString(input: string): string {
  return input.replace(/"(?:\\.|[^"\\])*"/g, (token) => {
    const content = token.slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'");
    return `'${content}'`;
  });
}

export function formatJson(input: JsonValue, options?: FormatJsonOptions): string {
  const quoteStyle = options?.quoteStyle ?? "double";
  const indentation = normalizeIndentation(options?.indentation);
  const exact = exactOf(input);
  const normalizedInput = options?.sortKeys ? sortKeysDeep(exact) : exact;
  const formatted = formatJsonIter(normalizedInput as IterJsonValue, indentation);
  if (quoteStyle === "single") {
    return toSingleQuotedJsonString(formatted);
  }
  return formatted;
}

export function minifyJson(input: JsonValue): string {
  return minifyJsonIter(exactOf(input) as IterJsonValue);
}

export function sortKeysDeep(input: JsonValue): JsonValue {
  if (Array.isArray(input)) {
    return input.map(sortKeysDeep);
  }
  if (input && typeof input === "object") {
    const next: Record<string, JsonValue> = {};
    Object.keys(input)
      .sort((a, b) => a.localeCompare(b))
      .forEach((key) => {
        next[key] = sortKeysDeep((input as Record<string, JsonValue>)[key]);
      });
    return next;
  }
  return input;
}

export function removeEmptyDeep(input: JsonValue): JsonValue {
  if (Array.isArray(input)) {
    return input
      .map(removeEmptyDeep)
      .filter((v) => !(v === null || v === "" || v === undefined));
  }
  if (input && typeof input === "object") {
    const next: Record<string, JsonValue> = {};
    Object.entries(input as Record<string, JsonValue>).forEach(([key, value]) => {
      const cleaned = removeEmptyDeep(value);
      if (
        cleaned !== null &&
        cleaned !== "" &&
        cleaned !== undefined &&
        !(Array.isArray(cleaned) && cleaned.length === 0) &&
        !(
          typeof cleaned === "object" &&
          !Array.isArray(cleaned) &&
          Object.keys(cleaned).length === 0
        )
      ) {
        next[key] = cleaned;
      }
    });
    return next;
  }
  return input;
}

export function sortArraysDeep(input: JsonValue): JsonValue {
  if (Array.isArray(input)) {
    const processed = input.map(sortArraysDeep) as IterJsonValue[];
    const cache = new WeakMap<object, string>();
    return processed.sort((a, b) => getStableKey(a, cache).localeCompare(getStableKey(b, cache)));
  }
  if (input && typeof input === "object") {
    const next: Record<string, JsonValue> = {};
    Object.entries(input as Record<string, JsonValue>).forEach(([key, value]) => {
      next[key] = sortArraysDeep(value);
    });
    return next;
  }
  return input;
}

export function deduplicateArraysDeep(input: JsonValue): JsonValue {
  if (Array.isArray(input)) {
    const processed = input.map(deduplicateArraysDeep);
    const cache = new WeakMap<object, string>();
    const seen = new Set<string>();
    return processed.filter((item) => {
      const key = getStableKey(item as IterJsonValue, cache);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (input && typeof input === "object") {
    const next: Record<string, JsonValue> = {};
    Object.entries(input as Record<string, JsonValue>).forEach(([key, value]) => {
      next[key] = deduplicateArraysDeep(value);
    });
    return next;
  }
  return input;
}

export function flattenJson(input: JsonValue, prefix = ""): Record<string, JsonValue> {
  return flattenJsonIter(input as IterJsonValue, prefix);
}

/** The keys in a flat path: `a.b` is two, `a\\.b` is the one key "a.b" (see `flatKey`). */
function splitFlatPath(path: string): string[] {
  if (!path.includes("\\")) return path.split(".");
  const keys: string[] = [""];
  for (let i = 0; i < path.length; i++) {
    if (path[i] === "\\" && (path[i + 1] === "." || path[i + 1] === "\\")) keys[keys.length - 1] += path[++i];
    else if (path[i] === ".") keys.push("");
    else keys[keys.length - 1] += path[i];
  }
  return keys;
}

/** The nested form of a flat object. Keys 0, 1, 2… with none left out become a list; other number keys stay names. */
export function unflattenJson(flat: Record<string, JsonValue>): JsonValue {
  type Group = Map<string, Group | { value: JsonValue }>;
  const isEmptyContainer = (v: JsonValue) => v !== null && typeof v === "object" && !Object.keys(v).length;
  const root: Group = new Map();
  for (const [path, value] of Object.entries(flat)) {
    const keys = splitFlatPath(path);
    const conflict = () => new Error(`Cannot unflatten: "${path}" clashes with another key that is a value and a group at once`);
    let group = root;
    for (const key of keys.slice(0, -1)) {
      let next = group.get(key);
      if (!next || (!(next instanceof Map) && isEmptyContainer(next.value))) group.set(key, (next = new Map()));
      if (!(next instanceof Map)) throw conflict();
      group = next;
    }
    const last = keys[keys.length - 1];
    if (!group.has(last)) group.set(last, { value });
    else if (!isEmptyContainer(value)) throw conflict();
  }
  const build = (group: Group): JsonValue => {
    const child = (key: string): JsonValue => {
      const node = group.get(key)!;
      return node instanceof Map ? build(node) : node.value;
    };
    const keys = [...group.keys()];
    if (keys.length && keys.every((_, i) => group.has(String(i)))) return keys.map((_, i) => child(String(i)));
    return Object.fromEntries(keys.map((key) => [key, child(key)]));
  };
  return build(root);
}

function pathPreview(path: string[], token: string, type: "key" | "index"): string {
  if (type === "index") {
    return `${path.join("")}[${token}]`;
  }
  return `${path.join("")}${path.length ? "." : ""}${token}`;
}

function valuePreview(value: JsonValue): string {
  if (typeof value === "string") return (isExactNumber(value) ? exactDigits(value) : value).slice(0, 80);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "null";
  if (Array.isArray(value)) return `[Array(${value.length})]`;
  return "{Object}";
}

export function searchJson(
  input: JsonValue,
  query: string,
  mode: SearchMode,
  caseSensitive: boolean,
): SearchMatch[] {
  if (!query.trim()) return [];
  if (mode === "jsonpath") {
    try {
      const paths = JSONPath({
        path: query,
        json: input,
        resultType: "path",
      }) as string[];
      return paths.map((p) => ({ path: p, valuePreview: "JSONPath match" }));
    } catch {
      return [];
    }
  }

  const normalizedQuery = caseSensitive ? query : query.toLowerCase();
  const matches: SearchMatch[] = [];

  const visit = (value: JsonValue, path: string[]) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        const p = pathPreview(path, String(index), "index");
        if (mode === "type") {
          const t = Array.isArray(item) ? "array" : item === null ? "null" : typeof item;
          if ((caseSensitive ? t : t.toLowerCase()).includes(normalizedQuery)) {
            matches.push({ path: p, valuePreview: valuePreview(item) });
          }
        } else if (mode === "value") {
          const target = valuePreview(item);
          if ((caseSensitive ? target : target.toLowerCase()).includes(normalizedQuery)) {
            matches.push({ path: p, valuePreview: target });
          }
        }
        visit(item, [...path, `[${index}]`]);
      });
      return;
    }

    if (value && typeof value === "object") {
      Object.entries(value).forEach(([key, nestedValue]) => {
        const p = pathPreview(path, key, "key");
        if (mode === "key") {
          const target = caseSensitive ? key : key.toLowerCase();
          if (target.includes(normalizedQuery)) {
            matches.push({ path: p, valuePreview: valuePreview(nestedValue) });
          }
        }
        if (mode === "value") {
          const target = valuePreview(nestedValue);
          if ((caseSensitive ? target : target.toLowerCase()).includes(normalizedQuery)) {
            matches.push({ path: p, valuePreview: target });
          }
        }
        if (mode === "type") {
          const t = Array.isArray(nestedValue)
            ? "array"
            : nestedValue === null
              ? "null"
              : typeof nestedValue;
          if ((caseSensitive ? t : t.toLowerCase()).includes(normalizedQuery)) {
            matches.push({ path: p, valuePreview: t });
          }
        }
        visit(nestedValue, [...path, key]);
      });
    }
  };

  visit(input, []);
  return matches.slice(0, 5000);
}

/** Digits the YAML writer prints bare, so they are read back as a number. */
class YamlNumber {
  constructor(readonly digits: string) {}
}

/** YAML 1.1 readers such as PyYAML only see a number in 1e3 when it is written 1.0e+3. */
const yamlDigits = (digits: string): string =>
  digits.replace(/^(-?\d+)(\.\d+)?[eE]([-+]?)(\d+)$/, (_m, int: string, fraction: string | undefined, sign: string, exponent: string) => `${int}${fraction ?? ".0"}e${sign || "+"}${exponent}`);

/** Decimal numbers whose digits a double would change; hex, .inf and 1_000 keep their YAML meaning. */
const keepDigits = (type: yaml.Type): yaml.Type =>
  Object.assign(Object.create(yaml.Type.prototype) as yaml.Type, type, {
    construct: (text: string) =>
      /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(text) && losesDigits(text) ? markNumber(text) : type.construct(text),
  });

/** JSON has no dates or bytes, so these stay the text that was typed. */
const keepText = (type: yaml.Type): yaml.Type =>
  Object.assign(Object.create(yaml.Type.prototype) as yaml.Type, type, { construct: (text: string) => text });

const yamlTypes = (yaml as unknown as { types: Record<"int" | "float" | "timestamp" | "binary", yaml.Type> }).types;
const YAML_READ = yaml.DEFAULT_SCHEMA.extend({
  implicit: [keepDigits(yamlTypes.int), keepDigits(yamlTypes.float), keepText(yamlTypes.timestamp)],
  explicit: [keepText(yamlTypes.binary)],
});
const YAML_WRITE = yaml.DEFAULT_SCHEMA.extend({
  implicit: [
    new yaml.Type("tag:formaty.dev,2026:number", {
      kind: "scalar",
      resolve: () => false,
      instanceOf: YamlNumber,
      represent: (n) => yamlDigits((n as YamlNumber).digits),
    }),
  ],
});

/** Mapping keys are text, so a key like `1.10:` gets its digits back. Edits in place; aliases may form cycles. */
function unmarkKeys(root: JsonValue): void {
  const seen = new Set<object>();
  const stack: JsonValue[] = [root];
  while (stack.length > 0) {
    const value = stack.pop()!;
    if (value === null || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    if (!Array.isArray(value) && Object.keys(value).some(isExactNumber)) {
      const entries = Object.entries(value);
      for (const [k] of entries) delete value[k];
      for (const [k, v] of entries) value[isExactNumber(k) ? exactDigits(k) : k] = v;
    }
    // One at a time: spreading a long list into push() overflows the stack.
    for (const child of Object.values(value)) stack.push(child);
  }
}

/** Parse YAML, keeping every number's digits as typed (see exactNumbers.ts). */
export function parseYamlExact(input: string): JsonValue {
  const parsed = yaml.load(input, { schema: YAML_READ }) as JsonValue;
  unmarkKeys(parsed);
  return parsed;
}

export function toYaml(input: JsonValue, options?: yaml.DumpOptions): string {
  return yaml.dump(
    mapExactNumbers(exactOf(input), (digits) => new YamlNumber(digits)),
    { ...options, schema: YAML_WRITE },
  );
}

const XML_NAME = /^[\p{L}_][\p{L}\p{N}\p{M}_.:-]*$/u;
const XML_ATTRIBUTE = "@_";

/** `key` as a legal tag or attribute name that `used` does not hold yet: "first name" is first_name, "1st" is _1st. */
function xmlName(key: string, used: Set<string>): string {
  const prefix = key.startsWith(XML_ATTRIBUTE) && key.length > XML_ATTRIBUTE.length ? XML_ATTRIBUTE : "";
  const name = key.slice(prefix.length);
  if (XML_NAME.test(name) || key === "#text") return key;
  const legal = name.replace(/[^\p{L}\p{N}\p{M}_.:-]+/gu, "_");
  const base = prefix + (XML_NAME.test(legal) ? legal : `_${legal === "_" ? "" : legal}`);
  let unique = base;
  for (let n = 2; used.has(unique); n++) unique = `${base}_${n}`;
  used.add(unique);
  return unique;
}

/** `value` as XMLBuilder needs it: legal names only, and a list inside a list as <item> elements. */
function xmlValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    // An empty list would vanish together with its key.
    return value.length ? value.map((v) => (Array.isArray(v) ? { item: xmlValue(v) } : xmlValue(v))) : "";
  }
  if (value === null || typeof value !== "object") return value;
  const used = new Set(Object.keys(value));
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [xmlName(key, used), xmlValue(v)]));
}

/** Document object for XMLBuilder: a lone object/primitive key becomes the document element, anything else goes in a synthetic `root`, a list as its <item> elements. */
function xmlDocument(input: JsonValue): object {
  if (Array.isArray(input)) return { root: { item: xmlValue(input) } };
  const value = xmlValue(input);
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value);
    if (keys.length === 1 && !/^[@#]/.test(keys[0]) && !Array.isArray((value as Record<string, JsonValue>)[keys[0]])) return value;
  }
  return { root: value };
}

export function toXml(input: JsonValue, options?: { indentation?: number; minify?: boolean }): string {
  const builder = new XMLBuilder({
    format: !options?.minify,
    indentBy: " ".repeat(Math.max(1, Math.min(10, options?.indentation ?? 2))),
    ignoreAttributes: false,
    attributeNamePrefix: XML_ATTRIBUTE,
    // Without this, x="true" is written as a bare x, which is not XML.
    suppressBooleanAttributes: false,
  });
  return builder.build(xmlDocument(mapExactNumbers(exactOf(input), String)));
}

/** RFC 4180 minimal quoting. */
function csvField(s: string, delimiter: string): string {
  return s.includes(delimiter) || /["\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(input: JsonValue, delimiter = ","): string {
  const data = exactOf(input);
  const rows = Array.isArray(data)
    ? data
    : typeof data === "object" && data !== null
      ? [data]
      : [{ value: data }];
  const headers = Array.from(
    new Set(rows.flatMap((item) => Object.keys(item as Record<string, JsonValue>))),
  );
  const lines = [
    headers.map((h) => csvField(h, delimiter)).join(delimiter),
    ...rows.map((row) =>
      headers
        .map((header) => csvField(cellText((row as Record<string, JsonValue>)[header]), delimiter))
        .join(delimiter),
    ),
  ];
  return lines.join("\n");
}

