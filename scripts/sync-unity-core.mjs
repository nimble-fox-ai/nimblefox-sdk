// The Unity package carries its own copy of the C# core (packages/csharp/src/*.cs) in Runtime/Core, because Unity
// installs a package from a git URL as plain files and a symbolic link doesn't survive a checkout on Windows.
//   node scripts/sync-unity-core.mjs           copies the core into the Unity package
//   node scripts/sync-unity-core.mjs --check   fails if the copy differs (CI runs this)
// A new core file needs a .meta file in Runtime/Core too: Unity makes one when the package is opened in a project.
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { root } from "./versions.mjs";

const src = join(root, "packages/csharp/src");
const core = join(root, "packages/unity/com.nimblefox.multiplayer/Runtime/Core");
const check = process.argv.includes("--check");
const sources = readdirSync(src).filter((n) => n.endsWith(".cs")).sort();
const copies = readdirSync(core).filter((n) => n.endsWith(".cs")).sort();
const problems = [];
for (const name of sources) {
  const same = existsSync(join(core, name)) && readFileSync(join(core, name)).equals(readFileSync(join(src, name)));
  if (same) continue;
  if (check) problems.push(`Runtime/Core/${name} differs from packages/csharp/src/${name}`);
  else copyFileSync(join(src, name), join(core, name));
  if (!existsSync(join(core, `${name}.meta`))) problems.push(`Runtime/Core/${name}.meta is missing`);
}
for (const name of copies.filter((n) => !sources.includes(n))) {
  if (check) problems.push(`Runtime/Core/${name} has no source in packages/csharp/src`);
  else rmSync(join(core, name)), rmSync(join(core, `${name}.meta`), { force: true });
}
if (problems.length) {
  process.stderr.write(`${problems.join("\n")}\n${check ? "Run: node scripts/sync-unity-core.mjs\n" : ""}`);
  process.exit(1);
}
process.stdout.write(check ? "The Unity package's core matches packages/csharp/src.\n" : "Copied the C# core into the Unity package.\n");
