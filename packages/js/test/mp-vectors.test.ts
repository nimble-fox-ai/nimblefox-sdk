// Tests: mp vectors.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { plain, runScenario } from "./support/mp-vectors.ts";

type Obj = Record<string, any>;
const vectors: Obj[] = readFileSync(new URL("../../../protocol/vectors/mp.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const welcome = vectors.find((v) => v.op === "mp.welcome")!.msg;
const eventNames = vectors.find((v) => v.op === "mp.events") as { room: string[]; mp: string[] };
const scenarios = vectors.filter((v) => v.op === "mp.scenario");

async function check(v: Obj) {
  const got = await runScenario(sdk.createNimble, v, welcome, eventNames);
  assert.deepEqual(plain(got.up), plain(v.up), `${v.id} up`);
  assert.deepEqual(plain(got.results), plain(v.results), `${v.id} results`);
  assert.deepEqual(plain(got.events), plain(v.events), `${v.id} events`);
  if (v.room) assert.deepEqual(plain(got.room), plain(v.room), `${v.id} room`);
  if (v.loaded !== undefined) assert.equal(got.loaded, v.loaded, `${v.id} nimble-loaded`);
}

for (const since of ["sdk-2.0", "servers"]) {
  const label = since === "sdk-2.0" ? "" : " (red until is merged)";
  test(`${label}: the JS SDK meets every ${since} scenario of mp.jsonl`, async () => {
    const failures: string[] = [];
    for (const v of scenarios.filter((x) => x.since === since)) {
      try {
        await check(v);
      } catch (e) {
        failures.push(`${v.id} ${v.what}: ${(e as Error).message.split("\n").slice(0, 40).join("\n")}`);
      }
    }
    assert.deepEqual(failures, [], `${failures.length} scenarios differ:\n${failures.join("\n\n")}`);
  });
}

test("mp.jsonl's error table is the JS SDK's ERROR_CODES", () => {
  const codes = vectors.find((v) => v.op === "mp.codes")!.codes;
  assert.deepEqual(Object.fromEntries(Object.entries(sdk.ERROR_CODES).map(([k, v]) => [k, { retryable: (v as Obj).retryable }])), codes);
});

// ---------- the API-surface table (protocol/vectors/mp-surface.json) against the pack's typings ----------

const surface = JSON.parse(readFileSync(new URL("../../../protocol/vectors/mp-surface.json", import.meta.url), "utf8"));
let typings: string | undefined;
/** The pack's .d.ts, built as the pack builds it (build-types.ts; `@internal` members left out). */
function dts(): string {
  if (typings !== undefined) return typings;
  const dir = mkdtempSync(join(tmpdir(), "nf859-m64-dts-"));
  try {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/build-types.ts", import.meta.url)), "--out", join(dir, "nimble-multiplayer.d.ts")], { encoding: "utf8", timeout: 120_000 });
    assert.equal(r.status, 0, `build-types: ${r.stderr}`);
    return (typings = readFileSync(join(dir, "nimble-multiplayer.d.ts"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** A class's or type literal's members in the typings: name → whether it is a call, a getter or a field, and async. */
function members(head: RegExp): Map<string, { kind: "call" | "get" | "field"; async: boolean }> {
  const text = dts();
  const at = text.search(head);
  assert.ok(at >= 0, `${head} in the typings`);
  const lineStart = text.lastIndexOf("\n", at) + 1;
  const indent = text.slice(lineStart).match(/^ */)![0].length;
  const lines = text.slice(lineStart).split("\n").slice(1);
  const end = lines.findIndex((l) => l.startsWith(" ".repeat(indent) + "}"));
  const body = lines.slice(0, end);
  const own = " ".repeat(indent + 4);
  const out = new Map<string, { kind: "call" | "get" | "field"; async: boolean }>();
  let current: string[] = [];
  const flush = () => {
    const m = current.join("\n");
    current = [];
    let g: RegExpMatchArray | null;
    if ((g = m.match(/^\s*get (\w+)\(\)/))) out.set(g[1]!, { kind: "get", async: false });
    else if ((g = m.match(/^\s*(\w+)\??(<[^>]*>)?\(([^()]*)\):\s*(Promise<)?/s))) out.set(g[1]!, { kind: "call", async: !!g[4] });
    else if ((g = m.match(/^\s*(\w+)\??:\s*(\(?)/))) out.set(g[1]!, { kind: g[2] ? "call" : "field", async: false });
  };
  for (const line of body) {
    const t = line.trimStart();
    if (t.startsWith("/**") || t.startsWith("*") || t.startsWith("#private")) continue;
    if (line.startsWith(own) && !line.startsWith(own + " ") && !/^[})\]]/.test(t)) {
      if (current.length) flush();
      current = [line];
    } else if (current.length) current.push(line);
  }
  if (current.length) flush();
  return out;
}
const since = (key: string) => surface.since[key] ?? "sdk-2.0";

for (const slice of ["sdk-2.0", "servers"]) {
  test(`${slice === " " ? "guard" : ""}: the surface table names exactly the ${slice} JS API of the pack's typings: every call, getter and event, mapped to C# or listed as JS-only`, () => {
    const failures: string[] = [];
    const sections: [string, RegExp, boolean][] = [
      ["mp", /class MpApi\b/, false],
      ["room", /class RoomApi\b/, false],
      ["roomServer", /type RoomServer = \{/, false],
      ["mpEvents", /type MpEvents = \{/, true],
      ["roomEvents", /type RoomEvents = \{/, true],
    ];
    for (const [section, head, events] of sections) {
      const wanted = Object.keys(surface[section]).filter((name) => since(`${section}.${name}`) === slice);
      if (wanted.length === 0) continue;
      const got = members(head);
      for (const name of wanted) {
        const m = got.get(name);
        const cs: string = surface[section][name];
        if (!m) {
          failures.push(`${section}.${name} (C# ${cs}) isn't in the typings`);
          continue;
        }
        if (events) {
          if (cs !== `On${name[0]!.toUpperCase()}${name.slice(1)}`) failures.push(`${section}.${name}: C# event ${cs}, wanted On + the name`);
        } else if (m.async !== cs.endsWith("Async")) failures.push(`${section}.${name}: ${m.async ? "returns a Promise" : "returns no Promise"}, so C# ${cs} ${m.async ? "must" : "mustn't"} end in Async`);
      }
      if (slice === "sdk-2.0")
        for (const name of got.keys())
          if (!(name in surface[section]) && !(`${section}.${name}` in surface.jsOnly) && !(section === "room" && name === "server"))
            failures.push(`${section}.${name} is in the typings but not in the table (map it to C# or list it in jsOnly)`);
    }
    assert.deepEqual(failures, []);
  });
}
