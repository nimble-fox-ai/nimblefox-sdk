// Test support: bundle.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SDK_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");

export type Built = { file: string; source: string; module: Record<string, any>; dispose(): void };

export async function buildBundle(): Promise<Built> {
  const dir = mkdtempSync(join(tmpdir(), "nf-mp-sdk-js-"));
  const file = join(dir, "nimble-multiplayer.js");
  try {
    const r = spawnSync(process.execPath, [join(SDK_DIR, "scripts", "build.ts"), "--out", file], { encoding: "utf8", timeout: 120_000 });
    if (r.status !== 0) throw new Error(`build.ts --out failed (status ${r.status}): ${(r.stderr || r.stdout || String(r.error)).slice(0, 800)}`);
    const source = readFileSync(file, "utf8");
    const module = await import(pathToFileURL(file).href);
    return { file, source, module, dispose: () => rmSync(dir, { recursive: true, force: true }) };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
