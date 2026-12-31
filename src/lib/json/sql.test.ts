import { describe, expect, it } from "vitest";
import { generateSql } from "./core";

const SAMPLE = [
  { id: 1, name: "Alice", active: true },
  { id: 2, name: "Bob", active: false },
];

describe("generateSql", () => {
  it("emits CREATE TABLE and INSERT seed rows for sqlite", () => {
    const sql = generateSql(SAMPLE, { dialect: "sqlite" });
    expect(sql).toContain("CREATE TABLE");
    expect(sql).toContain("INSERT INTO");
    expect(sql).toContain("'Alice'");
    expect(sql).toContain("'Bob'");
  });

  it("uses dialect-specific column types", () => {
    const scored = [{ id: 1, score: 9.5, active: true }];
    const sqlite = generateSql(scored, { dialect: "sqlite" });
    const postgres = generateSql(scored, { dialect: "postgres" });
    const mysql = generateSql(scored, { dialect: "mysql" });
    expect(sqlite).toContain("REAL");
    expect(postgres).toContain("DOUBLE PRECISION");
    expect(mysql).toContain("DOUBLE");
    expect(postgres).toContain("BOOLEAN");
    expect(mysql).toContain("TINYINT(1)");
  });

  it("honors a custom table name", () => {
    const sql = generateSql(SAMPLE, { dialect: "sqlite", tableName: "customers" });
    expect(sql).toContain("CREATE TABLE customers");
    expect(sql).toContain("INSERT INTO customers");
  });

  it("supports schema qualification for postgres", () => {
    const sql = generateSql(SAMPLE, { dialect: "postgres", schemaName: "public" });
    expect(sql).toContain('"public".');
  });

  it("supports backtick quoting for mysql", () => {
    const sql = generateSql(SAMPLE, { dialect: "mysql", quoteStyle: "backtick" });
    expect(sql).toContain("`");
  });

  it("handles empty arrays gracefully", () => {
    const sql = generateSql([], { dialect: "sqlite" });
    expect(sql).toContain("Unable to infer object schema");
  });

  it("handles nested objects as separate tables", () => {
    const nested = [{ id: 1, profile: { city: "NYC" } }];
    const sql = generateSql(nested, { dialect: "sqlite" });
    expect(sql).toContain("profile");
  });

  it("handles primitive roots without crashing", () => {
    const sql = generateSql(42, { dialect: "sqlite" });
    expect(typeof sql).toBe("string");
  });

  it("keeps the ids from the data and points foreign keys at them", () => {
    const sql = generateSql([{ id: 101, tags: [{ label: "x" }] }, { id: 205, tags: [] }], { dialect: "sqlite" });
    expect(sql).toContain("INSERT INTO json_data (id) VALUES (101);");
    expect(sql).toContain("INSERT INTO json_data (id) VALUES (205);");
    expect(sql).toContain("INSERT INTO tags (label, json_data_id, id) VALUES ('x', 101, 1);");
  });

  it("numbers the rows and keeps the original as source_id when ids repeat", () => {
    const sql = generateSql([{ id: 7, n: "a" }, { id: 7, n: "b" }], { dialect: "sqlite" });
    expect(sql).toContain("INSERT INTO json_data (source_id, n, id) VALUES (7, 'a', 1);");
    expect(sql).toContain("INSERT INTO json_data (source_id, n, id) VALUES (7, 'b', 2);");
  });

  it("inserts a repeated nested object once", () => {
    const author = { id: "u1", name: "Ann" };
    const sql = generateSql([{ id: 1, author }, { id: 2, author }], { dialect: "mysql" });
    expect(sql.match(/INSERT INTO author/g)).toHaveLength(1);
    expect(sql).toContain("id VARCHAR(255) PRIMARY KEY");
    expect(sql).toContain("author_id VARCHAR(255)");
  });

  it("creates columns that only appear in later rows", () => {
    const sql = generateSql([{ id: 1, score: null }, { id: 2, score: 1.5, email: "b@x.io" }], { dialect: "sqlite" });
    expect(sql).toContain("email TEXT");
    expect(sql).toContain("score REAL");
    expect(sql).toContain("'b@x.io'");
  });

  it("creates tables before the foreign keys that use them, schema included", () => {
    const sql = generateSql([{ id: 1, author: { name: "A" }, tags: [{ label: "x" }] }], {
      dialect: "postgres",
      schemaName: "app",
    });
    const at = (t: string) => sql.indexOf(`CREATE TABLE "app"."${t}"`);
    expect(at("author")).toBeGreaterThan(-1);
    expect(at("author")).toBeLessThan(at("json_data"));
    expect(at("json_data")).toBeLessThan(at("tags"));
    expect(sql).toContain('REFERENCES "app"."author"("id")');
  });

  it("quotes reserved words and gives clashing keys their own column", () => {
    const sql = generateSql([{ id: 1, order: 2, user_id: 9, user: { name: "A" } }], { dialect: "sqlite" });
    expect(sql).toContain('"order" REAL');
    expect(sql).toContain("user_id REAL");
    expect(sql).toContain("user_id_2 INTEGER");
  });

  it("renames a nested table that clashes with the custom table name", () => {
    const sql = generateSql([{ tags: [{ label: "x" }] }], { dialect: "sqlite", tableName: "tags" });
    expect(sql).toContain("CREATE TABLE tags (");
    expect(sql).toContain("CREATE TABLE tags_2 (");
  });

  it("escapes backslashes for MySQL", () => {
    expect(generateSql({ path: "C:\\new" }, { dialect: "mysql" })).toContain("'C:\\\\new'");
  });
});
