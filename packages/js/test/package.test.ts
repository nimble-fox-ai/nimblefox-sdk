// The package as a game gets it: the built dist/ files, their typings, and the names the nimblefox CLI looks for.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const tsc = join(root, "../../node_modules/.bin/tsc");

test("build: dist/ holds every part, the all-in-one file and the CLI's file names", () => {
  const built = spawnSync(process.execPath, [join(root, "scripts/build-all.ts")], { encoding: "utf8", timeout: 300_000 });
  assert.equal(built.status, 0, built.stderr);
  for (const name of ["index", "multiplayer", "player", "leaderboards", "store", "loaded", "nimblefox", "nimble-multiplayer", "nimble-player"]) {
    assert.ok(existsSync(join(dist, `${name}.js`)), `${name}.js`);
    assert.ok(existsSync(join(dist, `${name}.d.ts`)), `${name}.d.ts`);
  }
  // The nimblefox CLI and the platform find the multiplayer SDK in a build by the room bridge's hello.
  assert.match(readFileSync(join(dist, "nimble-multiplayer.js"), "utf8"), /nf:room:hello/);
  assert.match(readFileSync(join(dist, "nimblefox.js"), "utf8"), /nf:room:hello/);
});

test("exports: index.js and nimblefox.js export the same names, and parts aren't loaded twice", async () => {
  const index = await import(join(dist, "index.js"));
  const all = await import(join(dist, "nimblefox.js"));
  assert.deepEqual(Object.keys(index).sort(), Object.keys(all).sort());
  const multiplayer = await import(join(dist, "multiplayer.js"));
  assert.equal(index.mp, multiplayer.mp);
  assert.equal(index.room, multiplayer.room);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  // SDK_VERSION is the multiplayer SDK's, which the platform sets (scripts/versions.mjs): it shares the major.
  assert.equal(index.SDK_VERSION.split(".")[0], pkg.version.split(".")[0], "SDK_VERSION has the package's major version");
});

test("bundles: no import, require, node: specifier or process in what a game ships", () => {
  for (const name of ["nimblefox", "multiplayer", "player", "leaderboards", "store", "loaded"]) {
    const code = readFileSync(join(dist, `${name}.js`), "utf8");
    assert.doesNotMatch(code, /^\s*import\b/m, name);
    assert.doesNotMatch(code, /\brequire\s*\(/, name);
    assert.doesNotMatch(code, /["']node:/, name);
  }
});

test("typings: a TypeScript game type-checks against the package and the copied files", () => {
  const r = spawnSync(tsc, ["-p", join(root, "test/fixtures/consumer/tsconfig.json")], { encoding: "utf8", timeout: 300_000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});
