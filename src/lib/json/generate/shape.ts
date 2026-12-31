import type { JsonValue } from "../core";

export type ScalarKind = "string" | "number" | "integer" | "boolean";

/** Everything seen at one place in the sample data, over all the samples of it. */
export interface Shape {
  /** In the order first seen. "integer" only when every number seen is whole. */
  scalars: ScalarKind[];
  /** A null was seen. */
  nullable: boolean;
  /** Set when an object was seen. A field is optional when some of those objects lack it. */
  fields?: Map<string, { shape: Shape; optional: boolean }>;
  /** Set when a list was seen: the shape of its items, or null when every list was empty. */
  items?: Shape | null;
}

const isRecord = (v: JsonValue): v is Record<string, JsonValue> => v !== null && typeof v === "object" && !Array.isArray(v);

/** One shape that every sample fits. */
export function shapeOf(samples: JsonValue[]): Shape {
  const scalars = new Set<ScalarKind>();
  const records: Record<string, JsonValue>[] = [];
  const lists: JsonValue[][] = [];
  let nullable = false;
  for (const value of samples) {
    if (value === null || value === undefined) nullable = true;
    else if (Array.isArray(value)) lists.push(value);
    else if (isRecord(value)) records.push(value);
    else scalars.add(typeof value === "number" ? (Number.isInteger(value) ? "integer" : "number") : (typeof value as ScalarKind));
  }
  if (scalars.has("number")) scalars.delete("integer");

  const shape: Shape = { scalars: [...scalars], nullable };
  if (records.length) {
    const seen = new Map<string, JsonValue[]>();
    for (const record of records) {
      for (const [key, value] of Object.entries(record)) {
        const values = seen.get(key);
        if (values) values.push(value);
        else seen.set(key, [value]);
      }
    }
    shape.fields = new Map([...seen].map(([key, values]) => [key, { shape: shapeOf(values), optional: values.length < records.length }]));
  }
  if (lists.length) {
    const items = lists.flat() as JsonValue[];
    shape.items = items.length ? shapeOf(items) : null;
  }
  return shape;
}
