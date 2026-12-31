import Ajv from "ajv";
import { describe, expect, it } from "vitest";
import { flattenJson, generateSql, generateTypes, inferJsonSchema, unflattenJson, type JsonValue } from "@/lib/json/core";

const ROWS: JsonValue = [
  { id: 1, name: "a" },
  { id: "x", name: null, extra: 1 },
];

describe("types from records that differ", () => {
  it.each([
    ["typescript", "  id: number | string;\n  name: string | null;\n  extra?: number;"],
    ["zod", "  id: z.union([z.number().int(), z.string()]),\n  name: z.string().nullable(),\n  extra: z.number().int().optional(),"],
    ["python", "    id: int | str\n    name: str | None\n    extra: int | None = None"],
    ["pydantic", "    id: Union[int, str]\n    name: Optional[str]\n    extra: Optional[int] = None"],
    ["go", '\tId any `json:"id"`\n\tName *string `json:"name"`\n\tExtra *int64 `json:"extra,omitempty"`'],
    ["java", "  public Object id;\n  public String name;\n  public Long extra;"],
    ["csharp", "    public object Id { get; set; }\n    public string? Name { get; set; }\n    public long? Extra { get; set; }"],
    ["kotlin", "    val id: Any,\n    val name: String?,\n    val extra: Long? = null"],
    ["swift", "    let id: AnyJSON\n    let name: String?\n    let extra: Int?"],
    ["rust", "    id: serde_json::Value,\n    name: Option<String>,\n    extra: Option<i64>,"],
    ["protobuf", "  google.protobuf.Value id = 1;\n  optional string name = 2;\n  optional int64 extra = 3;"],
  ] as const)("%s says what can be missing, null or of another type", (language, fields) => {
    expect(generateTypes(ROWS, language)).toContain(fields);
  });

  it("looks at every record of a nested list and every list of a field", () => {
    const ts = generateTypes({ rows: [{ a: 1 }, { b: [1] }, { b: ["x", null] }] }, "typescript");
    expect(ts).toContain("  a?: number;\n  b?: (number | string | null)[];");
  });

  it("types a sample without records", () => {
    expect(generateTypes([1, 2], "typescript")).toBe("export type JsonData = number[];");
    expect(generateTypes("x", "zod")).toContain("export const JsonDataSchema = z.string();");
  });

  it("puts Python fields with a default last", () => {
    expect(generateTypes([{ a: 1, b: 1 }, { b: 2 }], "python")).toContain("    b: int\n    a: int | None = None");
  });

  it("keeps reserved words and clashing type names out of the code", () => {
    const data = { class: "a", string: { x: 1 } };
    expect(generateTypes(data, "python")).toContain('    class_: str  # "class"');
    expect(generateTypes(data, "java")).toContain("public class String2 {");
    expect(generateTypes(data, "kotlin")).toContain("    val `class`: String,");
    expect(generateTypes({ type: "a" }, "rust")).toContain('    #[serde(rename = "type")]\n    type_: String,');
    expect(generateTypes({ _id: "a" }, "pydantic")).toContain('    id: str = Field(alias="_id")');
  });
});

describe("inferJsonSchema", () => {
  it.each<[string, JsonValue]>([
    ["records that differ", ROWS],
    ["mixed lists", { a: [1, "x", null, { b: 1 }, { c: [] }], d: [[1], [2.5]] }],
    ["a null", null],
  ])("accepts its own sample: %s", (_name, sample) => {
    expect(new Ajv({ strict: false }).validate(inferJsonSchema(sample) as object, sample)).toBe(true);
  });

  it("requires only the fields every record has", () => {
    expect(inferJsonSchema(ROWS)).toMatchObject({ items: { required: ["id", "name"], properties: { name: { type: ["string", "null"] } } } });
  });
});

describe("generateSql", () => {
  it("stores a column with several types as text", () => {
    const sql = generateSql([{ v: 1 }, { v: "a" }, { v: true }], { dialect: "postgres" });
    expect(sql).toContain('"v" TEXT');
    expect(sql).toContain('("v", "id") VALUES (\'1\', 1);');
  });
});

describe("flatten and unflatten", () => {
  it.each<[string, JsonValue]>([
    ["empty lists and objects", { a: [], b: {}, c: [{ d: [] }] }],
    ["keys with dots and backslashes", { "a.b": 1, a: { b: 2 }, "x\\": { y: 1 }, "p\\q": 3 }],
    ["number keys that are not a list", { ports: { "80": "http", "443": "https" } }],
    ["a list at the top", [1, { a: [2, [3]] }]],
    ["an empty key", { "": { a: 1 }, a: 2 }],
  ])("round-trips %s", (_name, value) => {
    expect(unflattenJson(flattenJson(value))).toEqual(value);
  });

  it("refuses a key that is a value and a group", () => {
    expect(() => unflattenJson({ a: 1, "a.b": 2 })).toThrow(/"a\.b" clashes/);
    expect(() => unflattenJson({ "a.b": 2, a: 1 })).toThrow(/"a" clashes/);
  });
});
