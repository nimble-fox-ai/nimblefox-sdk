// Builds one self-contained ES module with no import, require, `node:` specifier or `process`, from an entry and the
// modules it reaches, for a game that ships the SDK as a file beside its own.
//   node scripts/build.ts --out <file> [--entry <src file>] [--banner <first line>]
// No dependency: Node's own type stripping (the sources are erasable TypeScript), then each module wrapped in a
// function scope whose exports the modules that import it destructure. Only the import and export forms these
// sources use are understood; anything else fails the build rather than produce a wrong bundle.
import { stripTypeScriptTypes } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

process.removeAllListeners("warning"); // stripTypeScriptTypes is still flagged experimental

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const outArg = option("--out");
if (!outArg) {
  process.stderr.write("usage: node scripts/build.ts --out <file> [--entry <src file>] [--banner <first line>]\n");
  process.exit(2);
}
const out = resolve(outArg);
const ENTRY = resolve(option("--entry") ?? join(here, "../src/multiplayer/nimble-multiplayer.ts"));
const banner = option("--banner") ?? "nimble-multiplayer.js: the Nimble Fox multiplayer SDK for HTML5 games.";

type Module = { file: string; name: string; deps: string[]; body: string; exports: string[] };

const IMPORT = /^import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["'];?[ \t]*$/gm;
const REEXPORT = /^export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["'];?[ \t]*$/gm;
const LOCAL_EXPORT_LIST = /^export\s*\{([^}]*)\};?[ \t]*$/gm;
const EXPORT_DECL = /^export\s+(?:(async\s+)?function\*?|class|const|let)\s+([A-Za-z_$][\w$]*)/gm;

const modules = new Map<string, Module>();
const order: Module[] = [];

/** `a, b as c` → [["a", "a"], ["b", "c"]] (imported name, local name). */
function specifiers(list: string): [string, string][] {
  return list
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map((s) => {
      const m = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(s);
      if (!m) throw new Error(`can't bundle the specifier "${s}"`);
      return [m[1], m[2] ?? m[1]];
    });
}

function load(file: string): Module {
  const known = modules.get(file);
  if (known) return known;
  const rel = relative(here, file);
  const mod: Module = { file, name: `__m${modules.size}`, deps: [], body: "", exports: [] };
  modules.set(file, mod);
  let code = stripTypeScriptTypes(readFileSync(file, "utf8"), { mode: "strip" });
  const target = (spec: string) => {
    if (!spec.startsWith(".")) throw new Error(`${rel} imports ${spec}: the bundle has no outside modules`);
    const dep = load(resolve(dirname(file), spec));
    mod.deps.push(dep.file);
    return dep;
  };
  const destructure = (list: [string, string][], dep: Module) =>
    list.length ? `const { ${list.map(([from, to]) => (from === to ? from : `${from}: ${to}`)).join(", ")} } = ${dep.name};` : "";
  code = code.replace(IMPORT, (_, list: string, spec: string) => destructure(specifiers(list), target(spec)));
  code = code.replace(REEXPORT, (_, list: string, spec: string) => {
    const names = specifiers(list);
    // Re-exported names are bound under a private alias, so they never clash with the module's own names.
    const bound = names.map(([from, to]) => [from, `__re_${to}`] as [string, string]);
    names.forEach(([, to]) => mod.exports.push(`${to}: __re_${to}`));
    return destructure(bound, target(spec));
  });
  code = code.replace(LOCAL_EXPORT_LIST, (_, list: string) => {
    for (const [from, to] of specifiers(list)) mod.exports.push(from === to ? from : `${to}: ${from}`);
    return "";
  });
  code = code.replace(EXPORT_DECL, (match: string, _async: string | undefined, name: string) => {
    mod.exports.push(name);
    return match.replace(/^export\s+/, "");
  });
  const left = /^\s*(?:import|export)\b.*$/m.exec(code);
  if (left) throw new Error(`${rel}: can't bundle "${left[0].trim()}"`);
  mod.body = code;
  return mod;
}

function visit(mod: Module, seen = new Set<string>(), stack = new Set<string>()) {
  if (seen.has(mod.file)) return;
  if (stack.has(mod.file)) throw new Error(`import cycle through ${relative(here, mod.file)}`);
  stack.add(mod.file);
  for (const dep of mod.deps) visit(modules.get(dep)!, seen, stack);
  stack.delete(mod.file);
  seen.add(mod.file);
  order.push(mod);
}

const entry = load(ENTRY);
visit(entry);

const parts = [
  `// ${banner} Built from @nimblefox/sdk (MIT License, https://github.com/nimble-fox-ai/nimblefox-sdk). Do not edit.`,
  ...order.map((m) => `// ---- ${relative(join(here, ".."), m.file)} ----\nconst ${m.name} = (() => {\n${m.body.trim()}\nreturn { ${m.exports.join(", ")} };\n})();`),
  `export const { ${entry.exports.map((e) => e.split(":")[0]).join(", ")} } = ${entry.name};`,
];
const bundle = `${parts.join("\n\n")}\n`;
for (const [what, re] of [
  ["an import", /^\s*import\b/m],
  ["a dynamic import", /\bimport\s*\(/],
  ["require", /\brequire\s*\(/],
  ["a node: specifier", /["']node:/],
  ["process.", /\bprocess\./],
] as const)
  if (re.test(bundle)) throw new Error(`the bundle would contain ${what}`);
writeFileSync(out, bundle);
