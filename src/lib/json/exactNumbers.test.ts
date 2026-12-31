import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import { getAdapter, parseInput, parseInputExact, stringifyOutput, type FormatKind } from "@/lib/formats";
import { previewOutput } from "@/components/palette/preview";
import { dispatch } from "@/workers/json.worker";
import {
  deduplicateArraysDeep,
  exactOf,
  flattenJson,
  formatJson,
  generateSql,
  generateTypes,
  minifyJson,
  parseJsonExact,
  parseJsonInput,
  sortArraysDeep,
  sortKeysDeep,
  toCsv,
  toHtmlTable,
  toMarkdownTable,
  type JsonValue,
} from "./core";

const SOURCE = '{"id":1234567890123456789,"price":1.10,"n":42,"rate":1e3,"big":[0.1234567890123456789,-0,7]}';
const convert = (text: string, from: FormatKind, to: FormatKind) => stringifyOutput(parseInputExact(text, from), to);

describe("numbers keep their digits", () => {
  it("in formatted, sorted and minified JSON", () => {
    expect(minifyJson(parseJsonInput(SOURCE))).toBe(SOURCE);
    expect(formatJson(parseJsonInput(SOURCE), { indentation: 0 })).toBe(SOURCE);
    expect(formatJson(parseJsonInput('{"b":1.10,"a":2.0}'), { sortKeys: true, indentation: 0 })).toBe('{"a":2.0,"b":1.10}');
    expect(formatJson(parseJsonInput('{"a":1.10}'), { quoteStyle: "single", indentation: 0 })).toBe("{'a':1.10}");
  });

  it("in loose JSON (single quotes, trailing commas)", () => {
    expect(minifyJson(parseJsonInput("{'id':1234567890123456789,}"))).toBe('{"id":1234567890123456789}');
  });

  it("when converting JSON to YAML, XML, TOML and CSV", () => {
    const src = '{"id":1234567890123456789,"price":1.10,"tags":[1.50,2]}';
    expect(convert(src, "json", "yaml")).toBe("id: 1234567890123456789\nprice: 1.10\ntags:\n  - 1.50\n  - 2\n");
    expect(convert(src, "json", "xml")).toContain("<id>1234567890123456789</id>");
    expect(convert(src, "json", "xml")).toContain("<price>1.10</price>");
    expect(convert(src, "json", "toml")).toBe("id = 1234567890123456789\nprice = 1.10\ntags = [ 1.50, 2.0 ]\n");
    expect(convert(src, "json", "csv")).toBe('id,price,tags\n1234567890123456789,1.10,"[1.50,2]"');
  });

  it("when reading YAML and TOML", () => {
    expect(convert("id: 1234567890123456789\nprice: 1.10\n1.10: key\n", "yaml", "json")).toBe(
      '{\n  "id": 1234567890123456789,\n  "price": 1.10,\n  "1.10": "key"\n}',
    );
    expect(convert("id: 1234567890123456789\nprice: 1.10\n", "yaml", "yaml")).toBe("id: 1234567890123456789\nprice: 1.10\n");
    expect(convert("id = 1234567890123456789\n", "toml", "json")).toBe('{\n  "id": 1234567890123456789\n}');
    expect(parseInput("id = 1234567890123456789\n", "toml")).toEqual({ id: 1234567890123456800 });
  });

  it("in copied tables", () => {
    const rows = parseJsonInput('[{"id":1234567890123456789,"p":1.10}]');
    expect(toMarkdownTable(rows)).toContain("| 1234567890123456789 | 1.10 |");
    expect(toHtmlTable(rows)).toContain("<td>1234567890123456789</td><td>1.10</td>");
    expect(toCsv(rows)).toBe("id,p\n1234567890123456789,1.10");
  });

  it("through every worker transform", () => {
    const { result } = dispatch("parseFormat", { input: '{"b":{"id":1234567890123456789},"a":1.10}', format: "json", exact: true });
    const json = structuredClone(result) as JsonValue;
    const out = (action: string) => minifyJson(dispatch(action, { json }).result as JsonValue);
    expect(out("sort")).toBe('{"a":1.10,"b":{"id":1234567890123456789}}');
    expect(out("removeEmpty")).toBe('{"b":{"id":1234567890123456789},"a":1.10}');
    expect(out("flatten")).toBe('{"b.id":1234567890123456789,"a":1.10}');
    expect(dispatch("minify", { json }).result).toBe('{"b":{"id":1234567890123456789},"a":1.10}');
    expect(dispatch("convert", { json, toFormat: "yaml" }).result).toBe("b:\n  id: 1234567890123456789\na: 1.10\n");
  });
});

describe("computing with numbers is unchanged", () => {
  it("gives callers ordinary numbers", () => {
    expect(parseJsonInput(SOURCE)).toEqual(JSON.parse(SOURCE));
    expect(parseInput("a: 1.10\n", "yaml")).toEqual({ a: 1.1 });
  });

  it("validates and types exact input as numbers", () => {
    const json = parseInputExact(SOURCE, "json") as JsonValue;
    const schema = { properties: { id: { type: "integer" }, price: { type: "number", minimum: 1 } } };
    expect(dispatch("validate", { json, schema }).result).toMatchObject({ valid: true });
    expect(dispatch("schema", { json }).result).toMatchObject({ properties: { id: { type: "integer" }, price: { type: "number" } } });
    expect(dispatch("generateTypes", { json, language: "go" }).result).toBe(generateTypes(JSON.parse(SOURCE), "go"));
  });

  it("tells close ids apart but treats 1.10 and 1.1 as the same value", () => {
    const list = exactOf(parseJsonInput("[1234567890123456789,1234567890123456788,1.10,1.1,11e-1,-0,0,1234567890123456789]"));
    expect(minifyJson(deduplicateArraysDeep(list))).toBe("[1234567890123456789,1234567890123456788,1.10,-0]");
    expect(minifyJson(sortArraysDeep(exactOf(parseJsonInput("[1.20,1.1]"))))).toBe("[1.1,1.20]");
  });

  it("leaves strings that look like numbers alone", () => {
    const text = '{"a":"1.10","b":"say \\"1.10\\"","c":"formaty-number:5","d":2}';
    expect(minifyJson(parseJsonInput(text))).toBe(text);
    expect(convert('{"a":"1.10","b":1.10}', "json", "yaml")).toBe("a: '1.10'\nb: 1.10\n");
    expect(convert('{"a":"1.7182818284","b":1.10}', "json", "toml")).toBe('a = "1.7182818284"\nb = 1.10\n');
  });

  it("keeps ordinary documents identical to JSON.stringify", () => {
    const value = { a: [1, 2.5, -3, 1e21, 1e-7], b: { c: null, d: true, e: "x" }, f: {} };
    const text = JSON.stringify(value);
    expect(minifyJson(parseJsonInput(text))).toBe(text);
    expect(JSON.parse(formatJson(sortKeysDeep(flattenJson(parseJsonInput(text)))))).toBeTruthy();
  });

  it("reads YAML aliases, including one that points at its own parent", () => {
    const loop = parseInput("&a [1.10, *a]", "yaml") as JsonValue[];
    expect(loop[0]).toBe(1.1);
    expect(loop[1]).toBe(loop);
    expect((parseInput("&a [1, *a]", "yaml") as JsonValue[]).length).toBe(2);
    expect(convert("x: &x { p: 1.10 }\ny: *x\n", "yaml", "json")).toContain('"y": {\n    "p": 1.10');
  });

  it("reads other YAML scalars as before", () => {
    const text = "a: 0x1F\nb: 1_000\nc: .inf\nd: 010\ne: +5\nf: 1.5\ng: ~\nh: yes\ni: 0o17\nj: -.5\nk: 12.\nl: '1.10'\n";
    expect(parseInput(text, "yaml")).toEqual(yaml.load(text));
  });

  it("has an exact reader for each format whose reader can change a number", () => {
    expect((["json", "yaml", "toml", "xml", "csv"] as const).filter((k) => getAdapter(k).parseExact)).toEqual(["json", "yaml", "toml"]);
  });
});

describe("SQL with long numbers", () => {
  it("keeps long ids as BIGINT keys and in the foreign keys", () => {
    const rows = parseJsonInput(
      '[{"id":1234567890123456789,"ref":1234567890123456788,"price":1.10,"tags":[{"label":"x"}]},{"id":1234567890123456788,"ref":5,"price":2,"tags":[]}]',
    );
    const sql = generateSql(rows, { dialect: "postgres" });
    expect(sql).toContain('"id" BIGSERIAL PRIMARY KEY');
    expect(sql).toContain('"ref" BIGINT');
    expect(sql).toContain('"price" DOUBLE PRECISION');
    expect(sql).toContain("VALUES (1234567890123456789, 1234567890123456788, 1.10)");
    expect(sql).toContain(`VALUES ('x', 1234567890123456789, 1)`);
    expect(sql).toContain('"json_data_id" BIGINT');
  });
});

describe("large and unusual documents", () => {
  it("reads YAML lists of hundreds of thousands of items", () => {
    const text = Array.from({ length: 200_000 }, (_, i) => "- " + i).join("\n");
    expect((parseInput(text, "yaml") as JsonValue[]).length).toBe(200_000);
  });

  it("reads a string with millions of escapes next to a long id", () => {
    const text = '{"id":1234567890123456789,"b":"' + '\\"a'.repeat(3_000_000) + '\\\\"}';
    const out = minifyJson(parseJsonInput(text));
    expect(out === text).toBe(true);
  });

  it("never swaps a TOML value for another one", () => {
    expect(convert('{"a":1.7182818284,"b":2.50,"c":1.71828,"d":3.71829}', "json", "toml")).toBe("a = 1.7182818284\nb = 2.50\nc = 1.71828\nd = 3.71829\n");
  });

  it("writes exponents in YAML so that every reader sees a number", () => {
    expect(convert('{"a":1e3,"b":-1.50E-7,"c":"1e3"}', "json", "yaml")).toBe("a: 1.0e+3\nb: -1.50e-7\nc: '1e3'\n");
    expect(parseInput("a: 1.0e+3\n", "yaml")).toEqual({ a: 1000 });
  });

  it("keeps a document that is one number exact for writers", () => {
    expect(formatJson(parseJsonExact("1234567890123456789"))).toBe("1234567890123456789");
    expect(previewOutput("1234567890123456789", "json", "fmt:json")?.code).toBe("1234567890123456789");
  });
});
