// Tests: package.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const unity = fileURLToPath(new URL("..", import.meta.url));
const tests = fileURLToPath(new URL(".", import.meta.url));
const core = join(unity, "Runtime/Core");
const src = join(unity, "../../csharp/src");

test("the Unity package.json has no \"type\" (Unity reserves it; \"module\" marks an engine module)", () => {
  const pkg = JSON.parse(readFileSync(join(unity, "package.json"), "utf8"));
  assert.equal(pkg.name, "com.nimblefox.multiplayer");
  assert.ok(!Object.hasOwn(pkg, "type"), `package.json has "type": ${JSON.stringify(pkg.type)}`);
});

test("the package's Node tests are ES modules by the package.json beside them in Tests~, and no other script is in the package", () => {
  const own = JSON.parse(readFileSync(join(tests, "package.json"), "utf8"));
  assert.equal(own.type, "module", "Tests~/package.json makes its .ts files ES modules");
  const scripts: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const st = lstatSync(path);
      if (st.isDirectory() && name !== "node_modules") walk(path);
      else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(name)) scripts.push(relative(unity, path).split(sep).join("/"));
    }
  };
  walk(unity);
  assert.deepEqual(scripts.filter((s) => !s.startsWith("Tests~/")), [], "a Node script outside Tests~ would be a CommonJS file under the type-less manifest");
});

test("every Runtime/Core/*.cs is a copy of the file of the same name in packages/csharp/src, with its own .meta", () => {
  const copies = readdirSync(core).filter((n) => n.endsWith(".cs"));
  assert.ok(copies.length > 0, "Runtime/Core has .cs files");
  for (const name of copies) {
    const path = join(core, name);
    assert.ok(lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink(), `${name} is a regular file (a link breaks a git install on Windows)`);
    assert.ok(readFileSync(path).equals(readFileSync(join(src, name))), `${name}: the same bytes as packages/csharp/src/${name} (run node scripts/sync-unity-core.mjs)`);
    assert.ok(existsSync(join(core, `${name}.meta`)) && lstatSync(join(core, `${name}.meta`)).isFile(), `${name}.meta is a file of the package`);
  }
});

test("the copies are exactly packages/csharp/src/*.cs", () => {
  const copies = readdirSync(core).filter((n) => n.endsWith(".cs")).sort();
  const sources = readdirSync(src).filter((n) => n.endsWith(".cs") && lstatSync(join(src, n)).isFile()).sort();
  assert.deepEqual(copies, sources);
});
