/**
 * Repairs JSON that is almost right: comments, trailing or missing commas, unquoted keys, single or curly
 * quotes, Python's True/False/None, brackets never closed at the end, and the quotes around JSON copied from a
 * log or a CSV cell. It reads the text token by token, so what is inside a string stays as typed, numbers keep
 * their digits, and the layout is kept. Anything that would need a guess (a value that is missing, a string that
 * is never closed, brackets that don't match) returns null.
 */
export function repairJson(text: string): string | null {
  const direct = repair(text);
  if (direct !== null) return direct;
  const wrapped = /^\s*"+([{[][\s\S]*[}\]])"+\s*$/.exec(text);
  return wrapped && (repair(wrapped[1]) ?? repair(wrapped[1].replace(/""/g, '"')));
}

const SPACE = /\s*/y;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?(?![\w.$+-])/y;
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const KEY = /[\p{L}_$][\p{L}\p{N}_$]*|\d+(?![\w.])/uy;
const PLAIN = /[^"'\\\u0000-\u001f\u2018-\u201f]+/y;
const CURLY_DOUBLE = /[\u201c-\u201f]/;
const CURLY_SINGLE = /[\u2018-\u201b]/;
const QUOTE = /["'\u2018-\u201f]/;
/** What follows the quote that closes a single-quoted string; any other quote is an apostrophe. */
const AFTER_STRING = /\s*(?:[,:}\]]|$|\/[/*])/y;
const QUOTE_NEXT = /\s+['\u2018-\u201b]/y;
const WORDS: Record<string, string> = { true: "true", false: "false", null: "null", True: "true", False: "false", None: "null" };

function repair(src: string): string | null {
  const out: string[] = [];
  let i = 0;

  const fail = (): never => {
    throw new SyntaxError("Not repairable");
  };
  const take = (re: RegExp): string => {
    re.lastIndex = i;
    const token = re.exec(src)?.[0] ?? "";
    i += token.length;
    return token;
  };
  const followedBy = (re: RegExp, at: number): boolean => {
    re.lastIndex = at;
    return re.test(src);
  };

  /** Reads white space and drops comments. */
  const gap = (): string => {
    let space = "";
    let comment = false;
    for (;;) {
      space += take(SPACE);
      if (src.startsWith("//", i)) {
        const end = src.indexOf("\n", i);
        i = end === -1 ? src.length : end;
      } else if (src.startsWith("/*", i)) {
        const end = src.indexOf("*/", i + 2);
        if (end === -1) fail();
        i = end + 2;
      } else break;
      comment = true;
    }
    // A dropped comment leaves no blank line or trailing space behind.
    const newline = space.lastIndexOf("\n");
    if (comment && newline !== -1) space = space.slice(newline);
    return space.replace(/[^ \t\r\n]/g, " ");
  };

  const string = () => {
    const quote = src[i++];
    const closes = (ch: string): boolean => {
      if (quote === '"') return ch === '"';
      if (CURLY_DOUBLE.test(quote)) return CURLY_DOUBLE.test(ch);
      if (quote === "'" ? ch !== "'" : !CURLY_SINGLE.test(ch)) return false;
      if (followedBy(AFTER_STRING, i + 1)) return true;
      // 'a' 'b' could be two strings or one with quotes in it.
      return followedBy(QUOTE_NEXT, i + 1) ? fail() : false;
    };
    out.push('"');
    for (;;) {
      out.push(take(PLAIN));
      const ch = src[i];
      if (ch === undefined || ch === "\n" || ch === "\r") return fail();
      if (closes(ch)) break;
      if (ch === "\\") {
        const escape = /\\(?:["\\/bfnrt']|u[0-9a-fA-F]{4})/y;
        const token = take(escape);
        if (!token) fail();
        out.push(token === "\\'" ? "'" : token);
        continue;
      }
      out.push(ch < " " ? JSON.stringify(ch).slice(1, -1) : ch === '"' ? '\\"' : ch);
      i++;
    }
    out.push('"');
    i++;
  };

  const value = () => {
    const ch = src[i];
    if (ch === "{" || ch === "[") return container(ch);
    if (ch !== undefined && QUOTE.test(ch)) return string();
    const token = take(NUMBER) || WORDS[take(WORD)];
    if (!token) fail();
    out.push(token);
  };

  const container = (open: "{" | "[") => {
    const close = open === "{" ? "}" : "]";
    const atEnd = () => i >= src.length || src[i] === close;
    out.push(open);
    i++;
    let before = gap();
    while (!atEnd()) {
      out.push(before);
      if (open === "{") {
        if (QUOTE.test(src[i])) string();
        else out.push(JSON.stringify(take(KEY) || fail()));
        out.push(gap());
        if (src[i] !== ":") fail();
        i++;
        out.push(":", gap());
      }
      value();
      const last = src[i - 1];
      before = gap();
      if (src[i] === ",") {
        i++;
        const after = gap();
        if (!atEnd()) out.push(before, ",");
        before = atEnd() ? before + after : after;
      } else if (!atEnd()) {
        // A missing comma: only where the next item can't be part of the last one.
        const bracket = /[}\]]/.test(last) || /[{[]/.test(src[i]);
        if (!before && !bracket) fail();
        if (open === "[" && !QUOTE.test(src[i]) && !bracket) fail();
        out.push(",");
      }
    }
    if (i >= src.length) out.push(close, before);
    else out.push(before, close);
    i++;
  };

  try {
    out.push(gap());
    value();
    out.push(gap());
    if (i < src.length) return null;
    const result = out.join("");
    JSON.parse(result);
    return result;
  } catch {
    return null;
  }
}
