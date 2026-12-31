/**
 * Code generation from a parsed cURL command.
 *
 * Emitters are registered in CURL_TARGETS so additional languages can be
 * added without touching the UI. Each emitter returns complete, copy-ready
 * source for the request described by `parsed`.
 */
import type { CurlParsed } from "./parseCurl";

export type CurlTargetId = "fetch" | "axios" | "python" | "go";

export interface CurlTarget {
  id: CurlTargetId;
  label: string;
  /** Short label for tight UI buttons, e.g. "fetch" or "Python". */
  short: string;
  /** File extension for downloads. */
  ext: string;
  /** Tool page route when one exists (e.g. /curl-to-fetch). */
  seoRoute?: string;
}

export const CURL_TARGETS: CurlTarget[] = [
  { id: "fetch", label: "JavaScript fetch", short: "fetch", ext: "js", seoRoute: "curl-to-fetch" },
  { id: "axios", label: "Axios (Node/browser)", short: "axios", ext: "js", seoRoute: "curl-to-axios" },
  { id: "python", label: "Python requests", short: "Python", ext: "py", seoRoute: "curl-to-python" },
  { id: "go", label: "Go net/http", short: "Go", ext: "go", seoRoute: "curl-to-go" },
];

export function getCurlTarget(id: string): CurlTarget | undefined {
  return CURL_TARGETS.find((t) => t.id === id);
}

/**
 * The body as parsed JSON, or undefined when it should stay a string: it isn't sent as JSON, doesn't
 * parse, or holds a number JavaScript would rewrite (a 19-digit id, 1.0).
 */
function jsonBody(parsed: CurlParsed): unknown {
  const type = Object.entries(parsed.headers).find(([k]) => k.toLowerCase() === "content-type")?.[1];
  if (!parsed.body || !type || !/json/i.test(type)) return undefined;
  try {
    const value: unknown = JSON.parse(parsed.body);
    if (value === null || typeof value !== "object") return undefined;
    const numbers = parsed.body.replace(/"(?:\\.|[^"\\])*"/g, '""').match(/-?\d[\d.eE+-]*/g) ?? [];
    return numbers.every((n) => String(Number(n)) === n) ? value : undefined;
  } catch {
    return undefined;
  }
}

const PY_LITERALS: Record<string, string> = { true: "True", false: "False", null: "None" };

/** JSON value as a Python literal (4-space indent, True/False/None). */
function pythonLiteral(value: unknown): string {
  return JSON.stringify(value, null, 4).replace(/"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b/g, (t) => PY_LITERALS[t] ?? t);
}

/** Double-quoted string literal. JSON's escapes mean the same in JavaScript, Python and Go. */
const quote = (s: string): string => JSON.stringify(s);

/** Indent every line after the first, so a block sits under the property that holds it. */
const nest = (s: string, pad: string): string => s.split("\n").join(`\n${pad}`);

/**
 * Generate source code for the parsed request in the requested language.
 */
export function generateCurlCode(parsed: CurlParsed, target: CurlTargetId): string {
  const method = parsed.method.toUpperCase();
  const url = parsed.url;
  const headers = Object.entries(parsed.headers);
  const body = parsed.body ?? "";
  const hasBody = body !== "";
  const json = jsonBody(parsed);

  switch (target) {
    case "fetch": {
      const lines: string[] = ["const response = await fetch("];
      lines.push(`  ${quote(url)},`);
      if (method !== "GET" || headers.length > 0 || hasBody) {
        lines.push("  {");
        if (method !== "GET") lines.push(`    method: "${method}",`);
        if (headers.length > 0) {
          lines.push("    headers: {");
          headers.forEach(([k, v]) => {
            lines.push(`      ${quote(k)}: ${quote(v)},`);
          });
          lines.push("    },");
        }
        if (hasBody && (method === "GET" || method === "HEAD")) {
          lines.push(`    // fetch can't send a body with ${method}, so this one is left out:`);
          lines.push(`    // body: ${quote(body)},`);
        } else if (hasBody) {
          lines.push(
            json !== undefined
              ? `    body: JSON.stringify(${nest(JSON.stringify(json, null, 2), "    ")}),`
              : `    body: ${quote(body)},`,
          );
        }
        lines.push("  }");
      }
      lines.push(");");
      lines.push("");
      lines.push("const data = await response.json();");
      return lines.join("\n");
    }

    case "axios": {
      const lines: string[] = ["import axios from \"axios\";", ""];
      lines.push("const response = await axios.request({");
      lines.push(`  method: "${method}",`);
      lines.push(`  url: ${quote(url)},`);
      if (headers.length > 0) {
        lines.push("  headers: {");
        headers.forEach(([k, v]) => {
          lines.push(`    ${quote(k)}: ${quote(v)},`);
        });
        lines.push("  },");
      }
      if (hasBody) {
        lines.push(`  data: ${json !== undefined ? nest(JSON.stringify(json, null, 2), "  ") : quote(body)},`);
      }
      lines.push("});");
      lines.push("");
      lines.push("const data = response.data;");
      return lines.join("\n");
    }

    case "python": {
      const lines: string[] = ["import requests", ""];
      lines.push(`response = requests.request(`);
      lines.push(`    "${method}",`);
      lines.push(`    ${quote(url)},`);
      if (headers.length > 0) {
        lines.push("    headers={");
        headers.forEach(([k, v]) => {
          lines.push(`        ${quote(k)}: ${quote(v)},`);
        });
        lines.push("    },");
      }
      if (hasBody) {
        if (json !== undefined) {
          lines.push(`    json=${nest(pythonLiteral(json), "    ")},`);
        } else {
          // requests sends a str as Latin-1, which fails on anything outside it.
          lines.push(`    data=${quote(body)}${/[^\x00-\x7f]/.test(body) ? '.encode("utf-8")' : ""},`);
        }
      }
      lines.push(")");
      lines.push("");
      lines.push("data = response.json()");
      return lines.join("\n");
    }

    case "go": {
      const lines: string[] = ["package main", "", "import (", ...(hasBody ? ['\t"bytes"'] : []), '\t"fmt"', '\t"net/http"', ")", "", "func main() {"];
      if (hasBody) {
        lines.push(`\tbody := []byte(${quote(body)})`);
      }
      lines.push(`\treq, err := http.NewRequest("${method}", ${quote(url)}, ${hasBody ? "bytes.NewReader(body)" : "nil"})`);
      lines.push("\tif err != nil {");
      lines.push("\t\tpanic(err)");
      lines.push("\t}");
      headers.forEach(([k, v]) => {
        // net/http ignores a Host header and reads req.Host instead.
        lines.push(k.toLowerCase() === "host" ? `\treq.Host = ${quote(v)}` : `\treq.Header.Set(${quote(k)}, ${quote(v)})`);
      });
      lines.push("\tresp, err := http.DefaultClient.Do(req)");
      lines.push("\tif err != nil {");
      lines.push("\t\tpanic(err)");
      lines.push("\t}");
      lines.push("\tdefer resp.Body.Close()");
      lines.push("\tfmt.Println(resp.Status)");
      lines.push("}");
      return lines.join("\n");
    }

    default:
      return "";
  }
}
