/**
 * Lightweight curl command parser.
 * Extracts URL, method, headers, and body for fetch execution.
 */

export interface CurlParsed {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/**
 * Detect if input looks like a curl command.
 */
export function isCurlCommand(input: string): boolean {
  const trimmed = input.trim();
  return (
    trimmed.startsWith("curl ") ||
    trimmed.startsWith("curl\t") ||
    /^\s*curl\s+-[A-Za-z]/.test(trimmed) ||
    /^\s*curl\s+['"]?https?:\/\//.test(trimmed)
  );
}

const ANSI_ESCAPES: Record<string, string> = {
  n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v", e: "\x1b", E: "\x1b",
};

/** Decode the inside of a bash `$'...'` string (Chrome's "Copy as cURL" uses it for bodies with quotes or line breaks). */
function decodeAnsiC(s: string): string {
  return s.replace(
    /((?:\\x[0-9a-fA-F]{1,2}|\\[0-7]{1,3})+)|\\(?:u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([\s\S]))/g,
    (_m, bytes?: string, u?: string, U?: string, ch?: string) => {
      // \x and octal escapes are bytes: a run of them is UTF-8 text.
      if (bytes) {
        const codes = bytes.split("\\").slice(1).map((b) => (b[0] === "x" ? parseInt(b.slice(1), 16) : parseInt(b, 8) & 0xff));
        return new TextDecoder("utf-8", { ignoreBOM: true }).decode(new Uint8Array(codes));
      }
      // fromCharCode, not fromCodePoint: Chrome writes emoji as two \u surrogates.
      if (u) return String.fromCharCode(parseInt(u, 16));
      if (U) return parseInt(U, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(U, 16)) : "";
      return ANSI_ESCAPES[ch!] ?? ch!;
    },
  );
}

/** Whitespace between words, including a backslash line continuation. */
const GAP = /(?:\s|\\[ \t]*\r?\n)+/y;

const SHELL_OPERATORS = new Set(["&", ">", ">>", "2>", "2>&1", "<"]);

/**
 * Split a command into words the way a POSIX shell does: adjacent quoted and bare parts join into one
 * word ('it'\''s' is it's), single quotes are literal, and a pipe, `;`, `&&` or redirect ends the command. A
 * single `&` inside a word stays: people paste URLs without quoting them.
 */
function tokenizeCurl(cmd: string): string[] {
  const args: string[] = [];
  const n = cmd.length;
  let i = 0;
  let ended = false;
  while (i < n && !ended) {
    GAP.lastIndex = i;
    if (GAP.test(cmd)) {
      i = GAP.lastIndex;
      continue;
    }
    let word = "";
    let quoted = false;
    while (i < n && !/\s/.test(cmd[i])) {
      const c = cmd[i];
      if (c === "'") {
        const end = cmd.indexOf("'", i + 1);
        word += cmd.slice(i + 1, end === -1 ? n : end);
        i = end === -1 ? n : end + 1;
        quoted = true;
      } else if (c === "$" && cmd[i + 1] === "'") {
        let j = i + 2;
        while (j < n && cmd[j] !== "'") j += cmd[j] === "\\" ? 2 : 1;
        word += decodeAnsiC(cmd.slice(i + 2, j));
        i = j + 1;
        quoted = true;
      } else if (c === '"') {
        let j = i + 1;
        while (j < n && cmd[j] !== '"') j += cmd[j] === "\\" ? 2 : 1;
        word += cmd.slice(i + 1, j).replace(/\\(\r?\n|["\\$`])/g, (_m, e: string) => (e.endsWith("\n") ? "" : e));
        i = j + 1;
        quoted = true;
      } else if (c === "\\") {
        GAP.lastIndex = i;
        if (GAP.test(cmd)) break;
        word += cmd[i + 1] ?? "";
        i += 2;
      } else if (c === ";" || c === "|" || (c === "&" && cmd[i + 1] === "&")) {
        ended = true;
        break;
      } else {
        word += c;
        i++;
      }
    }
    if (!quoted && SHELL_OPERATORS.has(word)) break;
    if (word || quoted) args.push(word);
  }
  return args;
}

/** Short names for the options below that carry part of the request. */
const SHORT_TO_LONG: Record<string, string> = {
  X: "--request", H: "--header", d: "--data", u: "--user", b: "--cookie", A: "--user-agent",
  e: "--referer", F: "--form", T: "--upload-file", G: "--get", I: "--head",
};

/** Short options that take a value (curl --help all). */
const SHORT_WITH_VALUE = new Set("XHdubAeFTcCDEKmoPQrtUwxyYz");

/** Long options that take a value we don't use. Skipping it keeps a proxy or file name from being read as the URL. */
const IGNORED_WITH_VALUE = new Set([
  "--proxy", "--proxy-user", "--preproxy", "--socks5", "--socks5-hostname", "--socks4", "--socks4a", "--noproxy",
  "--output", "--output-dir", "--write-out", "--dump-header", "--cookie-jar", "--config", "--netrc-file",
  "--max-time", "--connect-timeout", "--retry", "--retry-delay", "--retry-max-time", "--max-redirs", "--limit-rate",
  "--speed-limit", "--speed-time", "--range", "--continue-at", "--time-cond", "--resolve", "--connect-to",
  "--interface", "--local-port", "--dns-servers", "--doh-url", "--unix-socket", "--cacert", "--capath", "--cert",
  "--cert-type", "--key", "--key-type", "--pass", "--ciphers", "--tls-max", "--pinnedpubkey", "--trace",
  "--trace-ascii", "--stderr", "--aws-sigv4", "--keepalive-time", "--expect100-timeout", "--max-filesize",
]);

/** `curl example.com/users` works without a scheme; this keeps other stray words from passing as a URL. */
const BARE_HOST = /^(?:localhost|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:[/?#]|$)/i;

const encodeValue = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function fileError(option: string, value: string): Error {
  return new Error(`${option} reads from a file (${value}), which the browser can't open. Paste the content into the command instead.`);
}

/** --data-urlencode takes `content`, `=content` or `name=content`; `@file` and `name@file` read a file. */
function urlencodeData(value: string, option = "--data-urlencode"): string {
  const m = /^([^=@]*)([=@])([\s\S]*)$/.exec(value);
  if (!m) return encodeValue(value);
  if (m[2] === "@") throw fileError(option, value);
  return m[1] ? `${m[1]}=${encodeValue(m[3])}` : encodeValue(m[3]);
}

/**
 * Parse a curl command into fetch-compatible params.
 * Supports: -X, -H, -d and the --data-* family, --json, -G, -I, -u, -b, -A, -e, --oauth2-bearer, --url, --url-query.
 * Throws for requests that can't be represented (multipart forms, anything read from a file, --next) rather than
 * returning a different request.
 */
export function parseCurl(input: string): CurlParsed {
  const cmd = input.trim();
  if (!cmd.toLowerCase().startsWith("curl")) {
    throw new Error("Not a curl command");
  }
  const args = tokenizeCurl(cmd.slice(4));

  let url = "";
  let bareUrl = "";
  let method: string | undefined;
  let body: string | undefined;
  let asQuery = false;
  const urlQuery: string[] = [];
  let head = false;
  const headers: Record<string, string> = {};
  /** Headers switched off with `-H 'Name:'`, lowercased. */
  const removed = new Set<string>();

  // Header names are case-insensitive: Chrome writes `content-type`, docs write `Content-Type`.
  const findHeader = (name: string) => Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  const addHeader = (name: string, value: string) => {
    const existing = findHeader(name);
    if (existing) headers[existing] += `${name.toLowerCase() === "cookie" ? "; " : ", "}${value}`;
    else headers[name] = value;
  };
  /** Values from other options, applied last: an explicit -H always wins, as in curl. */
  const defaults: Array<[string, string]> = [];
  const addData = (value: string, separator = "&") => {
    body = body === undefined ? value : `${body}${separator}${value}`;
  };

  const takeUrl = (value: string) => {
    if (/^https?:\/\//i.test(value)) url ||= value;
    else if (BARE_HOST.test(value)) bareUrl ||= `http://${value}`;
  };

  /** Apply one option. Returns true when it used up `value`. */
  const apply = (option: string, value: string | undefined): boolean => {
    switch (option) {
      case "--get":
        asQuery = true;
        return false;
      case "--head":
        head = true;
        return false;
      case "--next":
        throw new Error("Several requests in one command (--next) are not supported yet. Paste one request at a time.");
    }
    const v = value ?? "";
    switch (option) {
      case "--request":
        if (v) method = v.toUpperCase();
        return true;
      case "--url":
        takeUrl(v);
        return true;
      case "--url-query":
        // Same forms as --data-urlencode, plus "+text" to add text as it is.
        if (v) urlQuery.push(v.startsWith("+") ? v.slice(1) : urlencodeData(v, option));
        return true;
      case "--header": {
        if (v.startsWith("@")) throw fileError(option, v);
        const colon = v.indexOf(":");
        if (colon > 0) {
          const name = v.slice(0, colon).trim();
          const text = v.slice(colon + 1).trim();
          if (text) addHeader(name, text);
          else removed.add(name.toLowerCase());
        } else if (v.endsWith(";")) {
          addHeader(v.slice(0, -1).trim(), "");
        }
        return true;
      }
      case "--data":
      case "--data-ascii":
      case "--data-binary":
        if (v.startsWith("@")) throw fileError(option, v);
        if (value !== undefined) addData(v);
        return true;
      case "--data-raw":
        if (value !== undefined) addData(v);
        return true;
      case "--data-urlencode":
        if (value !== undefined) addData(urlencodeData(v));
        return true;
      case "--json":
        if (v.startsWith("@")) throw fileError(option, v);
        if (value !== undefined) addData(v, "");
        defaults.push(["Content-Type", "application/json"], ["Accept", "application/json"]);
        return true;
      case "--form":
      case "--form-string":
        throw new Error("Multipart form data (-F) is not supported yet.");
      case "--upload-file":
        throw fileError(option, v);
      case "--user":
        if (v) defaults.push(["Authorization", `Basic ${btoa(unescape(encodeURIComponent(v)))}`]);
        return true;
      case "--oauth2-bearer":
        if (v) defaults.push(["Authorization", `Bearer ${v}`]);
        return true;
      case "--cookie":
        // Without "=" the value names a cookie file; an empty one only switches cookies on.
        if (v && !v.includes("=")) throw fileError(option, v);
        if (v) addHeader("Cookie", v);
        return true;
      case "--user-agent":
        if (v) defaults.push(["User-Agent", v]);
        return true;
      case "--referer":
        if (v) defaults.push(["Referer", v.replace(/;auto$/, "")]);
        return true;
    }
    return IGNORED_WITH_VALUE.has(option);
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      if (apply(arg, args[i + 1])) i++;
    } else if (arg.startsWith("-") && arg.length > 1) {
      // Short options can be bundled and carry their value: -sSL, -XPOST, -sXPOST.
      for (let c = 1; c < arg.length; c++) {
        const long = SHORT_TO_LONG[arg[c]];
        if (!SHORT_WITH_VALUE.has(arg[c])) {
          if (long) apply(long, undefined);
          continue;
        }
        const attached = arg.slice(c + 1);
        if (long) apply(long, attached || args[i + 1]);
        if (!attached) i++;
        break;
      }
    } else {
      takeUrl(arg);
    }
  }

  url ||= bareUrl;
  if (!url) {
    throw new Error("Could not find URL in curl command");
  }

  if (asQuery && body !== undefined) {
    if (body) urlQuery.push(body);
    body = undefined;
  }
  if (urlQuery.length) {
    const [, base, fragment] = /^([^#]*)(.*)$/.exec(url)!;
    url = `${base}${base.includes("?") ? "&" : "?"}${urlQuery.join("&")}${fragment}`;
  }

  for (const [name, value] of defaults) {
    if (!findHeader(name) && !removed.has(name.toLowerCase())) headers[name] = value;
  }
  if (body && !findHeader("Content-Type") && !removed.has("content-type")) {
    headers["Content-Type"] = /^\s*[{[]/.test(body) ? "application/json" : "application/x-www-form-urlencoded";
  }

  const result: CurlParsed = {
    url,
    method: method ?? (head ? "HEAD" : body !== undefined ? "POST" : "GET"),
    headers,
  };
  if (body !== undefined) result.body = body;
  return result;
}

export interface CurlExecutionResult {
  /** Response body text. */
  body: string;
  status: number;
  statusText: string;
  ok: boolean;
  /** Response headers as a plain record (lowercased keys). */
  headers: Record<string, string>;
  /** Body size in bytes (UTF-8). */
  size: number;
  /** Round-trip duration in milliseconds (best effort). */
  timingMs: number;
  /** Effective request URL after redirects. */
  finalUrl: string;
  /** Headers from the command that the browser refuses to send. */
  notSent: string[];
}

/** The host a command's request goes to; "" while the command has no usable address. */
export function requestHost(command: string): string {
  try {
    return new URL(parseCurl(command).url).host;
  } catch {
    return "";
  }
}

/**
 * Headers of the command that matter to a server but that browsers silently drop from `fetch`. The Sec-* and
 * connection headers a browser's own "Copy as cURL" adds are dropped too, but the browser sets those itself.
 */
export function headersNotSent(parsed: CurlParsed): string[] {
  return Object.keys(parsed.headers).filter((name) => /^(?:cookie|referer|origin|host)$/i.test(name));
}

const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Execute a parsed curl command via fetch, capturing status, headers, size,
 * and timing. Throws on network errors but NOT on non-2xx responses - the
 * caller decides how to surface an HTTP error status.
 */
export async function executeCurlDetailed(parsed: CurlParsed): Promise<CurlExecutionResult> {
  const init: RequestInit = {
    method: parsed.method,
    headers: parsed.headers,
  };
  if (parsed.body) {
    if (parsed.method === "GET" || parsed.method === "HEAD") {
      throw new Error(`Browsers can't send a body with a ${parsed.method} request. Use -X POST if the server accepts it.`);
    }
    init.body = parsed.body;
  }
  const started = performance.now();
  // Without a limit a silent server leaves "Executing request" up forever.
  init.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await fetch(parsed.url, init);
    text = await res.text();
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new Error("Request timed out after 30 seconds");
    throw e;
  }
  const timingMs = Math.max(0, Math.round(performance.now() - started));
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return {
    body: text,
    status: res.status,
    statusText: res.statusText,
    ok: res.ok,
    headers,
    size: new TextEncoder().encode(text).byteLength,
    timingMs,
    finalUrl: res.url || parsed.url,
    notSent: headersNotSent(parsed),
  };
}

/**
 * Execute a parsed curl command via fetch. Returns the response body only;
 * throws on non-2xx responses (backwards compatible). Prefer
 * `executeCurlDetailed` for new code that needs status/headers.
 */
export async function executeCurl(parsed: CurlParsed): Promise<string> {
  const result = await executeCurlDetailed(parsed);
  if (!result.ok) {
    throw new Error(`HTTP ${result.status}: ${result.body.slice(0, 200)}`);
  }
  return result.body;
}
