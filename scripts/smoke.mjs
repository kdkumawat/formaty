// Route-wide smoke check. Usage: bun run build && node scripts/smoke.mjs
// Serves out/ locally and loads every sitemap route (+ /playground, + one unknown
// route that must 404) in headless Chromium at desktop-light and mobile-dark.
// Fails on non-200, pageerror, console.error, same-origin requests >= 400,
// horizontal overflow, and serious/critical axe violations. No screenshots.
// Also opens cURL share links and fails if one sends its request before Send request is pressed.
// Also checks the tools page search, the welcome tour and that the result header's Options button fits.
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
  ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".xml": "application/xml",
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
  const ctx = await browser.newContext(opts);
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

const t0 = Date.now();
const xml = readFileSync(join(OUT, "sitemap.xml"), "utf8");
const routes = [...new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname).concat("/playground"))];
routes.push(UNKNOWN);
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
failures.push(...(await checkWorkspace(browser, base)));
await browser.close();
server.close();

failures.sort().forEach((f) => console.log(f));
const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`${routes.length} routes x ${VIEWPORTS.length} viewports, ${failures.length} failure(s), ${secs}s`);
process.exit(failures.length ? 1 : 0);
