// Prints the CHANGELOG.md section of one version, for its GitHub release.
//   node scripts/release-notes.mjs 2.0.0
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./versions.mjs";

export function notesFor(changelog, version) {
  const lines = changelog.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) return undefined;
  const end = lines.findIndex((l, i) => i > start && (l.startsWith("## [") || /^\[[^\]]+\]: /.test(l)));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim() + "\n";
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const version = process.argv[2];
  const notes = notesFor(readFileSync(join(root, "CHANGELOG.md"), "utf8"), version);
  if (!notes) {
    process.stderr.write(`CHANGELOG.md has no "## [${version}]" section.\n`);
    process.exit(1);
  }
  process.stdout.write(notes);
}
