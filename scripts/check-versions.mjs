// Fails unless every package carries the same version, and CHANGELOG.md has a section for it.
//   node scripts/check-versions.mjs [--tag vX.Y.Z]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { places, root, semver } from "./versions.mjs";

const found = places.map((place) => [place.path, place.read()]);
const version = found[0][1];
const problems = found.filter(([, v]) => v !== version).map(([path, v]) => `${path} is ${v}, not ${version}`);
if (!semver.test(version ?? "")) problems.push(`${version} isn't a semantic version`);
const tagAt = process.argv.indexOf("--tag");
if (tagAt >= 0 && process.argv[tagAt + 1] !== `v${version}`) problems.push(`the tag ${process.argv[tagAt + 1]} isn't v${version}`);
const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
if (!new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\]`, "m").test(changelog)) problems.push(`CHANGELOG.md has no "## [${version}]" section`);
if (problems.length) {
  process.stderr.write(`Versions don't agree:\n${problems.map((p) => `- ${p}`).join("\n")}\nSet them all with: npm run version:set -- <version>\n`);
  process.exit(1);
}
process.stdout.write(`All ${places.length} packages are ${version}.\n`);
