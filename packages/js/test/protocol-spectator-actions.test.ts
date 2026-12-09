// Tests: protocol spectator actions.

import assert from "node:assert/strict";
import test from "node:test";
import * as protocol from "./support/protocol.ts";
import { MP_OPS, parseMpRequest } from "../src/protocol/control.ts";

const { ERROR_CODES, validateControl, validateManifest } = protocol;
const up = (msg: Record<string, unknown>) => validateControl({ protocol: 1, ...msg }, { direction: "up" });
const down = (msg: Record<string, unknown>) => validateControl({ protocol: 1, ...msg }, { direction: "down" });
const accepted = (v: { action: string }) => v.action === "accept";
const SID = "abcdefghijklmnop";

test("SPECTATOR_ACTIONS is exported: 256 bytes of data, one per 5,000 ms, at most 120 spectators", () => {
  assert.deepEqual((protocol as Record<string, unknown>).SPECTATOR_ACTIONS, { maxBytes: 256, intervalMs: 5000, maxSpectators: 120 });
});

test("up nf:room:spectatorAction {event, data, requestId?}: an event name like send's, any JSON data", () => {
  assert.ok(accepted(up({ type: "nf:room:spectatorAction", event: "throw", data: { kind: "banana" } })));
  assert.ok(accepted(up({ type: "nf:room:spectatorAction", event: "cheer", data: null, requestId: "a1" })));
  for (const bad of [
    { event: "", data: null },
    { event: "x".repeat(33), data: null },
    { event: "has space", data: null },
    { event: "throw" },
    { data: 1 },
  ]) {
    const v = up({ type: "nf:room:spectatorAction", ...bad });
    assert.deepEqual([v.action, (v as { code?: string }).code], ["error", "BAD_REQUEST"], JSON.stringify(bad));
  }
});

test("up nf:room:spectatorModerate {sid, op: mute | unmute | drop, requestId?}; the tag is 16 of [a-z2-7]", () => {
  for (const op of ["mute", "unmute", "drop"]) assert.ok(accepted(up({ type: "nf:room:spectatorModerate", sid: SID, op, requestId: "m1" })), op);
  for (const bad of [
    { sid: SID, op: "ban" },
    { sid: SID },
    { op: "mute" },
    { sid: "ABCDEFGHIJKLMNOP", op: "mute" },
    { sid: "abcdefghijklmno", op: "mute" },
    { sid: "abcdefghijklmnop1", op: "mute" },
    { sid: "PLAYERAAAAAAAAAAAAAA", op: "mute" },
  ]) {
    const v = up({ type: "nf:room:spectatorModerate", ...bad });
    assert.deepEqual([v.action, (v as { code?: string }).code], ["error", "BAD_REQUEST"], JSON.stringify(bad));
  }
});

test("down nf:room:spectatorAction {from: tag, event, data}: never a pid or server as from", () => {
  assert.ok(accepted(down({ type: "nf:room:spectatorAction", from: SID, event: "throw", data: { kind: "banana" } })));
  for (const from of ["PLAYERAAAAAAAAAAAAAA", "server", "", "abc"]) {
    assert.equal(down({ type: "nf:room:spectatorAction", from, event: "throw", data: null }).action, "error", from);
  }
});

test("joined's room may carry spectatorActions {maxBytes, intervalMs}, both positive integers", () => {
  const joined = (room: Record<string, unknown>) =>
    down({ type: "nf:room:joined", room: { id: "r_1", mode: "stream", region: "fra", spectator: true, ...room }, you: { pid: "PLAYERAAAAAAAAAAAAAA", seat: 16 }, players: [], serverTime: 1 });
  assert.ok(accepted(joined({ spectatorActions: { maxBytes: 256, intervalMs: 5000 } })));
  assert.ok(accepted(joined({})), "absent is fine");
  for (const bad of [{ maxBytes: 0, intervalMs: 5000 }, { maxBytes: 256 }, { maxBytes: "256", intervalMs: 5000 }, true]) {
    assert.equal(joined({ spectatorActions: bad }).action, "error", JSON.stringify(bad));
  }
});

test("spectator counts go to 120: nf:room:spectators {count} and match's watching", () => {
  assert.ok(accepted(down({ type: "nf:room:spectators", count: 120 })));
  assert.equal(down({ type: "nf:room:spectators", count: 121 }).action, "error");
  assert.ok(accepted(down({ type: "nf:room:match", phase: "started", minPlayers: 1, maxPlayers: 4, watching: 120 })));
  assert.equal(down({ type: "nf:room:match", phase: "started", minPlayers: 1, maxPlayers: 4, watching: 121 }).action, "error");
});

test("the request channel has watchRoom {code}: a room code like joinRoom's, upper-cased", () => {
  assert.ok((MP_OPS as readonly string[]).includes("watchRoom"));
  const ok = parseMpRequest({ type: "nf:mp:req", protocol: 1, id: "w1", op: "watchRoom", args: { code: "k7qf" } });
  assert.deepEqual(ok, { id: "w1", op: "watchRoom", args: { code: "K7QF" } });
  for (const args of [{}, { code: 5 }, { code: "K7QF", mode: "stream" }, { code: "no!" }]) {
    assert.deepEqual(parseMpRequest({ type: "nf:mp:req", protocol: 1, id: "w2", op: "watchRoom", args }), { id: "w2", bad: true }, JSON.stringify(args));
  }
});
