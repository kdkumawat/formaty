import { describe, expect, it } from "vitest";
import { generateOpenApiSpec, generateTypes, generateTypeScript, inferJsonSchema, parseJsonInput, searchJson, toHtmlTable, toMarkdownTable } from "./core";

describe("parseJsonInput with loose JSON", () => {
  it("keeps commas inside strings", () => {
    expect(parseJsonInput(`{'a':'x,}','b':["y, ]",],}`)).toEqual({ a: "x,}", b: ["y, ]"] });
    expect(parseJsonInput(`{"a":"x,]",}`)).toEqual({ a: "x,]" });
    expect(parseJsonInput(`['it\\'s,}', "q\\",]",]`)).toEqual(["it's,}", 'q",]']);
  });

  it("drops trailing commas between values", () => {
    expect(parseJsonInput("{'a':[1,2 ,\n ],\t}")).toEqual({ a: [1, 2] });
  });

  it("still refuses doubled commas", () => {
    expect(() => parseJsonInput("[1,,]")).toThrow();
  });
});

describe("toMarkdownTable", () => {
  it("renders an array of objects", () => {
    const md = toMarkdownTable([
      { id: 1, name: "Alice" },
      { id: 2, name: "Bob" },
    ]);
    expect(md).toBe(
      "| id | name |\n| --- | --- |\n| 1 | Alice |\n| 2 | Bob |",
    );
  });

  it("escapes pipe characters in cells", () => {
    const md = toMarkdownTable([{ value: "a|b" }]);
    expect(md).toContain("| a\\|b |");
  });

  it("renders nested objects as JSON in the cell", () => {
    const md = toMarkdownTable([{ meta: { a: 1 } }]);
    expect(md).toContain('{"a":1}');
  });

  it("returns empty string for an empty array", () => {
    expect(toMarkdownTable([])).toBe("");
  });

  it("turns primitives into a single value column", () => {
    expect(toMarkdownTable("hello")).toContain("| value |");
    expect(toMarkdownTable(42)).toContain("| 42 |");
  });
});

describe("toHtmlTable", () => {
  it("renders a full table with escaped cells", () => {
    const html = toHtmlTable([{ name: "<b>X</b>" }]);
    expect(html).toContain("<table>");
    expect(html).toContain("<th>name</th>");
    expect(html).toContain("<td>&lt;b&gt;X&lt;/b&gt;</td>");
  });

  it("returns empty string for an empty array", () => {
    expect(toHtmlTable([])).toBe("");
  });
});

describe("generateOpenApiSpec", () => {
  it("emits a valid OpenAPI 3.1 skeleton with the inferred schema", () => {
    const spec = JSON.parse(
      generateOpenApiSpec({ id: 1, name: "Alice" }) as string,
    ) as Record<string, unknown>;
    expect(spec.openapi).toBe("3.1.0");
    expect((spec.info as { title: string }).title).toBe("API");
    const root = (spec.components as { schemas: Record<string, { type: string; properties?: Record<string, unknown> }> }).schemas.Root;
    expect(root.type).toBe("object");
    expect(Object.keys(root.properties ?? {})).toEqual(["id", "name"]);
  });

  it("respects custom title/version/path options", () => {
    const spec = JSON.parse(
      generateOpenApiSpec({ ok: true }, { title: "Users", version: "2.0.0", path: "/users" }) as string,
    ) as Record<string, unknown>;
    expect((spec.info as { title: string; version: string }).title).toBe("Users");
    expect((spec.info as { version: string }).version).toBe("2.0.0");
    expect(spec.paths).toHaveProperty("/users");
  });

  it("wraps arrays as array schemas", () => {
    const spec = JSON.parse(generateOpenApiSpec([{ id: 1 }]) as string) as Record<string, unknown>;
    const root = (spec.components as { schemas: Record<string, { type: string }> }).schemas.Root;
    expect(root.type).toBe("array");
  });
});

describe("searchJson", () => {
  const data = {
    users: [
      { id: 1, name: "Alice", active: true },
      { id: 2, name: "alice-dev", active: false },
    ],
    meta: { owner: "Alice" },
  };

  it("searches values case-insensitively by default", () => {
    const matches = searchJson(data, "alice", "value", false);
    expect(matches.length).toBeGreaterThanOrEqual(2);
    expect(matches.some((m) => m.path === "meta.owner")).toBe(true);
  });

  it("respects case sensitivity", () => {
    const loose = searchJson(data, "alice", "value", false).length;
    const strict = searchJson(data, "alice", "value", true).length;
    expect(strict).toBeLessThanOrEqual(loose);
  });

  it("searches keys", () => {
    const matches = searchJson(data, "id", "key", false);
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  it("returns zero matches for missing text", () => {
    expect(searchJson(data, "zzzz-not-here", "value", false)).toHaveLength(0);
  });

  it("handles empty query", () => {
    expect(searchJson(data, "", "value", false)).toHaveLength(0);
  });
});

describe("generateTypes", () => {
  it("types a root array of records by its first record", () => {
    const list = [
      { id: 1, email: "a@b.com" },
      { id: 2, email: "c@d.com" },
    ];
    expect(generateTypes(list, "typescript", "User")).toBe("export interface User {\n  id: number;\n  email: string;\n}");
    expect(generateTypes(list, "go", "User")).toContain("type User struct {");
  });
});

describe("integer inference", () => {
  const sample = { id: 460078, ratio: 1.5, owner: { id: 14985020 }, tags: [1, 2, 3], mixed: [1, 2.5], items: [{ n: 1 }, { n: 2 }] };
  const field = (code: string, re: RegExp) => expect(code).toMatch(re);

  it("maps whole numbers to 64-bit integer types and fractions to floats", () => {
    field(generateTypes(sample, "java"), /public long id;/);
    field(generateTypes(sample, "java"), /public double ratio;/);
    field(generateTypes(sample, "csharp"), /public long Id \{/);
    field(generateTypes(sample, "python"), /id: int\n/);
    field(generateTypes(sample, "python"), /ratio: float/);
    field(generateTypes(sample, "pydantic"), /id: int\n/);
    field(generateTypes(sample, "go"), /Id int64/);
    field(generateTypes(sample, "protobuf"), /int64 id = 1;/);
    field(generateTypes(sample, "kotlin"), /val id: Long/);
    field(generateTypes(sample, "swift"), /let id: Int\n/);
    field(generateTypes(sample, "rust"), /id: i64,/);
    field(generateTypes(sample, "zod"), /id: z\.number\(\)\.int\(\),/);
    field(generateTypes(sample, "zod"), /ratio: z\.number\(\),/);
  });

  it("treats arrays by every element: all ints stay int, any fraction goes float", () => {
    field(generateTypes(sample, "java"), /^import java\.util\.List;\n[^]*List<Long> tags;/);
    field(generateTypes(sample, "java"), /List<Double> mixed;/);
    field(generateTypes({ rows: [{ n: 1 }, { n: 2.5 }] }, "go"), /N float64/);
    field(generateTypes({ rows: [{ n: 1 }, { n: 2 }, { extra: 3 }] }, "go"), /Extra \*int64/);
  });

  it("keeps TypeScript as number", () => {
    expect(generateTypeScript(sample)).toContain("id: number;");
  });

  it("emits integer in JSON Schema only when every sample is whole", () => {
    const schema = inferJsonSchema(sample) as { properties: Record<string, { type: string; items?: { type: string } }> };
    expect(schema.properties.id.type).toBe("integer");
    expect(schema.properties.ratio.type).toBe("number");
    expect(schema.properties.tags.items?.type).toBe("integer");
    expect(schema.properties.mixed.items?.type).toBe("number");
  });
});

describe("generateTypes with keys that are not identifiers", () => {
  const data = { "soap:Body": "x", soap_Body: 1, "@_id": 2, "1st": true, ok: null, "a\"b": 1 };

  it("renames the field and keeps the original key", () => {
    const py = generateTypes(data, "pydantic");
    expect(py).toContain('    soap_Body_2: str = Field(alias="soap:Body")\n    soap_Body: int\n    id: int = Field(alias="@_id")\n    field_1st: bool = Field(alias="1st")\n    ok: Any\n    a_b: int = Field(alias="a\\"b")');
    expect(generateTypes(data, "python")).toContain('    soap_Body_2: str  # "soap:Body"');
    expect(generateTypes(data, "java")).toContain('  public String soap_Body_2; // "soap:Body"');
    expect(generateTypes(data, "kotlin")).toContain('    val soap_Body_2: String, // "soap:Body"');
    expect(generateTypes(data, "rust")).toContain('    #[serde(rename = "soap:Body")]\n    soap_Body_2: String,');
    expect(generateTypes(data, "protobuf")).toContain('  string soap_Body_2 = 1 [json_name = "soap:Body"];');
    expect(generateTypes(data, "swift")).toContain('        case soap_Body_2 = "soap:Body"\n        case soap_Body\n');
  });

  it("leaves ordinary fields as they were", () => {
    expect(generateTypes({ user_id: 1 }, "swift")).toBe("struct JsonData: Codable {\n    let user_id: Int\n}");
  });
});
