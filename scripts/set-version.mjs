// Sets one version everywhere the SDK carries it.
//   npm run version:set -- 2.1.0
import { places, semver } from "./versions.mjs";

const version = process.argv[2];
if (!semver.test(version ?? "")) {
  process.stderr.write("usage: npm run version:set -- <major.minor.patch>\n");
  process.exit(2);
}
for (const place of places) place.write(version);
process.stdout.write(`Set ${places.length} places to ${version}. Add a "## [${version}]" section to CHANGELOG.md.\n`);
