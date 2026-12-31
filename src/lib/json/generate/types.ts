import type { JsonValue } from "../core";
import { generateSql } from "./sql";
import { mergeSamples } from "./schema";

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

function inferTypeName(value: JsonValue, ints = false): string {
  if (Array.isArray(value)) {
    if (!value.length) return "unknown[]";
    return `${inferTypeName(mergeSamples(value), ints)}[]`;
  }
  if (value === null) return "null";
  if (typeof value === "object") return "Record<string, unknown>";
  if (ints && typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

export function generateTypeScript(input: JsonValue, rootName = "JsonData"): string {
  return Object.entries(collectInterfaces(input, rootName, false))
    .map(([name, fields]) => {
      const lines = fields.map((f) => `  ${/^[$A-Z_][0-9A-Z_$]*$/i.test(f.name) ? f.name : JSON.stringify(f.name)}: ${f.type};`);
      return [`export interface ${name} {`, ...lines, "}"].join("\n");
    })
    .join("\n\n");
}

export interface InterfaceField {
  name: string;
  type: string;
}

/**
 * One entry per object shape found in the sample, nested shapes first.
 * `ints` keeps whole numbers as a distinct "integer" kind for the typed-language mappers.
 */
export function collectInterfaces(
  input: JsonValue,
  rootName: string,
  ints: boolean,
): Record<string, InterfaceField[]> {
  const interfaces: Record<string, InterfaceField[]> = {};
  const usedTypeNames = new Set<string>([rootName]);

  const typeNameFromKey = (key: string): string => {
    const base = capitalize(key) || "Type";
    if (!usedTypeNames.has(base)) {
      usedTypeNames.add(base);
      return base;
    }
    let suffix = 2;
    while (usedTypeNames.has(`${base}${suffix}`)) {
      suffix += 1;
    }
    const unique = `${base}${suffix}`;
    usedTypeNames.add(unique);
    return unique;
  };

  const walk = (value: JsonValue, name: string) => {
    if (!value || typeof value !== "object" || Array.isArray(value) || interfaces[name]) return;

    const fields: InterfaceField[] = [];
    Object.entries(value as Record<string, JsonValue>).forEach(([key, nested]) => {
      if (nested && typeof nested === "object" && !Array.isArray(nested)) {
        const childName = typeNameFromKey(key);
        walk(nested, childName);
        fields.push({ name: key, type: childName });
      } else if (Array.isArray(nested) && nested[0] && typeof nested[0] === "object") {
        const childName = typeNameFromKey(key);
        walk(mergeSamples(nested), childName);
        fields.push({ name: key, type: `${childName}[]` });
      } else {
        fields.push({ name: key, type: inferTypeName(nested, ints) });
      }
    });

    interfaces[name] = fields;
  };

  // A root array of records (an API list response) is typed by its first record, like nested arrays.
  const root =
    Array.isArray(input) && input[0] && typeof input[0] === "object" ? mergeSamples(input) : input;
  walk(root, rootName);
  return interfaces;
}

export function generateTypes(
  input: JsonValue,
  language: TypeTargetLanguage,
  rootName = "JsonData",
): string {
  if (language === "typescript") {
    return generateTypeScript(input, rootName);
  }

  const interfaces = collectInterfaces(input, rootName, true);

  const mapType = (type: string): string => {
    if (language === "zod") {
      if (type.endsWith("[]")) return `z.array(${mapType(type.slice(0, -2))})`;
      if (type === "string") return "z.string()";
      if (type === "number") return "z.number()";
      if (type === "integer") return "z.number().int()";
      if (type === "boolean") return "z.boolean()";
      if (type === "null") return "z.null()";
      if (type === "Record<string, unknown>") return "z.record(z.string(), z.unknown())";
      if (type === "unknown[]") return "z.array(z.unknown())";
      return `${type}Schema`;
    }
    if (language === "pydantic") {
      if (type.endsWith("[]")) return `list[${mapType(type.slice(0, -2))}]`;
      if (type === "string") return "str";
      if (type === "number") return "float";
      if (type === "integer") return "int";
      if (type === "boolean") return "bool";
      if (type === "null") return "None";
      if (type === "Record<string, unknown>") return "dict[str, Any]";
      if (type === "unknown[]") return "list[Any]";
      return type;
    }
    if (language === "python") {
      if (type.endsWith("[]")) return `list[${mapType(type.slice(0, -2))}]`;
      if (type === "string") return "str";
      if (type === "number") return "float";
      if (type === "integer") return "int";
      if (type === "boolean") return "bool";
      if (type === "null") return "None";
      return type;
    }
    if (language === "java") {
      if (type.endsWith("[]")) return `List<${mapType(type.slice(0, -2))}>`;
      if (type === "string") return "String";
      if (type === "number") return "double";
      if (type === "integer") return "long";
      if (type === "boolean") return "boolean";
      if (type === "null") return "Object";
      return type;
    }
    if (language === "csharp") {
      if (type.endsWith("[]")) return `List<${mapType(type.slice(0, -2))}>`;
      if (type === "string") return "string";
      if (type === "number") return "double";
      if (type === "integer") return "long";
      if (type === "boolean") return "bool";
      if (type === "null") return "object?";
      return type;
    }
    if (language === "go") {
      if (type.endsWith("[]")) return `[]${mapType(type.slice(0, -2))}`;
      if (type === "string") return "string";
      if (type === "number") return "float64";
      if (type === "integer") return "int64";
      if (type === "boolean") return "bool";
      if (type === "null") return "any";
      return type;
    }
    if (language === "protobuf") {
      if (type.endsWith("[]")) return `repeated ${mapType(type.slice(0, -2))}`;
      if (type === "string") return "string";
      if (type === "number") return "double";
      if (type === "integer") return "int64";
      if (type === "boolean") return "bool";
      if (type === "null") return "string";
      return type;
    }
    if (language === "kotlin") {
      if (type.endsWith("[]")) return `List<${mapType(type.slice(0, -2))}>`;
      if (type === "string") return "String";
      if (type === "number") return "Double";
      if (type === "integer") return "Long";
      if (type === "boolean") return "Boolean";
      if (type === "null") return "Any?";
      return type;
    }
    if (language === "swift") {
      if (type.endsWith("[]")) return `[${mapType(type.slice(0, -2))}]`;
      if (type === "string") return "String";
      if (type === "number") return "Double";
      if (type === "integer") return "Int";
      if (type === "boolean") return "Bool";
      if (type === "null") return "String?";
      return type;
    }
    if (language === "rust") {
      if (type.endsWith("[]")) return `Vec<${mapType(type.slice(0, -2))}>`;
      if (type === "string") return "String";
      if (type === "number") return "f64";
      if (type === "integer") return "i64";
      if (type === "boolean") return "bool";
      if (type === "null") return "Option<String>";
      return type;
    }
    return type;
  };

  const toPascal = (value: string): string =>
    value
      .split(/[^a-zA-Z0-9]/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join("");

  const entries = Object.entries(interfaces);

  /**
   * The fields with an `id` that is a valid identifier: `soap:Body` is soap_Body. `alias` is the original key as
   * a quoted string, set only when the id differs from it.
   */
  const fieldNames = (fields: InterfaceField[]): Array<InterfaceField & { id: string; alias?: string }> => {
    const valid = language === "protobuf" ? /^[A-Za-z_]\w*$/ : /^[\p{L}_][\p{L}\p{N}_]*$/u;
    const used = new Set(fields.map((f) => f.name).filter((name) => valid.test(name)));
    return fields.map((f) => {
      if (valid.test(f.name)) return { ...f, id: f.name };
      const base = f.name.replace(language === "protobuf" ? /\W+/g : /[^\p{L}\p{N}_]+/gu, "_").replace(/^_+|_+$/g, "");
      const start = valid.test(base) ? base : base ? `field_${base}` : "field";
      let id = start;
      for (let n = 2; used.has(id); n++) id = `${start}_${n}`;
      used.add(id);
      return { ...f, id, alias: JSON.stringify(f.name) };
    });
  };

  if (language === "sql") {
    return generateSql(input, { dialect: "sqlite" });
  }

  if (language === "zod") {
    if (!entries.length) {
      return `import { z } from "zod";\n\nexport const ${rootName}Schema = z.unknown();\nexport type ${rootName} = z.infer<typeof ${rootName}Schema>;`;
    }
    // Emit nested schemas first (interfaces appear in discovery order; reverse for deps)
    const schemaBlocks = entries
      .map(
        ([name, fields]) =>
          `export const ${name}Schema = z.object({\n${fields
            .map((f) => `  ${/^[$A-Z_][0-9A-Z_$]*$/i.test(f.name) ? f.name : JSON.stringify(f.name)}: ${mapType(f.type)},`)
            .join("\n")}\n});`,
      )
      .join("\n\n");
    const typeBlocks = entries
      .map(([name]) => `export type ${name} = z.infer<typeof ${name}Schema>;`)
      .join("\n");
    return `import { z } from "zod";\n\n${schemaBlocks}\n\n${typeBlocks}`;
  }

  if (language === "pydantic") {
    if (!entries.length) {
      return `from pydantic import BaseModel\nfrom typing import Any\n\nclass ${rootName}(BaseModel):\n    pass`;
    }
    return `from pydantic import BaseModel, Field\nfrom typing import Any, Optional\n\n${entries
      .map(
        ([name, fields]) =>
          `class ${name}(BaseModel):\n${
            fields.length
              ? fieldNames(fields).map((f) => `    ${f.id}: ${mapType(f.type)}${f.alias ? ` = Field(alias=${f.alias})` : ""}`).join("\n")
              : "    pass"
          }`,
      )
      .join("\n\n")}`;
  }

  if (language === "java") {
    return entries
      .map(
        ([name, fields]) =>
          `public class ${name} {\n${fieldNames(fields)
            .map((f) => `  public ${mapType(f.type)} ${f.id};${f.alias ? ` // ${f.alias}` : ""}`)
            .join("\n")}\n}`,
      )
      .join("\n\n");
  }

  if (language === "csharp") {
    return `using System.Collections.Generic;\n\n${entries
      .map(
        ([name, fields]) =>
          `public class ${name}\n{\n${fields
            .map((f) => `    public ${mapType(f.type)} ${toPascal(f.name)} { get; set; }`)
            .join("\n")}\n}`,
      )
      .join("\n\n")}`;
  }

  if (language === "python") {
    return `from dataclasses import dataclass\n\n${entries
      .map(
        ([name, fields]) =>
          `@dataclass\nclass ${name}:\n${fieldNames(fields)
            .map((f) => `    ${f.id}: ${mapType(f.type)}${f.alias ? `  # ${f.alias}` : ""}`)
            .join("\n")}`,
      )
      .join("\n\n")}`;
  }

  if (language === "go") {
    return `package types\n\n${entries
      .map(
        ([name, fields]) =>
          `type ${name} struct {\n${fields
            .map((f) => `\t${toPascal(f.name)} ${mapType(f.type)} \`json:"${f.name}"\``)
            .join("\n")}\n}`,
      )
      .join("\n\n")}`;
  }

  if (language === "protobuf") {
    return `syntax = "proto3";\n\n${entries
      .map(
        ([name, fields]) =>
          `message ${name} {\n${fieldNames(fields)
            .map((f, idx) => `  ${mapType(f.type)} ${f.id} = ${idx + 1}${f.alias ? ` [json_name = ${f.alias}]` : ""};`)
            .join("\n")}\n}`,
      )
      .join("\n\n")}`;
  }

  if (language === "kotlin") {
    return entries
      .map(
        ([name, fields]) =>
          `data class ${name}(\n${fieldNames(fields)
            .map((f, idx) => `    val ${f.id}: ${mapType(f.type)}${idx < fields.length - 1 ? "," : ""}${f.alias ? ` // ${f.alias}` : ""}`)
            .join("\n")}\n)`,
      )
      .join("\n\n");
  }

  if (language === "swift") {
    // Swift needs every field listed once one of them is renamed.
    const codingKeys = (fields: ReturnType<typeof fieldNames>): string =>
      fields.some((f) => f.alias)
        ? `\n\n    enum CodingKeys: String, CodingKey {\n${fields.map((f) => `        case ${f.id}${f.alias ? ` = ${f.alias}` : ""}`).join("\n")}\n    }`
        : "";
    return entries
      .map(
        ([name, fields]) =>
          `struct ${name}: Codable {\n${fieldNames(fields)
            .map((f) => `    let ${f.id}: ${mapType(f.type)}`)
            .join("\n")}${codingKeys(fieldNames(fields))}\n}`,
      )
      .join("\n\n");
  }

  if (language === "rust") {
    return `use serde::{Deserialize, Serialize};\n\n${entries
      .map(
        ([name, fields]) =>
          `#[derive(Debug, Serialize, Deserialize)]\nstruct ${name} {\n${fieldNames(fields)
            .map((f) => `${f.alias ? `    #[serde(rename = ${f.alias})]\n` : ""}    ${f.id}: ${mapType(f.type)},`)
            .join("\n")}\n}`,
      )
      .join("\n\n")}`;
  }

  return generateTypeScript(input, rootName);
}

function capitalize(value: string): string {
  if (!value.length) return value;
  return value.charAt(0).toUpperCase() + value.slice(1).replace(/[^a-zA-Z0-9]/g, "");
}
