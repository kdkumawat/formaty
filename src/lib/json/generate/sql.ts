import type { JsonValue } from "../core";
import { exactDigits, exactOf, isExactNumber, plainNumbers, type ExactNumber } from "../exactNumbers";
import { cellText, minifyJsonIter } from "../streaming";
import { collectInterfaces, type FieldType } from "./types";

export type SqlDialect = "sqlite" | "postgres" | "mysql";

/** Words that break an unquoted CREATE TABLE in SQLite and turn up as JSON keys. PostgreSQL and MySQL names are always quoted. */
const RESERVED = new Set(
  ("add all alter and as between by case check column constraint create cross current_date current_time " +
    "current_timestamp database default delete desc describe distinct drop else exists explain false for foreign " +
    "from function group groups having if in index inner insert interval into is join key keys kill left like limit " +
    "lock match natural not null on option or order outer partition primary range rank read references rename repeat " +
    "replace right row rows schema select set show system table then to transaction trigger true union unique update " +
    "usage use using values when where window with write").split(" "),
);

const MAX_BIGINT = BigInt("9223372036854775807");
/** An integer that fits BIGINT but not a double, such as a snowflake id. */
const isLongInteger = (v: unknown): v is ExactNumber => {
  if (!isExactNumber(v) || !/^-?[1-9]\d*$/.test(exactDigits(v))) return false;
  const n = BigInt(exactDigits(v));
  return n <= MAX_BIGINT && n >= -MAX_BIGINT;
};

type Row = Record<string, JsonValue>;
const isRecord = (v: JsonValue | undefined): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Sample rows for type inference in which a field that holds records in some places and plain values in
 * others becomes a list of unknown, which gets one JSON column. A nested table would lose the plain values.
 */
function jsonForMixed(rows: Row[]): Row[] {
  const out = rows.map((row) => new Map(Object.entries(row)));
  for (const key of new Set(rows.flatMap((row) => Object.keys(row)))) {
    const holders = out.filter((row) => row.get(key) !== undefined && row.get(key) !== null);
    const values = holders.map((row) => row.get(key)!);
    const items = values.flatMap((v) => (Array.isArray(v) ? v : [])).filter((v) => v !== null);
    if (values.every(isRecord)) {
      const nested = jsonForMixed(values);
      holders.forEach((row, i) => row.set(key, nested[i]));
    } else if (items.some(isRecord) && values.every(Array.isArray) && items.every(isRecord)) {
      const nested = jsonForMixed(items);
      let next = 0;
      holders.forEach((row, i) => {
        const count = (values[i] as JsonValue[]).filter((v) => v !== null).length;
        row.set(key, nested.slice(next, (next += count)));
      });
    } else if (items.some(isRecord) || values.some(isRecord)) {
      holders.forEach((row) => row.set(key, []));
    }
  }
  return out.map((row) => Object.fromEntries(row));
}

/** The one column type a field gets. A field seen with several types becomes text, which holds all of them. */
function columnKind(type: FieldType): string {
  if (type.kind === "ref") return type.name;
  if (type.kind === "array") return `${type.items ? columnKind(type.items) : "unknown"}[]`;
  return type.kind === "union" ? "string" : type.kind;
}

/** MySQL's default collation ignores case, accents and trailing spaces, so 'aB1' and 'ab1' are the same key. */
const mysqlKey = (id: string) => id.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trimEnd();

export interface SqlGenerateOptions {
  dialect: SqlDialect;
  /** Override the root table name (default: inferred from the root type). */
  tableName?: string;
  /** Optional schema prefix, e.g. "public" (PostgreSQL) or a database name (MySQL). */
  schemaName?: string;
  /** Identifier quoting: none, double ("name"), or backtick (`name`). Defaults per dialect. */
  quoteStyle?: "none" | "double" | "backtick";
  /** Emit explicit NULL / NOT NULL constraints based on the observed data. */
  nullable?: boolean;
  /** Include the synthetic id primary key when the data has no usable id field. */
  includeId?: boolean;
}

/**
 * Generate CREATE TABLE + INSERT seed statements from JSON for a chosen
 * SQL dialect. Type inference is heuristic - types come from the sample data
 * and are communicated in the emitted SQL (comments + explicit NULLs when
 * `nullable` is enabled) rather than overclaimed as perfect.
 */
export function generateSql(input: JsonValue, options: SqlGenerateOptions): string {
  const dialect = options.dialect;
  const toSqlIdentifier = (value: string): string => {
    const cleaned = value
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toLowerCase();
    return cleaned || "column_name";
  };

  const quoteIdent = (name: string): string => {
    if (options.quoteStyle === "backtick") return `\`${name}\``;
    if (options.quoteStyle === "double" || dialect === "postgres") return `"${name}"`;
    if (options.quoteStyle === "none") return name;
    if (dialect === "mysql") return `\`${name}\``;
    if (RESERVED.has(name) || /^\d/.test(name)) return `"${name}"`;
    return name;
  };
  const qualify = (name: string): string => {
    const schema = options.schemaName?.trim();
    const table = quoteIdent(name);
    return schema ? `${quoteIdent(schema)}.${table}` : table;
  };

  const sqlTypeByPrimitive = (type: string): string => {
    switch (dialect) {
      case "postgres":
        if (type === "number") return "DOUBLE PRECISION";
        if (type === "boolean") return "BOOLEAN";
        return "TEXT";
      case "mysql":
        if (type === "number") return "DOUBLE";
        if (type === "boolean") return "TINYINT(1)";
        return "TEXT";
      case "sqlite":
      default:
        if (type === "number") return "REAL";
        if (type === "boolean") return "INTEGER";
        return "TEXT";
    }
  };
  const arrayJsonType = (): string =>
    dialect === "postgres" ? "JSONB" : dialect === "mysql" ? "JSON" : "TEXT";
  const quoteSql = (value: unknown): string => {
    if (value === null || value === undefined) return "NULL";
    if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
    if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
    if (isExactNumber(value)) return exactDigits(value);
    const text = typeof value === "object" ? minifyJsonIter(value as JsonValue) : String(value);
    // MySQL reads a backslash inside a string as an escape.
    const escaped = (dialect === "mysql" ? text.replace(/\\/g, "\\\\") : text).replace(/'/g, "''");
    return `'${escaped}'`;
  };

  // One table per object shape. A root array is typed by all of its rows, so a column that only shows up
  // in a later row is still created.
  const rootName = "JsonData";
  const data = exactOf(input);
  const roots = (Array.isArray(data) ? data : [data]).filter(isRecord);
  const interfaces = Object.fromEntries(
    Object.entries(roots.length ? collectInterfaces(jsonForMixed(plainNumbers(roots) as Row[]), rootName, false) : {}).map(
      ([name, fields]) => [name, fields.map((f) => ({ name: f.name, type: columnKind(f.type), mixed: f.type.kind === "union" }))],
    ),
  );

  const entries = Object.entries(interfaces);
  if (!entries.length || !interfaces[rootName]) {
    return "-- Unable to infer object schema for SQL generation.\n-- Provide a JSON object or array of objects as root input.";
  }

  // The root goes first so a custom name is kept and a nested table that clashes with it is renamed.
  const tableByType = new Map<string, string>();
  const takenTables = new Set<string>();
  for (const typeName of [rootName, ...Object.keys(interfaces).filter((t) => t !== rootName)]) {
    const base = toSqlIdentifier((typeName === rootName && options.tableName?.trim()) || typeName);
    let name = base;
    for (let n = 2; takenTables.has(name); n++) name = `${base}_${n}`;
    takenTables.add(name);
    tableByType.set(typeName, name);
  }

  type ParentRef = { columnName: string; targetType: string; targetTable: string };
  type ScalarField = { fieldName: string; columnName: string; sourceType: string; mixed: boolean };
  type ObjectRef = { fieldName: string; columnName: string; targetType: string; targetTable: string };
  /** Where a table's id comes from: the data itself, or a counter (the data has none, or it can't be a key). */
  type IdPlan = { fromData: boolean; type: "int" | "bigint" | "text" };
  type PrimitiveArray = { fieldName: string; columnName: string };
  type ChildArrayRef = { fieldName: string; targetType: string; fkColumn: string };
  type TableMeta = {
    typeName: string;
    tableName: string;
    scalarFields: ScalarField[];
    objectRefs: ObjectRef[];
    primitiveArrays: PrimitiveArray[];
    parentRefs: ParentRef[];
    childArrayRefs: ChildArrayRef[];
    idField?: string;
    id: IdPlan;
    /** Column name for a key, made unique within the table. */
    claim: (name: string) => string;
  };

  const metaByType = new Map<string, TableMeta>();
  for (const [typeName, fields] of entries) {
    const tableName = tableByType.get(typeName) ?? toSqlIdentifier(typeName);
    const scalarFields: ScalarField[] = [];
    const objectRefs: ObjectRef[] = [];
    const primitiveArrays: PrimitiveArray[] = [];
    const childArrayRefs: ChildArrayRef[] = [];
    const used = new Set<string>(["id"]);
    const claim = (name: string): string => {
      let unique = name;
      for (let n = 2; used.has(unique); n++) unique = `${name}_${n}`;
      used.add(unique);
      return unique;
    };
    const isScalar = (type: string) => !type.endsWith("[]") && !interfaces[type];
    const idField = (
      fields.find((f) => f.name === "id" && isScalar(f.type)) ??
      fields.find((f) => toSqlIdentifier(f.name) === "id" && isScalar(f.type))
    )?.name;

    fields.forEach((field) => {
      const fieldType = field.type.trim();
      if (fieldType.endsWith("[]")) {
        const innerType = fieldType.slice(0, -2);
        if (interfaces[innerType]) {
          childArrayRefs.push({
            fieldName: field.name,
            targetType: innerType,
            fkColumn: `${tableName}_id`,
          });
        } else {
          primitiveArrays.push({
            fieldName: field.name,
            columnName: claim(`${toSqlIdentifier(field.name)}_json`),
          });
        }
      } else if (interfaces[fieldType]) {
        objectRefs.push({
          fieldName: field.name,
          columnName: claim(`${toSqlIdentifier(field.name)}_id`),
          targetType: fieldType,
          targetTable: tableByType.get(fieldType) ?? toSqlIdentifier(fieldType),
        });
      } else {
        scalarFields.push({
          fieldName: field.name,
          columnName: field.name === idField ? "id" : claim(toSqlIdentifier(field.name)),
          sourceType: fieldType,
          mixed: field.mixed,
        });
      }
    });

    metaByType.set(typeName, {
      typeName,
      tableName,
      scalarFields,
      objectRefs,
      primitiveArrays,
      parentRefs: [],
      childArrayRefs,
      idField,
      id: { fromData: false, type: "int" },
      claim,
    });
  }

  metaByType.forEach((meta) => {
    meta.childArrayRefs.forEach((rel) => {
      const childMeta = metaByType.get(rel.targetType);
      if (!childMeta) return;
      rel.fkColumn = childMeta.claim(rel.fkColumn);
      childMeta.parentRefs.push({
        columnName: rel.fkColumn,
        targetType: meta.typeName,
        targetTable: meta.tableName,
      });
    });
  });

  // Keep the ids from the data when they work as a primary key: all positive integers or all strings, and
  // unique. A nested object repeated as is (the same author on two posts) counts once.
  const seenIds = new Map<string, Array<{ id: JsonValue | undefined; json: string }>>();
  /** Number columns: true while every value is an integer; a long one makes the column BIGINT. */
  const wholeNumbers = new Map<ScalarField, { whole: boolean; long: boolean }>();
  const collectIds = (value: JsonValue | undefined, typeName: string) => {
    const meta = metaByType.get(typeName);
    if (!meta || !isRecord(value)) return;
    meta.scalarFields.forEach((field) => {
      const v = value[field.fieldName];
      if (field.sourceType !== "number" || v === null || v === undefined) return;
      const seen = wholeNumbers.get(field) ?? { whole: true, long: false };
      seen.long ||= isLongInteger(v);
      seen.whole &&= isLongInteger(v) || Number.isSafeInteger(v);
      wholeNumbers.set(field, seen);
    });
    if (meta.idField !== undefined) {
      const list = seenIds.get(typeName) ?? [];
      list.push({ id: value[meta.idField], json: JSON.stringify(value) });
      seenIds.set(typeName, list);
    }
    meta.objectRefs.forEach((ref) => collectIds(value[ref.fieldName], ref.targetType));
    meta.childArrayRefs.forEach((rel) => {
      const children = value[rel.fieldName];
      if (Array.isArray(children)) children.forEach((child) => collectIds(child, rel.targetType));
    });
  };
  roots.forEach((root) => collectIds(root, rootName));

  const nestedTypes = new Set([...metaByType.values()].flatMap((m) => m.objectRefs.map((r) => r.targetType)));
  seenIds.forEach((seen, typeName) => {
    const meta = metaByType.get(typeName)!;
    const allInts = seen.every(({ id }) =>
      isLongInteger(id) ? !exactDigits(id).startsWith("-") : Number.isSafeInteger(id) && (id as number) > 0,
    );
    const allText = seen.every(
      ({ id }) => typeof id === "string" && id !== "" && !isExactNumber(id) && (dialect !== "mysql" || [...id].length <= 255),
    );
    const byId = new Map<JsonValue | undefined, string>();
    const unique = seen.every(({ id, json }) => {
      const key = dialect === "mysql" && typeof id === "string" ? mysqlKey(id) : id;
      const before = byId.get(key);
      byId.set(key, json);
      return before === undefined || (nestedTypes.has(typeName) && before === json);
    });
    if ((allInts || allText) && unique) {
      const big = allInts && seen.some(({ id }) => isLongInteger(id) || (id as number) > 2147483647);
      meta.id = { fromData: true, type: allText ? "text" : big ? "bigint" : "int" };
      return;
    }
    // Not usable as a key: number the rows and keep the original value next to it.
    const field = meta.scalarFields.find((f) => f.fieldName === meta.idField)!;
    field.columnName = meta.claim("source_id");
    meta.idField = undefined;
  });

  const isReferenced = (typeName: string): boolean =>
    nestedTypes.has(typeName) || metaByType.get(typeName)!.childArrayRefs.length > 0;
  const hasIdColumn = (meta: TableMeta): boolean =>
    meta.id.fromData || options.includeId !== false || isReferenced(meta.typeName);

  const scalarColumnType = (field: ScalarField): string => {
    const seen = wholeNumbers.get(field);
    if (seen?.whole && seen.long) return dialect === "sqlite" ? "INTEGER" : "BIGINT";
    return sqlTypeByPrimitive(field.sourceType);
  };
  const idColumnType = (plan: IdPlan): string => {
    if (plan.type === "text") return dialect === "mysql" ? "VARCHAR(255)" : "TEXT";
    if (dialect === "sqlite") return "INTEGER";
    if (dialect === "postgres") return plan.type === "bigint" ? "BIGSERIAL" : "SERIAL";
    return `${plan.type === "bigint" ? "BIGINT" : "INT"} AUTO_INCREMENT`;
  };
  /** A foreign key column has the type of the id it points at. */
  const refColumnType = (typeName: string): string => {
    const plan = metaByType.get(typeName)!.id;
    if (plan.type === "text") return dialect === "mysql" ? "VARCHAR(255)" : "TEXT";
    if (plan.type === "bigint" && dialect !== "sqlite") return "BIGINT";
    return dialect === "mysql" ? "INT" : "INTEGER";
  };

  // Nullability scan: for each table column, did we ever observe a missing/null value?
  const nullableColumns = new Map<string, Set<string>>();
  if (options.nullable) {
    const observe = (value: JsonValue, typeName: string) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return;
      const meta = metaByType.get(typeName);
      if (!meta) return;
      const set = nullableColumns.get(typeName) ?? new Set<string>();
      nullableColumns.set(typeName, set);
      const obj = value as Record<string, JsonValue>;
      meta.scalarFields.forEach((field) => {
        const v = obj[field.fieldName];
        if (v === null || v === undefined) set.add(field.columnName);
      });
      meta.primitiveArrays.forEach((field) => {
        if (!Array.isArray(obj[field.fieldName])) set.add(field.columnName);
      });
      meta.objectRefs.forEach((ref) => {
        const nested = obj[ref.fieldName];
        if (!isRecord(nested)) set.add(ref.columnName);
        observe(nested, ref.targetType);
      });
      meta.childArrayRefs.forEach((rel) => {
        const children = obj[rel.fieldName];
        if (!Array.isArray(children)) {
          set.add(rel.fkColumn);
          return;
        }
        children.forEach((child) => observe(child, rel.targetType));
      });
    };
    roots.forEach((root) => observe(root, rootName));
  }

  const nullability = (typeName: string, columnName: string): string => {
    if (!options.nullable) return "";
    if (nullableColumns.get(typeName)?.has(columnName)) return " NULL";
    return " NOT NULL";
  };

  // A table must exist before a foreign key can point at it: nested objects, then the table, then its lists.
  const ordered: TableMeta[] = [];
  const order = (typeName: string) => {
    const meta = metaByType.get(typeName)!;
    meta.objectRefs.forEach((ref) => order(ref.targetType));
    ordered.push(meta);
    meta.childArrayRefs.forEach((rel) => order(rel.targetType));
  };
  order(rootName);

  const createTableStatements = ordered.map((meta) => {
    const columns: string[] = [];
    if (hasIdColumn(meta)) columns.push(`${quoteIdent("id")} ${idColumnType(meta.id)} PRIMARY KEY`);
    meta.scalarFields.forEach((field) => {
      if (field.columnName === "id") return;
      columns.push(
        `${quoteIdent(field.columnName)} ${scalarColumnType(field)}${nullability(meta.typeName, field.columnName)}`,
      );
    });
    meta.objectRefs.forEach((ref) => {
      columns.push(
        `${quoteIdent(ref.columnName)} ${refColumnType(ref.targetType)}${nullability(meta.typeName, ref.columnName)}`,
      );
    });
    meta.primitiveArrays.forEach((field) => {
      columns.push(
        `${quoteIdent(field.columnName)} ${arrayJsonType()}${nullability(meta.typeName, field.columnName)}`,
      );
    });
    meta.parentRefs.forEach((ref) => {
      columns.push(`${quoteIdent(ref.columnName)} ${refColumnType(ref.targetType)}`);
    });

    const foreignKeys: string[] = [];
    meta.objectRefs.forEach((ref) => {
      foreignKeys.push(`FOREIGN KEY (${quoteIdent(ref.columnName)}) REFERENCES ${qualify(ref.targetTable)}(${quoteIdent("id")})`);
    });
    meta.parentRefs.forEach((ref) => {
      foreignKeys.push(`FOREIGN KEY (${quoteIdent(ref.columnName)}) REFERENCES ${qualify(ref.targetTable)}(${quoteIdent("id")})`);
    });

    const body = [...columns, ...foreignKeys].map((line) => `  ${line}`).join(",\n");
    const inferred = meta.scalarFields.length
      ? `\n  -- inferred types: ${meta.scalarFields.map((f) => `${f.columnName}: ${f.sourceType}`).join(", ")}`
      : "";
    return `CREATE TABLE ${qualify(meta.tableName)} (\n${body}${inferred}\n);`;
  });

  const insertedIds = new Map<string, Set<JsonValue>>();
  const idCounterByTable = new Map<string, number>();
  const insertStatements: string[] = [];
  const nextId = (tableName: string): number => {
    const next = (idCounterByTable.get(tableName) ?? 0) + 1;
    idCounterByTable.set(tableName, next);
    return next;
  };

  const insertEntity = (
    value: JsonValue,
    typeName: string,
    inheritedRefs: Record<string, string | number> = {},
  ): string | number | null => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const meta = metaByType.get(typeName);
    if (!meta) return null;

    const ownId = meta.id.fromData ? ((value as Record<string, JsonValue>)[meta.idField!] as string | number) : null;
    if (ownId !== null) {
      const done = insertedIds.get(typeName) ?? new Set<JsonValue>();
      insertedIds.set(typeName, done);
      if (done.has(ownId)) return ownId;
      done.add(ownId);
    }

    const row: Record<string, unknown> = {};
    meta.scalarFields.forEach((field) => {
      const v = (value as Record<string, JsonValue>)[field.fieldName] ?? null;
      // Written as text to match the column.
      row[field.columnName] = field.mixed && v !== null ? cellText(v) : v;
    });
    meta.primitiveArrays.forEach((field) => {
      const current = (value as Record<string, JsonValue>)[field.fieldName];
      row[field.columnName] = current === null || current === undefined ? null : minifyJsonIter(current);
    });
    meta.objectRefs.forEach((ref) => {
      const nested = (value as Record<string, JsonValue>)[ref.fieldName];
      const nestedId = insertEntity(nested, ref.targetType);
      row[ref.columnName] = nestedId;
    });
    Object.entries(inheritedRefs).forEach(([columnName, id]) => {
      row[columnName] = id;
    });

    const id = ownId ?? nextId(meta.tableName);
    if (hasIdColumn(meta)) row.id = id;
    const columns = Object.keys(row);
    const values = columns.map((column) => quoteSql(row[column]));
    insertStatements.push(
      `INSERT INTO ${qualify(meta.tableName)} (${columns.map(quoteIdent).join(", ")}) VALUES (${values.join(", ")});`,
    );

    meta.childArrayRefs.forEach((rel) => {
      const children = (value as Record<string, JsonValue>)[rel.fieldName];
      if (!Array.isArray(children)) return;
      children.forEach((child) => {
        insertEntity(child, rel.targetType, { [rel.fkColumn]: id });
      });
    });

    return id;
  };

  roots.forEach((root) => insertEntity(root, rootName));

  return [
    `-- Auto-generated SQL schema and seed data (${dialect})`,
    "",
    "-- CREATE TABLE",
    ...createTableStatements,
    "",
    "-- INSERT DATA",
    ...insertStatements,
  ].join("\n");
}
