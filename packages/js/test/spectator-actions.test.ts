// Tests: spectator actions.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { plain } from "./support/mp-vectors.ts";
import { runSaScenario } from "./support/sa-vectors.ts";

type Obj = Record<string, any>;
const read = (name: string): Obj[] => readFileSync(new URL(`../../../protocol/vectors/${name}`, import.meta.url), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const welcome = read("mp.jsonl").find((v) => v.op === "mp.welcome")!.msg;
const vectors = read("mp-spectator-actions.jsonl");
const eventNames = vectors.find((v) => v.op === "sa.events") as { room: string[]; mp: string[] };

for (const v of vectors.filter((x) => x.op === "sa.scenario")) {
  test(`${v.id}: ${v.what}`, async () => {
    const got = await runSaScenario(sdk.createNimble, v, welcome, eventNames);
    assert.deepEqual(plain(got.up), plain(v.up), `${v.id} up`);
    assert.deepEqual(plain(got.results), plain(v.results), `${v.id} results`);
    assert.deepEqual(plain(got.events), plain(v.events), `${v.id} events`);
  });
}

test("the pack's typings have the new names (mp-surface.json) and their types", () => {
  const dir = mkdtempSync(join(tmpdir(), "nf859-sa-dts-"));
  let dts: string;
  try {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/build-types.ts", import.meta.url)), "--out", join(dir, "nimble-multiplayer.d.ts")], { encoding: "utf8", timeout: 120_000 });
    assert.equal(r.status, 0, `build-types: ${r.stderr}`);
    dts = readFileSync(join(dir, "nimble-multiplayer.d.ts"), "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const surface = JSON.parse(readFileSync(new URL("../../../protocol/vectors/mp-surface.json", import.meta.url), "utf8"));
  const names = Object.entries(surface.since as Record<string, string>).filter(([, s]) => s === "spectator-actions").map(([k]) => k);
  assert.deepEqual(names.sort(), ["mp.watchRoom", "room.dropSpectator", "room.muteSpectator", "room.sendAction", "room.unmuteSpectator", "roomEvents.action"]);
  const has = (re: RegExp, what: string) => assert.ok(re.test(dts), `the typings have ${what}`);
  has(/\bwatchRoom\(code: string\): Promise<MpRoom>/, "mp.watchRoom(code: string): Promise<MpRoom>");
  has(/\bsendAction\(type: string, data: unknown\): \{\s*ok: true;?\s*\} \| \{\s*ok: false;\s*code: string;\s*retryAfterMs\?: number;?\s*\}/, "room.sendAction(type, data): {ok: true} | {ok: false; code; retryAfterMs?}");
  for (const name of ["muteSpectator", "unmuteSpectator", "dropSpectator"]) has(new RegExp(`\\b${name}\\(id: string\\): Promise<boolean>`), `room.${name}(id: string): Promise<boolean>`);
  has(/\baction: \(action: SpectatorAction\) => void/, "RoomEvents.action");
  has(/type SpectatorAction = \{\s*from: string;\s*type: string;\s*data: unknown;?\s*\}/, "SpectatorAction {from, type, data}");
  has(/spectatorActions\?: \{\s*maxBytes: number;\s*intervalMs: number;?\s*\}/, "RoomInfo.spectatorActions?: {maxBytes; intervalMs}");
  has(/\bSPECTATOR_ACTIONS\b/, "the protocol's SPECTATOR_ACTIONS, re-exported");
});
