import { describe, expect, it } from "vitest";
import { xmlAdapter, xmlDeclarationOf } from "./xmlParser";
import { yamlAdapter } from "./yamlParser";
import { csvAdapter } from "./csvParser";
import { toCsv } from "@/lib/json/core";

const rt = (x: string) => xmlAdapter.stringify(xmlAdapter.parse(x), { xmlDeclaration: xmlDeclarationOf(x) });

describe("xml root handling", () => {
  it("uses a lone top-level key as the document element", () => {
    const out = xmlAdapter.stringify({ root: { id: 1, name: "test" } });
    expect(out.match(/<root>/g)).toHaveLength(1);
    expect(out).toContain("<id>1</id>");
  });
  it("wraps in root for 0, 2+ keys, arrays and primitives", () => {
    expect(xmlAdapter.stringify({ a: 1, b: 2 })).toMatch(/^<root>/);
    expect(xmlAdapter.stringify([1, 2])).toMatch(/^<root>/);
    expect(xmlAdapter.stringify({ a: [1, 2] })).toMatch(/^<root>/);
    expect(xmlAdapter.stringify(5)).toBe("<root>5</root>\n");
  });
  it("keeps the document element when parsing and drops the declaration", () => {
    expect(xmlAdapter.parse('<?xml version="1.0"?><root><id>1</id><name>test</name></root>')).toEqual({ root: { id: 1, name: "test" } });
    expect(xmlAdapter.parse("<users><user>a</user><user>b</user></users>")).toEqual({ users: { user: ["a", "b"] } });
    expect(xmlAdapter.parse("<a>1</a>")).toEqual({ a: 1 });
    expect(xmlAdapter.parse("<root><a>1</a></root>")).toEqual({ root: { a: 1 } });
  });
  it("round-trips XML -> XML keeping root name and declaration", () => {
    expect(rt("<root><a>1</a></root>")).toBe("<root>\n  <a>1</a>\n</root>\n");
    expect(rt("<users><user>a</user><user>b</user></users>")).toBe("<users>\n  <user>a</user>\n  <user>b</user>\n</users>\n");
    expect(rt("<a>1</a>")).toBe("<a>1</a>\n");
    expect(rt('﻿ <?xml version="1.0" encoding="UTF-8"?><root><a>1</a><b>2</b></root>')).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<root>\n  <a>1</a>\n  <b>2</b>\n</root>\n',
    );
  });
  it("keeps values that would not print back identically as strings", () => {
    expect(xmlAdapter.parse("<o><total>49.00</total><n>12</n><zip>007</zip><ok>true</ok></o>")).toEqual({
      o: { total: "49.00", n: 12, zip: "007", ok: true },
    });
  });

  it("writes names XML allows, without merging two keys", () => {
    expect(xmlAdapter.stringify({ "first name": 1, first_name: 2, "1st": 3, "": 4, "@id": 5, "@_x y": "t" })).toBe(
      '<root x_y="t">\n  <first_name_2>1</first_name_2>\n  <first_name>2</first_name>\n  <_1st>3</_1st>\n  <_>4</_>\n  <_id>5</_id>\n</root>\n',
    );
  });
  it("writes one outer element for a list, keeps lists in lists apart and keeps empty lists", () => {
    expect(xmlAdapter.stringify([1, [2, 3]], { minify: true })).toBe("<root><item>1</item><item><item>2</item><item>3</item></item></root>");
    expect(xmlAdapter.stringify({ a: { b: [] } }, { minify: true })).toBe("<a><b></b></a>");
  });
  it("keeps attributes that say true and reads character codes", () => {
    expect(rt('<a on="true">&#65;&amp;lt;</a>')).toBe('<a on="true">A&amp;lt;</a>\n');
  });
  it("refuses broken XML and names the line", () => {
    expect(() => xmlAdapter.parse("\n<a>\n<b>\n</a>")).toThrow(/closing tag 'b'.*\(4:1\)/);
    expect(() => xmlAdapter.parse("<a>1 & 2</a>")).toThrow(/'&'/);
    expect(() => xmlAdapter.parse("<a>")).toThrow(/Unclosed/);
  });

  it("finds no declaration when absent", () => {
    expect(xmlDeclarationOf("<a/>")).toBeUndefined();
  });
});

describe("csv quoting and inference", () => {
  it("quotes minimally", () => {
    expect(toCsv([{ id: 1, name: "A" }, { id: 2, name: "B" }])).toBe("id,name\n1,A\n2,B");
    expect(toCsv([{ "a,b": 'x"y', c: " z", d: "l\nm", e: true }])).toBe('"a,b",c,d,e\n"x""y"," z","l\nm",true');
    expect(toCsv([{ a: "x;y" }], ";")).toBe('a\n"x;y"');
  });
  it("infers only lossless types", () => {
    const [row] = csvAdapter.parse("a,b,c,d,e,f,g,h,i\n1,-2.5,true,false,007,1e3,+1,1.50, 1") as Record<string, unknown>[];
    expect(row).toEqual({ a: 1, b: -2.5, c: true, d: false, e: "007", f: "1e3", g: "+1", h: "1.50", i: " 1" });
    expect(csvAdapter.parse("a,b\n,True\n")).toEqual([{ a: "", b: "True" }]);
  });
});

describe("yaml dates", () => {
  it("stay the text that was typed", () => {
    expect(yamlAdapter.parse("day: 2024-01-01\nat: 2024-01-01T10:00:00Z\ndata: !!binary aGk=")).toEqual({ day: "2024-01-01", at: "2024-01-01T10:00:00Z", data: "aGk=" });
    expect(yamlAdapter.stringify(yamlAdapter.parse("day: 2024-01-01"))).toBe("day: '2024-01-01'\n");
  });
});
