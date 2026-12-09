// Every place that carries the SDK's version. One version for the whole SDK: the npm package, the C# library, the
// Unity packages and the Godot addon. The multiplayer SDK's own SDK_VERSION (packages/js/src/multiplayer/nimble.ts),
// which a game's multiplayer.json names as its "sdk", is the platform's and changes only when the platform's does.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const json = (path) => ({
  path,
  read: () => JSON.parse(readFileSync(join(root, path), "utf8")).version,
  write: (version) => {
    const text = readFileSync(join(root, path), "utf8");
    writeFileSync(join(root, path), text.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`));
  },
});
const pattern = (path, re) => ({
  path,
  read: () => re.exec(readFileSync(join(root, path), "utf8"))?.[2],
  write: (version) => {
    const text = readFileSync(join(root, path), "utf8");
    writeFileSync(join(root, path), text.replace(re, `$1${version}$3`));
  },
});

export const places = [
  json("packages/js/package.json"),
  pattern("packages/csharp/src/NimbleFox.Multiplayer.csproj", /(<Version>)([^<]+)(<\/Version>)/),
  json("packages/unity/com.nimblefox.multiplayer/package.json"),
  json("packages/unity/com.nimblefox.purchasing/package.json"),
  json("packages/unity/com.nimblefox.platform/package.json"),
  pattern("packages/godot/addons/nimblefox/plugin.cfg", /(version=")([^"]+)(")/),
  pattern("packages/godot/addons/nimblefox/nimblefox.gd", /(const SDK_VERSION := ")([^"]+)(")/),
];

export const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
