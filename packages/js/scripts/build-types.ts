// Writes one .d.ts for a bundle that scripts/build.ts made: it declares every name the entry exports, for a game that
// ships the bundle with this file beside it.
//   node scripts/build-types.ts --out <file.d.ts> [--entry <src file>]
// tsc (typescript in the workspace's node_modules) emits one declaration file per module; as build.ts does for the
// code, each module other than the entry becomes a namespace of its own, and its imports become aliases into the
// namespaces it imports from. A plain .js module brings its own .d.ts beside it. Only the import and export forms tsc
// emits for these sources are understood; anything else fails the build rather than produce wrong typings. What the
// sources mark `@internal` is left out.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const outArg = option("--out");
if (!outArg) {
  process.stderr.write("usage: node scripts/build-types.ts --out <file.d.ts> [--entry <src file>]\n");
  process.exit(2);
}
const out = resolve(outArg);
const ENTRY = resolve(option("--entry") ?? join(here, "../src/multiplayer/nimble-multiplayer.ts"));

// `import { a, type b } from "./x.ts";`, `import type { … } from …`, `export { … } from …`, `export type { … } from …`.
const IMPORT = /^(import|export)( type)?\s*\{([^}]*)\}\s*from\s*"([^"]+)";[ \t]*$/gm;

const scratch = mkdtempSync(join(tmpdir(), "nimble-types-"));
try {
  const emitted = join(scratch, "d");
  const tsc = spawnSync(join(root, "node_modules/.bin/tsc"), [
    "--ignoreConfig", "--declaration", "--emitDeclarationOnly", "--stripInternal", "--allowImportingTsExtensions", "--strict",
    "--module", "nodenext", "--target", "es2024", "--lib", "es2024", "--types", "node", "--skipLibCheck",
    "--rootDir", resolve(here, ".."), "--outDir", emitted, ENTRY,
  ], { encoding: "utf8" });
  if (tsc.status !== 0) throw new Error(`tsc failed (exit ${tsc.status ?? tsc.signal}):\n${tsc.stdout}${tsc.stderr}`);
  const declared = (file: string) =>
    file.endsWith(".js") ? file.replace(/\.js$/, ".d.ts") : join(emitted, relative(resolve(here, ".."), file).replace(/\.ts$/, ".d.ts"));

  const names = new Map<string, string>(); // module file → its namespace
  const blocks: string[] = [];
  /** A module's declarations with its imports as aliases; `load` gives each imported module's namespace. */
  const body = (file: string): string => {
    // Each local name once (the entry both imports and re-exports createNimble), exported if any statement exports it.
    const aliases = new Map<string, { target: string; exported: boolean }>();
    let code = readFileSync(declared(file), "utf8").replace(/^export \{\};\n?/m, "");
    code = code.replace(IMPORT, (_, kind: string, _type: string, list: string, spec: string) => {
      if (!spec.startsWith(".")) throw new Error(`${relative(root, file)} imports ${spec}: the typings have no outside modules`);
      const ns = load(resolve(dirname(file), spec));
      for (const s of list.split(",").map((s) => s.trim().replace(/^type\s+/, "")).filter((s) => s !== "")) {
        const m = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(s);
        if (!m) throw new Error(`can't bundle the specifier "${s}" in ${relative(root, file)}`);
        const local = m[2] ?? m[1];
        const known = aliases.get(local);
        if (known && known.target !== `${ns}.${m[1]}`) throw new Error(`${local} names two things in ${relative(root, file)}`);
        aliases.set(local, { target: `${ns}.${m[1]}`, exported: kind === "export" || !!known?.exported });
      }
      return "";
    });
    const left = /^(?:import|export \*|export default|export =|declare global|declare module)\b.*$/m.exec(code);
    if (left) throw new Error(`can't bundle "${left[0]}" in ${relative(root, file)}`);
    const lines = [...aliases].map(([local, a]) => `${a.exported ? "export " : ""}import ${local} = ${a.target};`);
    return [...lines, code.replace(/^\n+/, "")].join("\n");
  };
  const load = (file: string): string => {
    const known = names.get(file);
    if (known) return known;
    const ns = `__m${names.size}`;
    names.set(file, ns);
    // Inside a namespace every declaration is already ambient: `declare` goes.
    const code = body(file).replace(/^(export )?declare /gm, "$1");
    blocks.push(`declare namespace ${ns} {\n${code.trimEnd().replace(/^(?=.)/gm, "    ")}\n}`);
    return ns;
  };
  const entry = body(ENTRY);
  const head = `// Typings of the Nimble Fox SDK bundle beside this file, of the same name. Built from @nimblefox/sdk. Do not edit.\n`;
  writeFileSync(out, `${head}${blocks.join("\n")}\n${entry}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
