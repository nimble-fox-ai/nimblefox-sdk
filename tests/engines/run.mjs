// Plays each engine's smoke game (a folder of tests/engines with its index.html) in headless Chromium, framed by host.html
// in an opaque-origin sandbox, with every request to another host refused, as on Nimble Fox.
//
//   node tests/engines/run.mjs js/build c/build rust/build godot/build
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { chromium } from "playwright";

const root = import.meta.dirname;
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".pck": "application/octet-stream", ".json": "application/json", ".apk": "application/octet-stream", ".tar": "application/octet-stream", ".py": "text/plain" };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  try {
    const body = await readFile(join(root, path));
    const headers = { "content-type": types[extname(path)] ?? "application/octet-stream", "access-control-allow-origin": "*" };
    // A game's page gets the CSP Nimble Fox sends a version holding WebAssembly (webCsp in Nimble Fox's
    // server/web-player.ts): its sandbox makes the origin opaque, so even its own files are fetched cross-origin.
    if (path.endsWith("/index.html")) {
      const folder = `${base}${path.slice(0, -"index.html".length)}`;
      headers["content-security-policy"] = `sandbox allow-scripts allow-pointer-lock; default-src 'none'; script-src ${folder} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; style-src ${folder} 'unsafe-inline'; connect-src ${folder}; img-src ${folder} data: blob:; media-src ${folder} blob:; font-src ${folder} data:; worker-src blob:; frame-src 'none'; object-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;
    }
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(0);
const base = `http://localhost:${server.address().port}`;
const expected = "best 4200, echo 7, loaded";

const browser = await chromium.launch();
let failed = 0;
for (const engine of process.argv.slice(2)) {
  const page = await browser.newPage();
  const refused = [];
  await page.route("**/*", (route) => (route.request().url().startsWith(base) ? route.continue() : (refused.push(route.request().url()), route.abort())));
  const logs = [];
  page.on("console", (m) => logs.push(m.text()));
  page.on("pageerror", (e) => logs.push(String(e)));
  await page.goto(`${base}/host.html?game=${engine}`);
  const got = await Promise.race([page.evaluate(() => window.result), new Promise((r) => setTimeout(() => r("timed out"), 120_000))]);
  const ok = got === expected;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${engine}: ${got}`);
  if (!ok) {
    for (const url of refused) console.log(`  refused (another host): ${url}`);
    for (const line of logs.slice(-20)) console.log(`  console: ${line}`);
  }
  await page.close();
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
