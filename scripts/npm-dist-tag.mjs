// The npm dist-tag for a release tag: "latest" for v2.1.0, "next" for a prerelease such as v2.1.0-beta.1.
export const distTag = (tag) => (tag.includes("-") ? "next" : "latest");
if (import.meta.url === `file://${process.argv[1]}`) process.stdout.write(distTag(process.argv[2] ?? ""));
