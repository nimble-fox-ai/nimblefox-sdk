// Builds dist/: what the npm package ships and what a GitHub release attaches.
//   node scripts/build-all.ts
//
// - multiplayer.js, player.js, leaderboards.js, store.js, loaded.js: one self-contained ES module per part, each with
//   its .d.ts. index.js re-exports them, so a game that imports both "@nimblefox/sdk" and a part gets one copy.
// - nimblefox.js: every part in one file with no imports, for a game without a bundler to copy beside index.html.
// - nimblefox.global.js and nimblefox-services.global.js: classic scripts for game engines (see src/bridge.ts).
// - nimble-multiplayer.js and nimble-player.js: the same bundles under the names the nimblefox CLI and the platform's
//   docs use, for a game that ships only that part.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

process.removeAllListeners("warning");
const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "../src");
const dist = join(here, "../dist");
const version = JSON.parse(readFileSync(join(here, "../package.json"), "utf8")).version as string;

function run(script: string, args: string[]) {
  const r = spawnSync(process.execPath, [join(here, script), ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${script} ${args.join(" ")} failed:\n${r.stdout}${r.stderr}`);
}

const parts: [name: string, entry: string, banner: string][] = [
  ["multiplayer", "multiplayer/nimble-multiplayer.ts", "multiplayer.js: online play in rooms, for games on Nimble Fox."],
  ["player", "player.js", "player.js: who is playing, saves, per-game data and achievements, for games on Nimble Fox."],
  ["leaderboards", "leaderboards.ts", "leaderboards.js: hosted leaderboards, for games on Nimble Fox."],
  ["store", "store.ts", "store.js: in-game purchases through Nimble Fox's store."],
  ["loaded", "loaded.ts", "loaded.js: the ready signal, for games on Nimble Fox."],
];

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const [name, entry, banner] of parts) {
  run("build.ts", ["--entry", join(src, entry), "--out", join(dist, `${name}.js`), "--banner", `${banner} SDK ${version}.`]);
  if (entry.endsWith(".js")) copyFileSync(join(src, entry.replace(/\.js$/, ".d.ts")), join(dist, `${name}.d.ts`));
  else run("build-types.ts", ["--entry", join(src, entry), "--out", join(dist, `${name}.d.ts`)]);
}

// index.js and index.d.ts: src/index.ts with each part's path as its bundle's.
const index = readFileSync(join(src, "index.ts"), "utf8")
  .replace(/"\.\/multiplayer\/nimble-multiplayer\.ts"/g, '"./multiplayer.js"')
  .replace(/"\.\/([a-z]+)\.ts"/g, '"./$1.js"');
writeFileSync(join(dist, "index.d.ts"), index);
writeFileSync(join(dist, "index.js"), stripTypeScriptTypes(index, { mode: "strip" }).replace(/^\s*\n/gm, ""));

run("build.ts", ["--entry", join(src, "index.ts"), "--out", join(dist, "nimblefox.js"), "--banner", `nimblefox.js: the whole Nimble Fox SDK ${version} in one file.`]);
run("build-types.ts", ["--entry", join(src, "index.ts"), "--out", join(dist, "nimblefox.d.ts")]);

// The engine builds: classic scripts (no import or export) that set globalThis.NimbleFoxSDK and NimbleFoxBridge.
for (const [entry, name, banner] of [
  ["global.ts", "nimblefox.global.js", `nimblefox.global.js: the whole Nimble Fox SDK ${version} and its engine bridge, as globals.`],
  ["services-global.ts", "nimblefox-services.global.js", `nimblefox-services.global.js: Nimble Fox SDK ${version}'s services and its engine bridge, as globals.`],
]) {
  const file = join(dist, name);
  run("build.ts", ["--entry", join(src, entry), "--out", file, "--banner", banner]);
  const text = readFileSync(file, "utf8").replace(/\nexport const \{\s*\} = __m0;\s*$/, "\n");
  if (/^\s*(import|export)\b/m.test(text)) throw new Error(`${name} still has an import or export`);
  writeFileSync(file, text);
}

for (const [from, to] of [["multiplayer", "nimble-multiplayer"], ["player", "nimble-player"]]) {
  copyFileSync(join(dist, `${from}.js`), join(dist, `${to}.js`));
  copyFileSync(join(dist, `${from}.d.ts`), join(dist, `${to}.d.ts`));
}
process.stdout.write(`built dist/ for @nimblefox/sdk ${version}\n`);
