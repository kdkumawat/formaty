// Emits out/version.json mirroring the build id baked into the client bundle.
// Runs after `next build` so the static export ships a version the running
// app can fetch and compare. Reads the same id next.config.ts wrote to
// `.next/formaty-build-id`; falls back to a fresh timestamp if missing so
// the script is safe to run in isolation.
import { writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

let buildId = "";
try {
  buildId = readFileSync(join(process.cwd(), ".next", "formaty-build-id"), "utf8").trim();
} catch {
  /* file missing - run in isolation, compute fresh */
}
if (!buildId) buildId = `${Date.now()}`;

const version = process.env.npm_package_version ?? "0.0.0";
const outDir = join(process.cwd(), "out");

if (!existsSync(outDir)) {
  mkdirSync(outDir, { recursive: true });
}

writeFileSync(
  join(outDir, "version.json"),
  JSON.stringify({ id: buildId, v: version, t: Date.now() }),
  "utf8",
);
console.log(`wrote out/version.json (id=${buildId})`);

// Offline support (see public/sw.js): stamp the worker so each deploy gets its own cache, and list what the
// playground needs without a connection. The graph view's two big files (over 1 MB, not in the editor) are
// left out; they are saved when someone opens a graph.
const swFile = join(outDir, "sw.js");
if (existsSync(swFile)) {
  writeFileSync(swFile, readFileSync(swFile, "utf8").replace("__BUILD_ID__", buildId), "utf8");
  const staticDir = join(outDir, "_next", "static");
  const files = readdirSync(staticDir, { recursive: true })
    .map((f) => String(f).replaceAll("\\", "/"))
    .filter((f) => /\.(js|css|woff2|ttf)$/.test(f) && statSync(join(staticDir, f)).isFile())
    .filter((f) => statSync(join(staticDir, f)).size < 1_000_000 || readFileSync(join(staticDir, f), "utf8").includes("monaco-editor"));
  writeFileSync(join(outDir, "offline.json"), JSON.stringify(["/playground", "/", ...files.map((f) => `/_next/static/${f}`)]), "utf8");
  console.log(`wrote out/offline.json (${files.length} files)`);
}
