import { describe, expect, it } from "vitest";
import { parseCurl } from "./parseCurl";
import { generateCurlCode, CURL_TARGETS } from "./codegen";

describe("curl codegen", () => {
  it("generates fetch code for a simple GET", () => {
    const parsed = parseCurl('curl -X GET "https://api.example.com/users?limit=10" -H "Accept: application/json"');
    const code = generateCurlCode(parsed, "fetch");
    expect(code).toContain("await fetch(");
    expect(code).toContain('"https://api.example.com/users?limit=10"');
    expect(code).toContain('"Accept": "application/json"');
  });

  it("generates axios code with method, url, and headers", () => {
    const parsed = parseCurl('curl -X GET "https://api.example.com/users?limit=10" -H "Accept: application/json"');
    const code = generateCurlCode(parsed, "axios");
    expect(code).toContain("axios.request({");
    expect(code).toContain('method: "GET"');
    expect(code).toContain('url: "https://api.example.com/users?limit=10"');
    expect(code).toContain('"Accept": "application/json"');
  });

  it("generates Python requests code with JSON body", () => {
    const parsed = parseCurl(
      `curl -X POST "https://api.example.com/users" -H "Content-Type: application/json" -d '{"name":"A"}'`,
    );
    const code = generateCurlCode(parsed, "python");
    expect(code).toContain("requests.request(");
    expect(code).toContain('"POST"');
    expect(code).toContain("json={");
    expect(code).toContain('"name": "A"');
  });

  it("emits a balanced Python dict with Python literals for a JSON body", () => {
    const parsed = parseCurl(
      `curl -X POST "https://api.example.com/posts" -H "Content-Type: application/json" -d '{"title":"Hi","done":false,"tags":["a"],"meta":null}'`,
    );
    const code = generateCurlCode(parsed, "python");
    expect(code).toContain('    json={\n        "title": "Hi",\n        "done": False,\n        "tags": [\n            "a"\n        ],\n        "meta": None\n    },\n)');
  });

  it("generates Go code with headers", () => {
    const parsed = parseCurl('curl -X GET "https://api.example.com/users" -H "Authorization: Bearer TOKEN"');
    const code = generateCurlCode(parsed, "go");
    expect(code).toContain('http.NewRequest("GET"');
    expect(code).toContain("Authorization");
    expect(code).toContain("Bearer TOKEN");
    expect(code).toContain("http.DefaultClient.Do(req)");
  });

  it("exposes the four documented targets", () => {
    const ids = CURL_TARGETS.map((t) => t.id);
    expect(ids).toEqual(["fetch", "axios", "python", "go"]);
  });

  it("preserves headers and body for fetch POST", () => {
    const parsed = parseCurl(
      `curl -X POST "https://api.example.com/users" -H "Content-Type: application/json" -H "X-Key: 123" -d '{"name":"A"}'`,
    );
    const code = generateCurlCode(parsed, "fetch");
    expect(code).toContain('"X-Key": "123"');
    expect(code).toContain("method: \"POST\"");
    expect(code).toContain("JSON.stringify(");
    // A JSON body sits under the property that holds it, not at column 0.
    expect(code).toContain('    body: JSON.stringify({\n      "name": "A"\n    }),');
    expect(code).toContain('"name": "A"');
  });

  it("throws for non-curl input", () => {
    expect(() => parseCurl("just some text")).toThrow();
  });

  it("escapes quotes in header values so the code still parses", () => {
    const parsed = parseCurl(`curl https://api.example.com -H 'If-None-Match: "abc"' -d 'x="1"'`);
    const code = generateCurlCode(parsed, "fetch");
    expect(code).toContain('"If-None-Match": "\\"abc\\""');
    expect(() => new Function("return async () => {" + code + "}")).not.toThrow();
  });

  it("does not add a second Content-Type when the command has a lowercase one", () => {
    const parsed = parseCurl("curl https://api.example.com -H 'content-type: application/json' -d '{}'");
    expect(Object.keys(parsed.headers)).toEqual(["content-type"]);
  });

  it("keeps a JSON body as text when JavaScript would change its numbers", () => {
    const parsed = parseCurl(`curl https://api.example.com -d '{"id":1234567890123456789}'`);
    for (const t of CURL_TARGETS) expect(generateCurlCode(parsed, t.id)).toContain("1234567890123456789");
  });

  it("generates a complete Go file that only imports what it uses", () => {
    const get = generateCurlCode(parseCurl("curl https://api.example.com"), "go");
    expect(get.startsWith("package main\n")).toBe(true);
    expect(get).not.toContain('"bytes"');
    expect(generateCurlCode(parseCurl("curl https://api.example.com -d a=1"), "go")).toContain('"bytes"');
  });
});
