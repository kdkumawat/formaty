import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_TOOL_ROUTES } from "./seo";
import { UTIL_ROUTES } from "./seoUtils";
import { TOOL_COUNT, TOOL_INDEX, UTIL_COUNT } from "./toolIndex";
import { searchTools } from "./toolSearch";
import { TOUR_STEPS } from "./tourSteps";

const all = TOOL_INDEX.flatMap((g) => g.items);
const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."))
  .map((f) => ({ file: f, text: readFileSync(join("src", f), "utf8") }));
const find = (q: string) => searchTools(TOOL_INDEX, q).flatMap((g) => g.items.map((i) => i.href));

describe("tool index", () => {
  it("lists every tool page exactly once", () => {
    const want = [...ALL_TOOL_ROUTES.map((r) => `/${r}`), "/utils/instant", ...UTIL_ROUTES.map((r) => `/utils/${r}`)];
    expect(all.map((i) => i.href).sort()).toEqual(want.sort());
  });

  it("counts what the pages list", () => {
    expect(TOOL_COUNT).toBe(all.length);
    expect(UTIL_COUNT).toBe(TOOL_INDEX.at(-1)!.items.length);
  });

  it("describes each tool in one short line", () => {
    for (const i of all) {
      expect(i.desc, i.href).toMatch(/\.$/);
      expect(i.desc.length, i.href).toBeLessThanOrEqual(60);
    }
  });

  it("leaves no typed-in tool count in the site's copy", () => {
    // The changelog records what was true at the time.
    const typed = sources
      .filter((s) => !s.file.includes("changelog"))
      .flatMap((s) => [...s.text.matchAll(/\b\d{2,}\+? (?:free |online |developer |small )*(?:tools|utils|utilities)\b/g)].map((m) => `${s.file}: ${m[0]}`));
    expect(typed).toEqual([]);
  });
});

describe("searchTools", () => {
  it("keeps everything for an empty query", () => {
    expect(searchTools(TOOL_INDEX, "  ")).toBe(TOOL_INDEX);
  });

  it("matches the start of words, in any order and case", () => {
    expect(find("YAML json")).toContain("/json-to-yaml");
    expect(find("dupl")).toContain("/find-duplicates-in-list");
    expect(find("c#")).toEqual(["/json-to-csharp"]);
    expect(find("yml")).toContain("/yaml-to-json");
    expect(find("epoch")).toEqual(["/utils/instant"]);
    expect(find("guid")).toEqual(["/utils/uuid-generator"]);
  });

  it("drops empty groups, and finds nothing for nonsense", () => {
    expect(searchTools(TOOL_INDEX, "jwt").map((g) => g.title)).toEqual(["Utils"]);
    expect(find("zzzz")).toEqual([]);
  });
});

describe("welcome tour", () => {
  it("has three steps that point at something in the workspace", () => {
    expect(TOUR_STEPS).toHaveLength(3);
    for (const s of TOUR_STEPS) expect(sources.some((f) => f.text.includes(`data-tour="${s.target}"`)), s.id).toBe(true);
  });
});
