import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { distTag } from "./npm-dist-tag.mjs";
import { notesFor } from "./release-notes.mjs";
import { places, semver } from "./versions.mjs";

const changelog = `# Changelog

## [Unreleased]

## [2.1.0] - 2027-01-01

### Fixed

- A thing.

## [2.0.0] - 2026-12-09

- First.

[2.1.0]: https://example.com
`;

test("release notes are the version's section only", () => {
  assert.equal(notesFor(changelog, "2.1.0"), "### Fixed\n\n- A thing.\n");
  assert.equal(notesFor(changelog, "2.0.0"), "- First.\n");
  assert.equal(notesFor(changelog, "3.0.0"), undefined);
});

test("prereleases go to npm's next tag", () => {
  assert.equal(distTag("v2.1.0"), "latest");
  assert.equal(distTag("v2.1.0-beta.1"), "next");
});

test("every package carries one semantic version, and the checker agrees", () => {
  const versions = new Set(places.map((p) => p.read()));
  assert.equal(versions.size, 1);
  assert.match([...versions][0], semver);
  assert.match(execFileSync(process.execPath, ["scripts/check-versions.mjs"], { encoding: "utf8" }), /are \d+\.\d+\.\d+/);
});

test("the check refuses a tag that isn't the version", () => {
  assert.throws(() => execFileSync(process.execPath, ["scripts/check-versions.mjs", "--tag", "v0.0.1"], { stdio: "pipe" }));
});
