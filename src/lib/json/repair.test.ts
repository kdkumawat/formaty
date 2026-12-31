import { describe, expect, it } from "vitest";
import { repairJson } from "./repair";

describe("repairJson", () => {
  it.each([
    ['{"a": 1,\n "b": [1, 2,],\n}', '{"a": 1,\n "b": [1, 2]\n}'],
    ['{"id": 1, "name": "Ann" "x": 2}', '{"id": 1, "name": "Ann", "x": 2}'],
    ['[{"a":1}{"a":2}\n{"a":3}]', '[{"a":1},{"a":2},\n{"a":3}]'],
    ["{user_id: 1, größe: 2, 3: 'x'}", '{"user_id": 1, "größe": 2, "3": "x"}'],
    ["{'a': 'it's \"fine\"', 'b': 'it\\'s'}", '{"a": "it\'s \\"fine\\"", "b": "it\'s"}'],
    ["{“a”: “say \"hi\"”, ‘b’: ‘c’}", '{"a": "say \\"hi\\"", "b": "c"}'],
    ["[True, False, None]", "[true, false, null]"],
    ['{ // note\n  "a": 1, /* two */ "b": 2 // end\n}', '{\n  "a": 1,  "b": 2\n}'],
    ['{"a": 1, "b": {"c": [2', '{"a": 1, "b": {"c": [2]}}'],
    ['""{""a"": 1}""', '{"a": 1}'],
    ['"{""a"": """"}"', '{"a": ""}'],
    ['{"a":\u00a01, "b": "x\ty"}', '{"a": 1, "b": "x\\ty"}'],
  ])("repairs %j", (input, expected) => {
    expect(repairJson(input)).toBe(expected);
  });

  it("never touches what is inside a string, or a number's digits", () => {
    const inside = '"None of it, True } ,] {b: 1} // no /* no */ “x” it\'s"';
    expect(repairJson(`{"a": ${inside}, "id": 1234567890123456789, "p": 1.10,}`)).toBe(`{"a": ${inside}, "id": 1234567890123456789, "p": 1.10}`);
  });

  it("keeps duplicate keys and leaves valid JSON as it is", () => {
    expect(repairJson('{"a":1,"a":2,}')).toBe('{"a":1,"a":2}');
    const valid = ' {"a" : [1, -2.5e+3, {}, [], "\\u00e9\\n"]}\n';
    expect(repairJson(valid)).toBe(valid);
  });

  it.each([
    "", "just some words", '{"a": }', '{"a": 1, "b":', '{"a"', '{"a": "x', '{"a": "x\n", "b": 1}', "[1, 2}", "[1,,2]", "[1 2]", "[1 000]",
    '{"a": "say "hi" now"}', '["a "b", "c"]', "['a' 'b']", '{"a": tru}', '{"a": 01}', '{"a": NaN}', '{"a": 1} {"a": 2}', '{"a": 1}}', '{"a": 1 /* open', '{"p": "C:\\dir"}',
  ])("does not guess at %j", (input) => {
    expect(repairJson(input)).toBeNull();
  });

  it("handles large and very deep input without failing", () => {
    const big = `[${Array.from({ length: 50_000 }, (_, n) => `{id: ${n}, name: 'n${n}',}`).join(",\n")}`;
    expect(JSON.parse(repairJson(big)!)).toHaveLength(50_000);
    expect(() => repairJson("[".repeat(200_000))).not.toThrow();
  });
});
