import type { JsonValue } from "../core";
import { shapeOf, type Shape } from "./shape";

/** A JSON Schema that the sample itself passes: only fields every record has are required, and a field seen with several types allows them all. */
export function inferJsonSchema(input: JsonValue): JsonValue {
  return schemaOf(shapeOf([input]));
}

function schemaOf(shape: Shape): JsonValue {
  const types: string[] = [...shape.scalars];
  if (shape.fields) types.push("object");
  if (shape.items !== undefined) types.push("array");
  if (shape.nullable) types.push("null");
  const schema: Record<string, JsonValue> = { type: types.length === 1 ? types[0] : types };
  if (shape.fields) {
    const fields = [...shape.fields];
    schema.properties = Object.fromEntries(fields.map(([key, field]) => [key, schemaOf(field.shape)]));
    schema.required = fields.filter(([, field]) => !field.optional).map(([key]) => key);
    schema.additionalProperties = true;
  }
  if (shape.items !== undefined) schema.items = shape.items ? schemaOf(shape.items) : {};
  return schema;
}

/**
 * Generate a minimal but valid OpenAPI 3.1 spec from a JSON value: the inferred
 * JSON Schema is exposed as `components.schemas.Root` and referenced by a
 * default `GET /` path (overridable via opts). Best-effort - never claims to
 * recover real endpoint semantics from data alone.
 */
export function generateOpenApiSpec(
  input: JsonValue,
  opts?: { title?: string; version?: string; path?: string },
): string {
  const schema = inferJsonSchema(input);
  const path = opts?.path?.trim().startsWith("/") ? opts.path.trim() : "/";
  const spec = {
    openapi: "3.1.0",
    info: {
      title: opts?.title?.trim() || "API",
      version: opts?.version?.trim() || "1.0.0",
    },
    paths: {
      [path]: {
        get: {
          responses: {
            "200": {
              description: "OK",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/Root" },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Root: schema,
      },
    },
  };
  return JSON.stringify(spec, null, 2);
}
