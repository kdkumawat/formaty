import { describe, expect, it } from "vitest";
import { headersNotSent, requestHost, executeCurlDetailed, parseCurl } from "./parseCurl";

describe("parseCurl", () => {
  it("reads a Chrome 'Copy as cURL' command", () => {
    const p = parseCurl(
      [
        "curl 'https://api.example.com/items' \\",
        "  -H 'accept: */*' \\",
        "  -H 'content-type: application/json' \\",
        "  -b 'sid=abc; theme=dark' \\",
        `  -H 'sec-ch-ua: "Chromium";v="140"' \\`,
        `  --data-raw $'{"q":"it\\'s \\u0021","n":"a\\\\nb"}' \\`,
        "  --compressed",
      ].join("\n"),
    );
    expect(p).toEqual({
      url: "https://api.example.com/items",
      method: "POST",
      headers: {
        accept: "*/*",
        "content-type": "application/json",
        Cookie: "sid=abc; theme=dark",
        "sec-ch-ua": '"Chromium";v="140"',
      },
      body: '{"q":"it\'s !","n":"a\\nb"}',
    });
  });

  it("joins adjacent quoted parts and keeps single quotes literal", () => {
    expect(parseCurl(`curl https://x.io -d 'it'\\''s'`).body).toBe("it's");
    expect(parseCurl(`curl https://x.io -d '{"a":"\\"b\\""}'`).body).toBe('{"a":"\\"b\\""}');
    expect(parseCurl(`curl https://x.io -d "{\\"a\\":\\"\\$5\\"}"`).body).toBe('{"a":"$5"}');
  });

  it("keeps line breaks inside a quoted body", () => {
    expect(parseCurl("curl https://x.io --data-binary 'a\nb'").body).toBe("a\nb");
  });

  it("reads attached and bundled short options", () => {
    expect(parseCurl("curl -sSL -XDELETE https://x.io/1").method).toBe("DELETE");
    expect(parseCurl("curl -sXPUT https://x.io/1 -HX-Key:1")).toMatchObject({ method: "PUT", headers: { "X-Key": "1" } });
    expect(parseCurl("curl -I https://x.io").method).toBe("HEAD");
  });

  it("joins repeated -d and moves data to the query with -G", () => {
    expect(parseCurl("curl https://x.io -d a=1 -d b=2").body).toBe("a=1&b=2");
    const p = parseCurl("curl -G https://x.io/s?p=1 -d a=1 --data-urlencode 'q=a b&c'");
    expect(p).toEqual({ url: "https://x.io/s?p=1&a=1&q=a%20b%26c", method: "GET", headers: {} });
  });

  it("supports --json, -A, -e and bearer tokens, with -H taking priority", () => {
    expect(parseCurl(`curl https://x.io --json '{"a":1}'`)).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
    });
    expect(parseCurl("curl https://x.io -A bot -e https://ref.io --oauth2-bearer T -H 'user-agent: mine'").headers).toEqual({
      "user-agent": "mine",
      Referer: "https://ref.io",
      Authorization: "Bearer T",
    });
  });

  it("does not mistake an option's value for the URL", () => {
    expect(parseCurl("curl -x http://proxy:8080 -o out.json --url https://x.io/a").url).toBe("https://x.io/a");
    expect(parseCurl("curl -e https://ref.io https://x.io/a").url).toBe("https://x.io/a");
  });

  it("accepts a URL without a scheme and ignores what comes after a pipe", () => {
    expect(parseCurl("curl localhost:3000/health").url).toBe("http://localhost:3000/health");
    expect(parseCurl("curl -s https://x.io/a | jq -d x").url).toBe("https://x.io/a");
    expect(parseCurl("curl -s https://x.io/a | jq -d x").body).toBeUndefined();
    expect(() => parseCurl("curl nothing")).toThrow("Could not find URL");
  });

  it("refuses requests it cannot represent instead of changing them", () => {
    expect(() => parseCurl("curl https://x.io -d @body.json")).toThrow("reads from a file");
    expect(() => parseCurl("curl https://x.io -F file=@a.png")).toThrow("not supported");
  });

  it("keeps an explicit GET with a body and won't send it as something else", async () => {
    const p = parseCurl(`curl -X GET https://x.io/_search -d '{"size":1}'`);
    expect(p).toMatchObject({ method: "GET", body: '{"size":1}' });
    await expect(executeCurlDetailed(p)).rejects.toThrow("Browsers can't send a body with a GET request");
  });
});

describe("parseCurl: shells, files and several requests", () => {
  it("decodes byte escapes as UTF-8", () => {
    expect(parseCurl(String.raw`curl https://x.com -d $'caf\xc3\xa9 \360\237\230\200 \u00e9 \\x41'`).body).toBe("caf\u00E9 \u{1f600} \u00E9 \\x41");
  });

  it("ends at an unquoted ; | or && but keeps them inside quotes", () => {
    expect(parseCurl("curl https://x.com/a; echo hi").url).toBe("https://x.com/a");
    expect(parseCurl("curl https://x.com/a|jq .").url).toBe("https://x.com/a");
    expect(parseCurl("curl https://x.com/a&& curl https://y.com").url).toBe("https://x.com/a");
    expect(parseCurl("curl https://x.com/a?b=1&c=2").url).toBe("https://x.com/a?b=1&c=2");
    const quoted = parseCurl("curl 'https://x.com/a;b|c' -H 'Accept: a;q=1' -b \"x=1; y=2\"; date");
    expect(quoted).toMatchObject({ url: "https://x.com/a;b|c", headers: { Accept: "a;q=1", Cookie: "x=1; y=2" } });
  });

  it("adds --url-query to the address", () => {
    expect(parseCurl("curl https://x.com/a#f --url-query 'q=a b' --url-query +raw=%20").url).toBe("https://x.com/a?q=a%20b&raw=%20#f");
    expect(parseCurl("curl -G https://x.com?z=1 --url-query a=1 -d b=2").url).toBe("https://x.com?z=1&a=1&b=2");
  });

  it("refuses what it can't represent", () => {
    expect(() => parseCurl("curl https://a.com -d x=1 --next https://b.com -d y=2")).toThrow(/not supported yet/);
    expect(() => parseCurl("curl https://a.com -H @h.txt")).toThrow(/reads from a file/);
    expect(() => parseCurl("curl https://a.com -b jar.txt")).toThrow(/reads from a file/);
    expect(parseCurl("curl https://a.com -b ''").headers).toEqual({});
  });

  it("names the headers a browser will not send", () => {
    expect(headersNotSent(parseCurl("curl https://a.com -b a=1 -e https://b.com -A me -H 'sec-fetch-mode: cors'"))).toEqual(["Cookie", "Referer"]);
  });
});

describe("requestHost", () => {
  it("names where the request goes, never the credentials or path", () => {
    expect(requestHost("curl 'https://me:secret@api.example.com:8443/v1?key=1' -d x")).toBe("api.example.com:8443");
    expect(requestHost("curl")).toBe("");
    expect(requestHost("curl https://a.com -F file=@x")).toBe("");
  });
});
