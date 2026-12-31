// Route-wide smoke check. Usage: bun run build && node scripts/smoke.mjs
// Serves out/ locally and loads every sitemap route (+ /playground, + one unknown
// route that must 404) in headless Chromium at desktop-light and mobile-dark.
// Fails on non-200, pageerror, console.error, same-origin requests >= 400,
// horizontal overflow, and serious/critical axe violations. No screenshots.
// Also opens cURL share links and fails if one sends its request before Send request is pressed.
// Also checks the tools page search, the welcome tour and that the result header's Options button fits.
// Also checks offline use, typing before the editor has loaded, large files, pasted cells and Compare (axe).
// SMOKE_CHANNEL=chrome uses an installed Chrome instead of Playwright's Chromium.
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright";

const OUT = "out";
const AXE = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const UNKNOWN = "/__no-such-route__";
const CONCURRENCY = 6;
const VIEWPORTS = [
  // axe runs once per route (desktop): it is the slow part, and the markup is the same at both widths.
  { name: "desktop", viewport: { width: 1280, height: 800 }, colorScheme: "light", axe: true },
  { name: "mobile", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true },
];
// console.error text we tolerate (none needed today; add a comment per entry).
const CONSOLE_ALLOW = [];

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".txt": "text/plain", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon", ".ttf": "font/ttf", ".woff2": "font/woff2", ".xml": "application/xml",
};

const isFile = (p) => existsSync(p) && statSync(p).isFile();

function resolveFile(pathname) {
  const url = decodeURIComponent(pathname);
  const p = join(OUT, normalize(url));
  // Segment prefetch: /tools/__next.tools.__PAGE__.txt is on disk as tools/__next.tools/__PAGE__.txt
  const seg = url.match(/^(.*\/)__next\.(.+)\.(__PAGE__\.txt)$/);
  const candidates = [p, p + ".html", join(p, "index.html")];
  if (seg) candidates.push(join(OUT, seg[1], "__next." + seg[2].replaceAll(".", "/"), seg[3]));
  return candidates.find(isFile);
}

// Requests received by the endpoint the cURL share links point at.
let sent = 0;
const SEND_PATH = "/__smoke-send__";

function serve() {
  const server = createServer((req, res) => {
    if (req.url.startsWith(SEND_PATH)) {
      sent++;
      res.writeHead(200, { "content-type": "application/json" });
      return res.end('{"ok":true}');
    }
    const file = resolveFile(new URL(req.url, "http://x").pathname);
    const [status, path] = file ? [200, file] : [404, join(OUT, "404.html")];
    res.writeHead(status, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
    res.end(readFileSync(path));
  });
  return new Promise((ok) => server.listen(0, () => ok(server)));
}

async function check(browser, base, route, vp) {
  const { name, axe: runAxe, ...opts } = vp;
  // Without the service worker, which would save the whole app again for every route.
  const ctx = await browser.newContext({ ...opts, serviceWorkers: "block" });
  await ctx.addInitScript(() => localStorage.setItem("formaty-onboarded", "1"));
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(`pageerror: ${e.message.split("\n")[0]}`));
  page.on("console", (m) => {
    const t = m.text();
    // Chromium logs "Failed to load resource" for the deliberate 404 document.
    if (route === UNKNOWN && t.startsWith("Failed to load resource")) return;
    if (m.type() === "error" && !CONSOLE_ALLOW.some((a) => t.includes(a))) errs.push(`console.error: ${t.slice(0, 200)}`);
  });
  page.on("response", (r) => {
    // The 404 document itself is expected for the unknown route.
    if (r.url().startsWith(base) && r.status() >= 400 && !(route === UNKNOWN && r.request().isNavigationRequest()))
      errs.push(`request ${r.status()}: ${r.url().replace(base, "")}`);
  });
  try {
    const res = await page.goto(base + route, { waitUntil: "load" });
    // /playground never goes idle (worker + editor), so cap the wait.
    await page.waitForLoadState("networkidle", { timeout: 2000 }).catch(() => {});
    const want = route === UNKNOWN ? 404 : 200;
    if (res.status() !== want) errs.push(`status ${res.status()} (want ${want})`);
    if (route === UNKNOWN && !/does not exist/i.test(await page.locator("body").innerText()))
      errs.push("404 page does not render not-found content");
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 1) errs.push(`horizontal overflow: ${over}px`);
    if (runAxe) {
      await page.addScriptTag({ path: AXE });
      const { violations } = await page.evaluate(() => axe.run(document, { resultTypes: ["violations"] }));
      for (const v of violations)
        if (v.impact === "serious" || v.impact === "critical")
          errs.push(`axe ${v.impact} ${v.id}: ${v.nodes.length} node(s), e.g. ${v.nodes[0].target.join(" ")}`);
    }
  } catch (e) {
    errs.push(`error: ${e.message.split("\n")[0]}`);
  }
  await ctx.close();
  return errs.map((e) => `FAIL ${name} ${route} ${e}`);
}

/** A cURL command in a share link must wait for Send request; the status bar must fit beside it. */
async function checkCurlLink(browser, base, output, state) {
  const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(() => localStorage.setItem("formaty-onboarded", "1"));
  const page = await ctx.newPage();
  try {
    sent = 0;
    const input = `curl -X POST ${base}${SEND_PATH} -d x=1`;
    await page.goto(`${base}/playground#j:${encodeURIComponent(JSON.stringify({ input, ...state }))}`);
    const send = page.getByRole("button", { name: "Send request" });
    await send.waitFor();
    await page.waitForTimeout(2500); // longer than every debounce that could send it
    if (sent !== 0) errs.push(`sent ${sent} request(s) before Send request was pressed`);
    for (const width of [640, 700, 768, 900, 1024, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const cut = await page.locator('[data-tour="status-bar"] > div').first().evaluate((e) => e.scrollWidth - e.clientWidth);
      if (cut > 1) errs.push(`status bar details cut off by ${cut}px at ${width}px`);
    }
    sent = 0;
    await send.click();
    await page.getByText("HTTP 200").waitFor({ timeout: 5000 });
    await page.waitForTimeout(1000);
    if (sent !== 1) errs.push(`Send request sent ${sent} request(s) (want 1)`);
  } catch (e) {
    errs.push(`error: ${e.message.split("\n")[0]}`);
  }
  await ctx.close();
  return errs.map((e) => `FAIL cURL share link (${output}) ${e}`);
}

/** The tools page search, the welcome tour (new visitors only, not on a shared link) and the result header's fit. */
async function checkWorkspace(browser, base) {
  const errs = [];
  const open = async (path, onboarded, viewport) => {
    const ctx = await browser.newContext({ viewport });
    if (onboarded) await ctx.addInitScript(() => localStorage.setItem("formaty-onboarded", "1"));
    const page = await ctx.newPage();
    await page.goto(base + path);
    return page;
  };
  const step = async (name, run) => {
    try {
      await run();
    } catch (e) {
      errs.push(`FAIL ${name} error: ${e.message.split("\n")[0]}`);
    }
  };
  const desktop = { width: 1280, height: 800 };
  const link = (state) => `/playground#j:${encodeURIComponent(JSON.stringify(state))}`;
  await Promise.all([
    step("tools search", async () => {
      const page = await open("/tools", true, desktop);
      const rows = page.locator("main li");
      const total = await rows.count();
      await page.getByRole("searchbox").fill("yaml json");
      await page.getByText(/^\d+ tools$/).waitFor();
      await page.waitForFunction((n) => document.querySelectorAll("main li").length < n, total);
      if (!(await page.getByRole("link", { name: "JSON to YAML Converter" }).count())) errs.push("FAIL tools search misses JSON to YAML");
      await page.getByRole("searchbox").fill("zzzz");
      await page.getByText("No tool matches").waitFor();
      await page.context().close();
    }),
    step("welcome tour", async () => {
      const page = await open("/playground", false, desktop);
      const tour = page.getByRole("dialog", { name: "Product tour" });
      await tour.waitFor();
      for (const n of [1, 2, 3]) {
        await tour.getByText(`${n}/3`).waitFor();
        await tour.getByRole("button", { name: n < 3 ? "Next" : "Done" }).click();
      }
      await tour.waitFor({ state: "detached" });
      await page.context().close();
    }),
    step("tour on a shared link", async () => {
      const page = await open(link({ input: '{"a":1}' }), false, desktop);
      await page.getByRole("button", { name: "Options", exact: true }).waitFor();
      await page.waitForTimeout(3000); // it opens 1.2s after load
      if (await page.getByRole("dialog", { name: "Product tour" }).count()) errs.push("FAIL the welcome tour opened on a shared link");
      await page.context().close();
    }),
    step("result header", async () => {
      await Promise.all([360, 390, 480, 640, 768, 1024, 1280, 1600].map(async (width) => {
        const state = width < 480 ? { activeOperation: "generateTypes", typeLanguage: "typescript" } : {}; // a long label
        const page = await open(link({ input: '{"a":1}', ...state }), true, { width, height: 800 });
        const options = page.getByRole("button", { name: "Options", exact: true });
        await page.locator('[data-tour="status-bar"]').waitFor();
        await page.waitForTimeout(1500);
        if (!(await options.isVisible())) errs.push(`FAIL Options is not visible at ${width}px`);
        else {
          const bad = await options.evaluate((el) => {
            const own = el.getBoundingClientRect();
            const row = [...document.querySelectorAll('[data-tour="toolbar-menus"] button, [data-tour="view-switcher"], button')].filter((b) => {
              const r = b.getBoundingClientRect();
              return b !== el && r.width > 0 && r.top < own.bottom && r.bottom > own.top && !el.contains(b) && !b.contains(el);
            });
            const hit = row.find((b) => {
              const r = b.getBoundingClientRect();
              return r.left < own.right - 1 && r.right > own.left + 1;
            });
            return own.right > innerWidth ? "runs off the page" : hit ? `overlaps "${hit.textContent.trim()}"` : null;
          });
          if (bad) errs.push(`FAIL Options ${bad} at ${width}px`);
          const cut = await page.locator('[data-tour="toolbar-menus"] .truncate').first().evaluate((e) => e.scrollWidth > e.clientWidth);
          if (cut) errs.push(`FAIL the output picker's label is cut off at ${width}px`);
        }
        if (process.env.SMOKE_SHOTS) await page.screenshot({ path: `${process.env.SMOKE_SHOTS}/w${width}.png` });
        await page.context().close();
      }));
    }),
  ]);
  return errs;
}

/** Things that need more than a page load. Each runs in its own fresh profile. */
async function checkSpeedAndOffline(browser, base) {
  const errs = [];
  const run = async (name, fn, options) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block", ...options });
    await ctx.addInitScript(() => localStorage.setItem("formaty-onboarded", "1"));
    try {
      await fn(await ctx.newPage(), ctx);
    } catch (e) {
      errs.push(`FAIL ${name}: ${e.message.split("\n")[0]}`);
    }
    await ctx.close();
  };
  const want = (ok, message) => {
    if (!ok) throw new Error(message);
  };
  const link = (state) => `${base}/playground#j:${encodeURIComponent(JSON.stringify(state))}`;
  const editors = (page) => page.locator(".monaco-editor .view-lines");
  /** Pastes into the plain text box or the editor, whichever is there. */
  const paste = (page, text) =>
    page.evaluate((t) => {
      const data = new DataTransfer();
      data.setData("text/plain", t);
      (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
  const axeRun = async (page, rules) => {
    await page.addScriptTag({ path: AXE });
    const found = await page.evaluate(() => axe.run(document, { resultTypes: ["violations"] }));
    const bad = found.violations.filter((v) => v.impact === "serious" || v.impact === "critical" || rules.includes(v.id));
    want(!bad.length, bad.map((v) => `axe ${v.id} at ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`).join("; "));
  };

  await Promise.all([
    run("offline after one visit", async (page, ctx) => {
      await page.goto(base + "/json-to-yaml");
      await page.evaluate(async () => {
        const until = Date.now() + 40000;
        while (!(await caches.match("/__saved__"))) {
          if (Date.now() > until) throw new Error("the app was not saved for offline use");
          await new Promise((r) => setTimeout(r, 200));
        }
      });
      want((await page.evaluate(() => caches.keys())).join() === `formaty-${JSON.parse(readFileSync(join(OUT, "version.json"), "utf8")).id}`, "the saved copy is not named after this build");
      // Online with the saved copy, as on every later visit.
      await page.goto(link({ input: "b: 2" }));
      await page.getByText('"b": 2').first().waitFor({ timeout: 15000 });
      await ctx.setOffline(true);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(link({ input: "a: 1" }));
      await editors(page).first().waitFor({ timeout: 15000 });
      await page.getByText('"a": 1').first().waitFor({ timeout: 15000 });
      await page.goto(base + "/json-to-yaml?x=1");
      await page.locator("h1").first().waitFor();
      await page.goto(base + "/json-to-xml");
      await page.getByRole("heading", { name: "You are offline" }).waitFor();
      want(!errors.length, errors[0]);
    }, { serviceWorkers: "allow" }),
    run("typing before the editor has loaded", async (page) => {
      const held = [];
      const isEditor = (url) => statSync(join(OUT, new URL(url).pathname)).size > 1_000_000;
      await page.route("**/_next/static/chunks/*.js", (route) => (isEditor(route.request().url()) ? held.push(() => route.continue()) : route.continue()));
      await page.goto(base + "/playground");
      const box = page.getByRole("textbox", { name: "Input", exact: true });
      await box.fill('{"b":[1,2]}');
      await page.getByRole("textbox", { name: "Result" }).waitFor();
      await box.evaluate((el) => el.setSelectionRange(9, 9));
      want(held.length > 0, "the editor was not held back");
      held.forEach((go) => go());
      await editors(page).first().waitFor({ timeout: 15000 });
      await page.waitForFunction(() => !document.querySelector("textarea[aria-label=Input]"));
      await page.keyboard.type("0");
      await page.waitForFunction(() => document.querySelector(".view-lines").textContent.replace(/\s/g, "").includes('{"b":[1,20]}'), null, { timeout: 5000 });
    }),
    run("a 1 MB list", async (page) => {
      await page.goto(base + "/playground");
      await editors(page).first().waitFor();
      const rows = Array.from({ length: 9000 }, (_, id) => ({ id, name: `Customer number ${id}`, email: `customer${id}@example.com`, note: "x".repeat(30) }));
      await page.locator("#import-json-file").setInputFiles({ name: "big.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(rows)) });
      await editors(page).nth(1).getByText("Customer number 0").waitFor({ timeout: 20000 });
      want(!(await page.getByText("Table view is disabled").count()), "opened in the switched-off table view");
    }),
    run("JSON Lines", async (page) => {
      await page.goto(link({ input: '{"id":1}\n{"id":2}' }));
      await page.getByText("Valid JSON Lines").waitFor();
      await editors(page).first().waitFor();
      await page.waitForTimeout(1500);
      want(!(await page.locator(".squiggly-error").count()), "marked as an error in the editor");
    }),
    run("pasted cells", async (page) => {
      await page.goto(base + "/playground");
      await editors(page).first().waitFor();
      await page.getByRole("textbox", { name: "Input", exact: true }).focus();
      await paste(page, "city\tpeople\nPune\t7\nOslo\t1");
      await page.getByRole("cell", { name: "Pune" }).or(page.getByRole("gridcell", { name: "Pune" })).first().waitFor({ timeout: 8000 });
    }),
    ...["light", "dark"].map((colorScheme) =>
      run(`Compare, ${colorScheme}`, async (page) => {
        await page.goto(link({ activeOperation: "diff", diffLeftInput: '{"a":1,"b":2}', diffRightInput: '{"a":1,"b":3}' }));
        await page.locator(".monaco-diff-editor .view-lines").nth(1).waitFor({ timeout: 15000 });
        await page.waitForTimeout(1000);
        await axeRun(page, ["page-has-heading-one"]);
      }, { colorScheme }),
    ),
  ]);
  return errs;
}

const t0 = Date.now();
const xml = readFileSync(join(OUT, "sitemap.xml"), "utf8");
const routes = [...new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname).concat("/playground"))];
routes.push(UNKNOWN);
// SMOKE_ONLY=extra skips the page loads while working on the other checks.
if (process.env.SMOKE_ONLY === "extra") routes.length = 0;
const jobs = routes.flatMap((r) => VIEWPORTS.map((vp) => [r, vp]));

const server = await serve();
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch({ channel: process.env.SMOKE_CHANNEL });
const failures = [];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (let job; (job = jobs.shift()); ) failures.push(...(await check(browser, base, ...job)));
  }),
);
failures.push(...(await checkCurlLink(browser, base, "JSON", {})));
failures.push(...(await checkCurlLink(browser, base, "TypeScript", { activeOperation: "generateTypes", typeLanguage: "typescript" })));
for (const found of await Promise.all([checkWorkspace(browser, base), checkSpeedAndOffline(browser, base)])) failures.push(...found);
await browser.close();
server.close();

failures.sort().forEach((f) => console.log(f));
const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`${routes.length} routes x ${VIEWPORTS.length} viewports, ${failures.length} failure(s), ${secs}s`);
process.exit(failures.length ? 1 : 0);
