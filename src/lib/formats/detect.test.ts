import { describe, expect, it } from "vitest";
import { detectFormat } from "./detect";
import { parseInput, type FormatKind } from "./index";

describe("detectFormat", () => {
  it("reads TOML that opens with a table header", () => {
    expect(detectFormat('[server]\nhost = "0.0.0.0"\nport = 8080')).toBe("toml");
    expect(detectFormat('[[workers]]\nname = "a"')).toBe("toml");
  });

  it("reads CSV whose header fields are quoted", () => {
    expect(detectFormat('"id","email","amount"\n"1","a@b.io","49.00"')).toBe("csv");
  });

  it("still reads JSON arrays and quoted JSON", () => {
    expect(detectFormat("[1, 2, 3]")).toBe("json");
    expect(detectFormat('[\n  {"id": 1}\n]')).toBe("json");
    expect(detectFormat('"name": "A"')).toBe("json");
  });

  it.each<[string, string, FormatKind, unknown]>([
    ["cells copied from a spreadsheet", "id\tname\t\n1\tAnn, B\t", "csv", [{ id: 1, name: "Ann, B", "": "" }]],
    ["CSV with semicolons", "id;price\n1;2,50", "csv", [{ id: 1, price: "2,50" }]],
    ["a YAML list", "- a\n- b", "yaml", ["a", "b"]],
    ["a YAML list of records", "- id: 1\n  name: x", "yaml", [{ id: 1, name: "x" }]],
    ["YAML after a comment", "# settings\n\nport: 80", "yaml", { port: 80 }],
    ["YAML with semicolons", "a: 1; 2\nb: 3; 4", "yaml", { a: "1; 2", b: "3; 4" }],
    ["JSON Lines", '{"id":1}\n{"id":2}\n', "json", [{ id: 1 }, { id: 2 }]],
  ])("reads %s", (_name, text, format, value) => {
    expect(detectFormat(text)).toBe(format);
    expect(parseInput(text, format)).toEqual(value);
  });

  it("keeps the first error when only some lines are JSON", () => {
    expect(() => parseInput('{"id":1}\n{"id":', "json")).toThrow();
  });
});
