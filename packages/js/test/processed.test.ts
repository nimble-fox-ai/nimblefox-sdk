// Tests: processed.

import assert from "node:assert/strict";
import test from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { Emitter } from "../src/multiplayer/emitter.ts";
import { PID_B, joinedRoom } from "./support/parent.ts";

const record = (s: Awaited<ReturnType<typeof joinedRoom>>) => s.parent.global.__nimbleMultiplayerProcessed as { state: number; events: number } | undefined;

// Tests-amended (before green): the harness (test-support/parent.ts) listens to every room event, so here each event
// counts; an event no listener takes is the Emitter's `listens` below, and the CLI's deaf-host case end to end.
test("the processed record counts the state applied and the events raised to a listener", async () => {
  const s = await joinedRoom(sdk.createNimble);
  const start = { ...record(s)! };
  assert.equal(typeof start.state, "number");
  assert.equal(typeof start.events, "number");
  s.parent.port.postMessage({ type: "nf:room:state", protocol: 1, scope: "player", pid: PID_B, patch: { x: 1 } });
  s.parent.port.postMessage({ type: "nf:room:state", protocol: 1, scope: "shared", from: PID_B, patch: { table: 1 }, revs: { table: 1 } });
  s.parent.port.postMessage({ type: "nf:room:message", protocol: 1, from: PID_B, event: "pos", data: { x: 1 } });
  await s.run(50);
  assert.deepEqual({ state: record(s)!.state - start.state, events: record(s)!.events - start.events }, { state: 2, events: 1 });
});

test("an event counts only with a listener: Emitter.listens", () => {
  const emitter = new Emitter();
  assert.equal(emitter.listens("event"), false);
  const off = emitter.on("event", () => {});
  assert.equal(emitter.listens("event"), true);
  off();
  assert.equal(emitter.listens("event"), false);
});
