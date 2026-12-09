// Tests: the package as Unity installs it from a git URL: every file and folder outside Tests~ has a .meta, every
// .meta has its file, and no GUID is shared with another Nimble Fox package.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const unity = fileURLToPath(new URL("..", import.meta.url));
const packages = join(unity, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name.endsWith("~") || name.startsWith(".")) continue;
    const path = join(dir, name);
    out.push(path);
    if (statSync(path).isDirectory()) walk(path, out);
  }
  return out;
}

test("package.json names the package and has no \"type\"", () => {
  const pkg = JSON.parse(readFileSync(join(unity, "package.json"), "utf8"));
  assert.equal(pkg.name, "com.nimblefox.platform");
  assert.ok(!Object.hasOwn(pkg, "type"));
});

test("every file and folder has a .meta, and every .meta has its file", () => {
  const all = walk(unity);
  for (const path of all.filter((p) => !p.endsWith(".meta"))) assert.ok(existsSync(`${path}.meta`), `${relative(unity, path)} has no .meta`);
  for (const meta of all.filter((p) => p.endsWith(".meta"))) assert.ok(existsSync(meta.slice(0, -5)), `${relative(unity, meta)} has no file`);
});

test("no GUID is shared between the Nimble Fox Unity packages", () => {
  const seen = new Map<string, string>();
  for (const pkg of readdirSync(packages)) {
    for (const meta of walk(join(packages, pkg)).filter((p) => p.endsWith(".meta"))) {
      const guid = /^guid: ([0-9a-f]{32})$/m.exec(readFileSync(meta, "utf8"))?.[1];
      assert.ok(guid, `${meta} has no guid`);
      assert.ok(!seen.has(guid), `${meta} shares its guid with ${seen.get(guid)}`);
      seen.set(guid, meta);
    }
  }
});
