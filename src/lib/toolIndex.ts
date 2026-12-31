import { ALL_TOOL_ROUTES, TOOL_PAGES, type ToolRoute } from "./seo";
import { INSTANT_PAGE } from "./seoInstant";
import { UTIL_PAGES, UTIL_ROUTES } from "./seoUtils";

/** Utilities with a page of their own, the time zone tool included: what /utils lists. */
export const UTIL_COUNT = UTIL_ROUTES.length + 1;
/** Every tool with a page of its own: what /tools lists. The one number to show anywhere on the site. */
export const TOOL_COUNT = ALL_TOOL_ROUTES.length + UTIL_COUNT;

/** What each tool does, in one line. The longer descriptions in seo.ts are written for search engines. */
const TOOL_BLURBS: Record<ToolRoute, string> = {
  "json-formatter": "Indent, minify and validate JSON.",
  "json-viewer": "Browse JSON as an expandable tree.",
  "json-diff": "See what changed between two JSON documents.",
  "json-to-typescript": "Turn JSON into TypeScript interfaces.",
  "jsonpath-tester": "Pull values out of JSON with JSONPath or JMESPath.",
  "graph-viewer": "See how JSON fits together as a diagram.",
  "api-import": "Run a cURL request and explore the response.",
  "schema-generator": "Create a JSON Schema from sample data.",
  "json-to-xml": "Convert JSON to XML.",
  "xml-to-json": "Convert XML to JSON.",
  "json-to-yaml": "Convert JSON to YAML.",
  "yaml-to-json": "Convert YAML to JSON.",
  "json-to-toml": "Convert JSON to TOML.",
  "toml-to-json": "Convert TOML to JSON.",
  "json-to-csv": "Turn JSON into rows for a spreadsheet.",
  "csv-to-json": "Turn spreadsheet rows into JSON.",
  "xml-formatter": "Indent and check XML.",
  "yaml-formatter": "Tidy and check YAML.",
  "toml-formatter": "Tidy and check TOML.",
  "csv-formatter": "Tidy CSV and check its columns.",
  "compare-lists": "Find what two lists share and what each is missing.",
  "sql-in-clause-generator": "Turn a list of values into WHERE col IN (...).",
  "json-to-sql": "Create a table and INSERT statements from JSON.",
  "json-to-go": "Turn JSON into Go structs.",
  "json-to-python": "Turn JSON into Python dataclasses.",
  "compare-ids": "Find missing and extra IDs between two lists.",
  "find-duplicates-in-list": "See which values repeat, and how often.",
  "sql-values-generator": "Turn a list into a SQL VALUES clause.",
  "json-to-zod": "Turn JSON into a Zod schema.",
  "json-to-java": "Turn JSON into Java classes.",
  "json-to-csharp": "Turn JSON into C# classes.",
  "json-to-pydantic": "Turn JSON into Pydantic models.",
  "json-to-protobuf": "Turn JSON into Protobuf messages.",
  "json-schema-validator": "Check JSON against a JSON Schema.",
  "json-flattener": "Flatten nested JSON to dotted keys, and back.",
  "compare-csv": "Find added, missing and changed rows by key.",
  "csv-column-compare": "Compare one column between two CSV files.",
  "curl-to-fetch": "Turn a cURL command into JavaScript fetch.",
  "curl-to-axios": "Turn a cURL command into an Axios request.",
  "curl-to-python": "Turn a cURL command into Python requests code.",
  "curl-to-go": "Turn a cURL command into Go code.",
};

const UTIL_BLURBS: Record<string, string> = {
  instant: "See one moment in every time zone you need.",
  "uuid-generator": "Create v1, v4, v5 and v7 UUIDs, one or many.",
  "base64-encoder": "Encode text to Base64, or decode it.",
  "jwt-decoder": "Read what is inside a JWT.",
  "sha-hash-generator": "Hash text with SHA-256 or SHA-1.",
  "password-generator": "Create strong random passwords.",
  "url-encoder-decoder": "Percent-encode text for a URL, or decode it.",
  "text-case-converter": "Switch between camelCase, snake_case and more.",
  "regex-tester": "Try a regular expression and see its matches.",
  "json-string-escape": "Escape text for a JSON string, or unescape it.",
  "html-encoder": "Escape text for HTML, or unescape it.",
  "hex-converter": "Turn text into hex, or hex into text.",
  "number-base-converter": "Convert between decimal, hex, binary and octal.",
  "url-parser": "Split a URL into host, path and parameters.",
  "color-converter": "Convert between HEX, RGB, HSL and CMYK.",
  "cron-expression-explainer": "Read a cron schedule in plain English.",
  "lorem-ipsum-generator": "Create placeholder text.",
  "text-stats": "Count words, characters, lines and bytes.",
};

/** Words people type that the titles and descriptions don't use. */
const ALIASES: Record<string, string> = {
  "json-formatter": "beautifier pretty print prettify lint",
  "json-to-typescript": "ts",
  "json-to-csharp": "csharp dotnet",
  "json-to-go": "golang",
  "json-to-yaml": "yml",
  "yaml-to-json": "yml",
  "yaml-formatter": "yml",
  "json-to-csv": "excel",
  "csv-to-json": "excel",
  "curl-to-go": "golang",
  "json-to-protobuf": "proto grpc",
  "find-duplicates-in-list": "dedupe unique",
  "compare-lists": "diff",
  "compare-csv": "diff",
  instant: "time zone unix epoch timestamp date",
  "uuid-generator": "guid",
  "jwt-decoder": "token",
  "text-stats": "word counter",
  "url-encoder-decoder": "escape",
};

const TOOL_GROUPS: { title: string; routes: ToolRoute[] }[] = [
  {
    title: "Compare & Lists",
    routes: ["compare-lists", "compare-ids", "compare-csv", "csv-column-compare", "find-duplicates-in-list", "sql-in-clause-generator", "sql-values-generator"],
  },
  {
    title: "JSON",
    routes: ["json-formatter", "json-viewer", "json-diff", "jsonpath-tester", "graph-viewer", "json-flattener", "json-schema-validator", "schema-generator"],
  },
  {
    title: "Convert",
    routes: ["json-to-xml", "xml-to-json", "json-to-yaml", "yaml-to-json", "json-to-toml", "toml-to-json", "json-to-csv", "csv-to-json", "xml-formatter", "yaml-formatter", "toml-formatter", "csv-formatter"],
  },
  {
    title: "Generate",
    routes: ["json-to-typescript", "json-to-zod", "json-to-go", "json-to-python", "json-to-pydantic", "json-to-java", "json-to-csharp", "json-to-protobuf", "json-to-sql"],
  },
  {
    title: "API & cURL",
    routes: ["api-import", "curl-to-fetch", "curl-to-axios", "curl-to-python", "curl-to-go"],
  },
];

export interface ToolEntry {
  href: string;
  title: string;
  desc: string;
  /** Extra text to search in, never shown. */
  keywords: string;
}

export interface ToolGroup {
  title: string;
  items: ToolEntry[];
}

/** Every tool, in the groups /tools shows. */
export const TOOL_INDEX: ToolGroup[] = [
  ...TOOL_GROUPS.map((g) => ({
    title: g.title,
    items: g.routes.map((r) => ({
      href: `/${r}`,
      title: TOOL_PAGES[r].h1,
      desc: TOOL_BLURBS[r],
      keywords: `${r} ${TOOL_PAGES[r].description} ${ALIASES[r] ?? ""}`,
    })),
  })),
  {
    title: "Utils",
    items: ["instant", ...UTIL_ROUTES].map((r) => {
      const page = r === "instant" ? INSTANT_PAGE : UTIL_PAGES[r];
      return { href: `/utils/${r}`, title: page.h1, desc: UTIL_BLURBS[r], keywords: `${r} ${page.description} ${ALIASES[r] ?? ""}` };
    }),
  },
];
