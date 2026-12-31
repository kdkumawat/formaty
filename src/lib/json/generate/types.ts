import type { JsonValue } from "../core";
import { generateSql } from "./sql";
import { shapeOf, type Shape } from "./shape";

export type TypeTargetLanguage =
  | "typescript"
  | "zod"
  | "java"
  | "csharp"
  | "python"
  | "pydantic"
  | "go"
  | "protobuf"
  | "kotlin"
  | "swift"
  | "rust"
  | "sql";

export type FieldType = { nullable: boolean } & (
  | { kind: "string" | "number" | "integer" | "boolean" }
  /** Only null was seen. */
  | { kind: "null" }
  /** An object without a type of its own (it sits in a list of lists). */
  | { kind: "record" }
  | { kind: "ref"; name: string }
  /** `items` is null when every list was empty. */
  | { kind: "array"; items: FieldType | null }
  | { kind: "union"; of: FieldType[] }
);

export interface InterfaceField {
  name: string;
  type: FieldType;
  /** Some records lack this field. */
  optional: boolean;
}

/** Names the generated code itself uses: a data type called one of these would break it. */
const TAKEN_TYPE_NAMES =
  "Any AnyJSON BaseModel Bool Boolean Codable CodingKey Decoder Deserialize Dictionary Double Encoder Field Int List Long Map Object Option Optional Record Self Serialize String Union Vec".split(" ");

/**
 * One entry per object shape found in the sample, nested shapes first. A root list of records is described by
 * the shape its records share.
 * `ints` keeps whole numbers as a distinct "integer" kind for the typed-language mappers.
 */
export function collectInterfaces(
  input: JsonValue,
  rootName: string,
  ints: boolean,
  takenNames: string[] = [],
): Record<string, InterfaceField[]> {
  const interfaces: Record<string, InterfaceField[]> = {};
  const usedTypeNames = new Set<string>([rootName, ...takenNames]);

  const typeNameFromKey = (key: string): string => {
    const base = typeName(key);
    let unique = base;
    for (let n = 2; usedTypeNames.has(unique); n++) unique = `${base}${n}`;
    usedTypeNames.add(unique);
    return unique;
  };

  /** `named`: an object here gets a type named after `key`. */
  const typeOf = (shape: Shape, key: string, named: boolean): FieldType => {
    const options: FieldType[] = shape.scalars.map((s) => ({ kind: s === "integer" && !ints ? "number" : s, nullable: false }));
    if (shape.fields) {
      if (named) {
        const name = typeNameFromKey(key);
        walk(shape.fields, name);
        options.push({ kind: "ref", name, nullable: false });
      } else options.push({ kind: "record", nullable: false });
    }
    if (shape.items !== undefined) {
      // A list directly inside a list is not named.
      const inList = named && !(shape.items?.items !== undefined);
      options.push({ kind: "array", items: shape.items && typeOf(shape.items, key, inList), nullable: false });
    }
    if (!options.length) return { kind: "null", nullable: true };
    if (options.length === 1) return { ...options[0], nullable: shape.nullable };
    return { kind: "union", of: options, nullable: shape.nullable };
  };

  const walk = (fields: NonNullable<Shape["fields"]>, name: string) => {
    interfaces[name] = [];
    const list = [...fields].map(([key, field]) => ({ name: key, type: typeOf(field.shape, key, true), optional: field.optional }));
    delete interfaces[name];
    interfaces[name] = list; // after the types it uses
  };

  const root = shapeOf(Array.isArray(input) ? input : [input]);
  if (root.fields) walk(root.fields, rootName);
  return interfaces;
}

/** Words that can't name a field. TypeScript, Zod, Go, C# and Protobuf output never needs these. */
const RESERVED: Partial<Record<TypeTargetLanguage, Set<string>>> = Object.fromEntries(
  Object.entries({
    python:
      "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield",
    java:
      "abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for goto if implements import instanceof int interface long native new null package private protected public return short static strictfp super switch synchronized this throw throws transient true try void volatile while _",
    kotlin:
      "as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while",
    swift:
      "Any Self as associatedtype break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func guard if import in init inout internal is let nil operator precedencegroup private protocol public repeat rethrows return self static struct subscript super switch throw throws true try typealias var where while",
    rust:
      "Self abstract as async await become box break const continue crate do dyn else enum extern false final fn for gen if impl in let loop macro match mod move mut override priv pub ref return self static struct super trait true try type typeof union unsafe unsized use virtual where while yield",
  }).map(([language, words]) => [language, new Set(words.split(" "))]),
);
RESERVED.pydantic = RESERVED.python;

/** The type for a field, before anything that says it may be null or missing. */
type Render = (type: FieldType) => string;

const propertyName = (name: string) => (/^[$A-Z_][0-9A-Z_$]*$/i.test(name) ? name : JSON.stringify(name));

const tsType: Render = (type) => {
  const base = (() => {
    switch (type.kind) {
      case "integer":
        return "number";
      case "record":
        return "Record<string, unknown>";
      case "ref":
        return type.name;
      case "array": {
        const item = type.items ? tsType(type.items) : "unknown";
        return / \| /.test(item) ? `(${item})[]` : `${item}[]`;
      }
      case "union":
        return type.of.map(tsType).join(" | ");
      default:
        return type.kind;
    }
  })();
  return type.nullable && type.kind !== "null" ? `${base} | null` : base;
};

const zodType: Render = (type) => {
  const base = (() => {
    switch (type.kind) {
      case "integer":
        return "z.number().int()";
      case "record":
        return "z.record(z.string(), z.unknown())";
      case "ref":
        return `${type.name}Schema`;
      case "array":
        return `z.array(${type.items ? zodType(type.items) : "z.unknown()"})`;
      case "union":
        return `z.union([${type.of.map(zodType).join(", ")}])`;
      default:
        return `z.${type.kind}()`;
    }
  })();
  return type.nullable && type.kind !== "null" ? `${base}.nullable()` : base;
};

/** How one of the class-based languages spells types. */
interface Spelling {
  string: string;
  number: string;
  integer: string;
  boolean: string;
  /** Any value at all: only nulls seen, or a mix the language has no type for. */
  any: string;
  record: string;
  list: (item: string) => string;
  /** The type when it may also be null. */
  orNull: (type: string, kind: FieldType["kind"]) => string;
  union?: (types: string[]) => string;
  /** Spelling inside a list, where it differs. */
  boxed?: Partial<Record<FieldType["kind"], string>>;
}

const anyIsNullable = (suffix: string) => (type: string) => (type.endsWith(suffix) ? type : `${type}${suffix}`);
const JAVA_BOXED = { number: "Double", integer: "Long", boolean: "Boolean" } as const;
const pythonBase = { string: "str", number: "float", integer: "int", boolean: "bool", any: "Any", record: "dict[str, Any]", list: (i: string) => `list[${i}]` };
const optionalAny = (wrap: (type: string) => string) => (type: string) => (type === "Any" ? type : wrap(type));

const SPELLING = {
  python: { ...pythonBase, orNull: optionalAny((t) => `${t} | None`), union: (t) => t.join(" | ") },
  pydantic: { ...pythonBase, orNull: optionalAny((t) => `Optional[${t}]`), union: (t) => `Union[${t.join(", ")}]` },
  java: {
    string: "String", number: "double", integer: "long", boolean: "boolean", any: "Object", record: "Map<String, Object>",
    list: (i) => `List<${i}>`,
    orNull: (t, kind) => JAVA_BOXED[kind as keyof typeof JAVA_BOXED] ?? t,
    boxed: JAVA_BOXED,
  },
  csharp: {
    string: "string", number: "double", integer: "long", boolean: "bool", any: "object", record: "Dictionary<string, object>",
    list: (i) => `List<${i}>`, orNull: anyIsNullable("?"),
  },
  go: {
    string: "string", number: "float64", integer: "int64", boolean: "bool", any: "any", record: "map[string]any",
    list: (i) => `[]${i}`,
    // Slices, maps and any can hold nil already.
    orNull: (t) => (/^(\[\]|map\[|\*|any$)/.test(t) ? t : `*${t}`),
  },
  kotlin: {
    string: "String", number: "Double", integer: "Long", boolean: "Boolean", any: "Any", record: "Map<String, Any?>",
    list: (i) => `List<${i}>`, orNull: anyIsNullable("?"),
  },
  swift: {
    string: "String", number: "Double", integer: "Int", boolean: "Bool", any: "AnyJSON", record: "[String: AnyJSON]",
    list: (i) => `[${i}]`, orNull: anyIsNullable("?"),
  },
  rust: {
    string: "String", number: "f64", integer: "i64", boolean: "bool", any: "serde_json::Value",
    record: "serde_json::Map<String, serde_json::Value>",
    list: (i) => `Vec<${i}>`, orNull: (t) => (t.startsWith("Option<") ? t : `Option<${t}>`),
  },
} satisfies Record<string, Spelling>;

function spell(type: FieldType, how: Spelling, inList = false): string {
  if (type.kind === "null") return how.orNull(how.any, "union");
  const base =
    (inList ? how.boxed?.[type.kind] : undefined) ??
    (type.kind === "ref"
      ? type.name
      : type.kind === "array"
        ? how.list(type.items ? spell(type.items, how, true) : how.any)
        : type.kind === "union"
          ? how.union
            ? how.union(type.of.map((t) => spell(t, how)))
            : how.any
          : how[type.kind]);
  return type.nullable ? how.orNull(base, type.kind) : base;
}

function protoType(type: FieldType, optional: boolean): string {
  if (type.kind === "array") {
    const item = type.items;
    // A list can't hold null, another list or a mix.
    if (!item || item.nullable || item.kind === "array" || item.kind === "union") return "google.protobuf.ListValue";
    return `repeated ${protoType(item, false)}`;
  }
  if (type.kind === "null" || type.kind === "union") return "google.protobuf.Value";
  if (type.kind === "record") return "google.protobuf.Struct";
  const base = type.kind === "ref" ? type.name : { string: "string", number: "double", integer: "int64", boolean: "bool" }[type.kind];
  return optional || type.nullable ? `optional ${base}` : base;
}

/** Swift has no ready-made type for "any JSON value" that Codable accepts. */
const SWIFT_ANY_JSON = `enum AnyJSON: Codable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([AnyJSON])
    case object([String: AnyJSON])

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let v = try? value.decode(Bool.self) { self = .bool(v) }
        else if let v = try? value.decode(Double.self) { self = .number(v) }
        else if let v = try? value.decode(String.self) { self = .string(v) }
        else if let v = try? value.decode([AnyJSON].self) { self = .array(v) }
        else { self = .object(try value.decode([String: AnyJSON].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .null: try value.encodeNil()
        case .bool(let v): try value.encode(v)
        case .number(let v): try value.encode(v)
        case .string(let v): try value.encode(v)
        case .array(let v): try value.encode(v)
        case .object(let v): try value.encode(v)
        }
    }
}`;

export function generateTypeScript(input: JsonValue, rootName = "JsonData"): string {
  const entries = Object.entries(collectInterfaces(input, rootName, false, ["Record"]));
  if (!entries.length) return `export type ${rootName} = ${tsType(plainType(input, false))};`;
  return entries
    .map(([name, fields]) => {
      const lines = fields.map((f) => `  ${propertyName(f.name)}${f.optional ? "?" : ""}: ${tsType(f.type)};`);
      return [`export interface ${name} {`, ...lines, "}"].join("\n");
    })
    .join("\n\n");
}

/** The type of a sample without records, such as a list of numbers. */
function plainType(input: JsonValue, ints: boolean): FieldType {
  return collectInterfaces({ value: [input] }, "", ints)[""].map((f) => (f.type.kind === "array" ? f.type.items : null))[0] ?? { kind: "null", nullable: true };
}

export function generateTypes(input: JsonValue, language: TypeTargetLanguage, rootName = "JsonData"): string {
  if (language === "typescript") return generateTypeScript(input, rootName);
  if (language === "sql") return generateSql(input, { dialect: "sqlite" });

  const entries = Object.entries(collectInterfaces(input, rootName, true, TAKEN_TYPE_NAMES));

  if (language === "zod") {
    const typeLine = (name: string) => `export type ${name} = z.infer<typeof ${name}Schema>;`;
    if (!entries.length) {
      return `import { z } from "zod";\n\nexport const ${rootName}Schema = ${zodType(plainType(input, true))};\n${typeLine(rootName)}`;
    }
    const schemas = entries.map(
      ([name, fields]) =>
        `export const ${name}Schema = z.object({\n${fields
          .map((f) => `  ${propertyName(f.name)}: ${zodType(f.type)}${f.optional ? ".optional()" : ""},`)
          .join("\n")}\n});`,
    );
    return `import { z } from "zod";\n\n${schemas.join("\n\n")}\n\n${entries.map(([name]) => typeLine(name)).join("\n")}`;
  }

  /**
   * The fields with an `id` that is a valid identifier: `soap:Body` is soap_Body. `alias` is the original key as
   * a quoted string, set only when the id differs from it.
   */
  const fieldNames = (fields: InterfaceField[]): Array<InterfaceField & { id: string; alias?: string }> => {
    const pattern = language === "protobuf" ? /^[A-Za-z_]\w*$/ : /^[\p{L}_][\p{L}\p{N}_]*$/u;
    // Kotlin and Swift take a reserved word in backticks, which keeps the key as it is.
    const backticks = language === "kotlin" || language === "swift";
    const reserved = (name: string) => RESERVED[language]?.has(name) ?? false;
    // Pydantic treats a leading underscore (Mongo's _id) as private and refuses it as a field.
    const valid = (name: string) => pattern.test(name) && !(language === "pydantic" && name.startsWith("_")) && (backticks || !reserved(name));
    const used = new Set(fields.map((f) => f.name).filter(valid));
    return fields.map((f) => {
      if (valid(f.name)) return { ...f, id: backticks && reserved(f.name) ? `\`${f.name}\`` : f.name };
      const base = f.name.replace(language === "protobuf" ? /\W+/g : /[^\p{L}\p{N}_]+/gu, "_").replace(/^_+|_+$/g, "");
      const start = reserved(base) ? `${base}_` : pattern.test(base) ? base : base ? `field_${base}` : "field";
      let id = start;
      for (let n = 2; used.has(id); n++) id = `${start}_${n}`;
      used.add(id);
      return { ...f, id, alias: JSON.stringify(f.name) };
    });
  };

  /** Go and C# field names: PascalCase, valid and unique. */
  const pascalNames = (fields: InterfaceField[]): string[] => {
    const used = new Set<string>();
    return fields.map((f) => {
      const pascal = f.name
        .split(/[^a-zA-Z0-9]/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join("");
      const base = /^[A-Z]/.test(pascal) ? pascal : `Field${pascal}`;
      let name = base;
      for (let n = 2; used.has(name); n++) name = `${base}${n}`;
      used.add(name);
      return name;
    });
  };

  if (language === "protobuf") {
    const body = entries
      .map(
        ([name, fields]) =>
          `message ${name} {\n${fieldNames(fields)
            .map((f, idx) => `  ${protoType(f.type, f.optional)} ${f.id} = ${idx + 1}${f.alias ? ` [json_name = ${f.alias}]` : ""};`)
            .join("\n")}\n}`,
      )
      .join("\n\n");
    const imports = body.includes("google.protobuf.") ? `import "google/protobuf/struct.proto";\n\n` : "";
    return `syntax = "proto3";\n\n${imports}${body}`;
  }

  const spelling: Spelling = SPELLING[language];
  /** The field's type; a field some records lack may be null too. */
  const typeOf = (f: InterfaceField): string => spell(f.optional ? { ...f.type, nullable: true } : f.type, spelling);

  switch (language) {
    case "pydantic": {
      if (!entries.length) return `from pydantic import BaseModel\nfrom typing import Any\n\nclass ${rootName}(BaseModel):\n    pass`;
      const body = entries
        .map(
          ([name, fields]) =>
            `class ${name}(BaseModel):\n${
              fieldNames(fields)
                .map((f) => {
                  const value = f.alias ? `Field(${f.optional ? "default=None, " : ""}alias=${f.alias})` : f.optional ? "None" : "";
                  return `    ${f.id}: ${typeOf(f)}${value && ` = ${value}`}`;
                })
                .join("\n") || "    pass"
            }`,
        )
        .join("\n\n");
      return `from pydantic import BaseModel, Field\nfrom typing import Any, Optional${body.includes("Union[") ? ", Union" : ""}\n\n${body}`;
    }

    case "python": {
      const body = entries
        .map(
          ([name, fields]) =>
            `@dataclass\nclass ${name}:\n${
              fieldNames(fields)
                // A dataclass field with a default can't come before one without.
                .sort((a, b) => Number(a.optional) - Number(b.optional))
                .map((f) => `    ${f.id}: ${typeOf(f)}${f.optional ? " = None" : ""}${f.alias ? `  # ${f.alias}` : ""}`)
                .join("\n") || "    pass"
            }`,
        )
        .join("\n\n");
      return `from dataclasses import dataclass\n${/\bAny\b/.test(body) ? "from typing import Any\n" : ""}\n${body}`;
    }

    case "java": {
      const body = entries
        .map(
          ([name, fields]) =>
            `public class ${name} {\n${fieldNames(fields)
              .map((f) => `  public ${typeOf(f)} ${f.id};${f.alias ? ` // ${f.alias}` : ""}`)
              .join("\n")}\n}`,
        )
        .join("\n\n");
      const imports = ["List", "Map"].filter((t) => body.includes(`${t}<`)).map((t) => `import java.util.${t};\n`);
      return `${imports.length ? `${imports.join("")}\n` : ""}${body}`;
    }

    case "csharp":
      return `using System.Collections.Generic;\n\n${entries
        .map(([name, fields]) => {
          const names = pascalNames(fields);
          return `public class ${name}\n{\n${fields.map((f, i) => `    public ${typeOf(f)} ${names[i]} { get; set; }`).join("\n")}\n}`;
        })
        .join("\n\n")}`;

    case "go":
      return `package types\n\n${entries
        .map(([name, fields]) => {
          const names = pascalNames(fields);
          return `type ${name} struct {\n${fields
            .map((f, i) => `\t${names[i]} ${typeOf(f)} \`json:"${f.name}${f.optional ? ",omitempty" : ""}"\``)
            .join("\n")}\n}`;
        })
        .join("\n\n")}`;

    case "kotlin":
      return entries
        .map(
          ([name, fields]) =>
            // A data class needs at least one field.
            !fields.length ? `class ${name}` : `data class ${name}(\n${fieldNames(fields)
              .map(
                (f, idx) =>
                  `    val ${f.id}: ${typeOf(f)}${f.optional ? " = null" : ""}${idx < fields.length - 1 ? "," : ""}${f.alias ? ` // ${f.alias}` : ""}`,
              )
              .join("\n")}\n)`,
        )
        .join("\n\n");

    case "swift": {
      // Swift needs every field listed once one of them is renamed.
      const codingKeys = (fields: ReturnType<typeof fieldNames>): string =>
        fields.some((f) => f.alias)
          ? `\n\n    enum CodingKeys: String, CodingKey {\n${fields.map((f) => `        case ${f.id}${f.alias ? ` = ${f.alias}` : ""}`).join("\n")}\n    }`
          : "";
      const body = entries
        .map(([name, fields]) => {
          const named = fieldNames(fields);
          return `struct ${name}: Codable {\n${named.map((f) => `    let ${f.id}: ${typeOf(f)}`).join("\n")}${codingKeys(named)}\n}`;
        })
        .join("\n\n");
      return body.includes("AnyJSON") ? `${body}\n\n${SWIFT_ANY_JSON}` : body;
    }

    case "rust":
      return `use serde::{Deserialize, Serialize};\n\n${entries
        .map(
          ([name, fields]) =>
            `#[derive(Debug, Serialize, Deserialize)]\nstruct ${name} {\n${fieldNames(fields)
              .map((f) => `${f.alias ? `    #[serde(rename = ${f.alias})]\n` : ""}    ${f.id}: ${typeOf(f)},`)
              .join("\n")}\n}`,
        )
        .join("\n\n")}`;
  }
}

function typeName(key: string): string {
  const name = key.replace(/[^a-zA-Z0-9]/g, "");
  if (!name) return "Type";
  return /^\d/.test(name) ? `Type${name}` : name.charAt(0).toUpperCase() + name.slice(1);
}
