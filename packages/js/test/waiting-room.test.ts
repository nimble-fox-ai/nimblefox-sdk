// Tests: waiting room.

import assert from "node:assert/strict";
import test from "node:test";
import { Emitter } from "../src/multiplayer/emitter.ts";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { expandMessage, readVectors } from "./support/vectors.ts";
import { PID_A, PID_B, PID_C, card, joinedRoom } from "./support/parent.ts";

type Obj = Record<string, any>;

/** Records every event any SDK emitter raises (name and args) until `stop`. */
function watchEmits(): { raised: Array<{ name: string; args: unknown[] }>; stop(): void } {
  const raised: Array<{ name: string; args: unknown[] }> = [];
  const original = Emitter.prototype.emit;
  Emitter.prototype.emit = function (this: Emitter, name: string, ...args: unknown[]) {
    raised.push({ name, args });
    return original.call(this, name, ...args);
  };
  return { raised, stop: () => void (Emitter.prototype.emit = original) };
}

const isPlayer = (x: unknown): x is Obj => typeof x === "object" && x !== null && "id" in x && "seat" in x && "isMe" in x;

function assertNoWaitingRoomFields(players: unknown[], what: string): void {
  for (const p of players.filter(isPlayer)) {
    assert.ok(!("ready" in p), `${what}: a game's Player has no ready`);
    assert.ok(!("rttMs" in p), `${what}: a game's Player has no rttMs`);
  }
}

async function room() {
  const s = await joinedRoom(sdk.createNimble);
  const post = async (msg: Obj) => {
    s.parent.port.postMessage({ protocol: 1, ...msg });
    await s.run(20);
  };
  return { s, post };
}

test("a card update that changes only ready or rttMs raises nothing and isn't dropped; a name change raises exactly one update", async (t) => {
  const { s, post } = await room();
  const w = watchEmits();
  t.after(w.stop);
  const updates: Obj[] = [];
  s.nimble.room.on("update", (p: Obj) => updates.push(p));
  const dropped = s.nimble.debug.dropped;

  await post({ type: "nf:room:player", event: "update", player: card(PID_B, 1, { ready: true }) });
  await post({ type: "nf:room:player", event: "update", player: card(PID_B, 1, { ready: true, rttMs: 38 }) });
  await post({ type: "nf:room:player", event: "update", player: card(PID_B, 1, { ready: false, rttMs: 120 }) });
  await post({ type: "nf:room:player", event: "update", player: card(PID_A, 0, { you: true, ready: true, rttMs: 41 }) });
  assert.deepEqual(w.raised.map((e) => e.name), [], "ready and rttMs changes are the overlay's: no event for the game");
  assert.equal(s.nimble.debug.dropped, dropped, "and not counted as dropped (they are valid messages)");

  await post({ type: "nf:room:player", event: "update", player: card(PID_B, 1, { name: "Bobby", ready: true, rttMs: 44 }) });
  assert.deepEqual(w.raised.map((e) => e.name), ["update"], "a name change (with ready and rttMs changing too) is one update");
  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.name, "Bobby");
  assert.equal(updates[0]!.id, PID_B);
  await post({ type: "nf:room:player", event: "update", player: card(PID_B, 1, { name: "Bobby", color: 9 }) });
  assert.deepEqual(w.raised.map((e) => e.name), ["update", "update"], "a colour change is one more");
  await post({ type: "nf:room:player", event: "update", player: card(PID_B, 1, { name: "Bobby", color: 9, rttMs: 300 }) });
  assert.equal(w.raised.length, 2, "then rttMs alone again: nothing");

  await post({ type: "nf:room:player", event: "join", player: card(PID_C, 2, { ready: false, rttMs: 75 }) });
  assert.deepEqual(w.raised.map((e) => e.name), ["update", "update", "join"], "a join still raises join");
  assert.equal(s.nimble.debug.dropped, dropped);
  assertNoWaitingRoomFields(w.raised.flatMap((e) => e.args), "raised players");
  assertNoWaitingRoomFields(s.nimble.room.players, "room.players");
});

// room.on("match") raises the match's started and over; the waiting room's own
// phases (waiting, countdown) and the ready check still raise nothing.
test("(1)): games see only a match's start of nf:room:match, and no down nf:room:readyCheck; they aren't dropped", async (t) => {
  const { s, post } = await room();
  const w = watchEmits();
  t.after(w.stop);
  const dropped = s.nimble.debug.dropped;
  const base = s.clock.now() + 50_000;
  await post({ type: "nf:room:match", phase: "waiting", minPlayers: 2, maxPlayers: 4 });
  await post({ type: "nf:room:readyCheck", from: PID_A, endsAt: base + 10_000 });
  await post({ type: "nf:room:match", phase: "countdown", startsAt: base + 3_000, minPlayers: 2, maxPlayers: 4 });
  await post({ type: "nf:room:match", phase: "waiting", minPlayers: 2, maxPlayers: 4 });
  await post({ type: "nf:room:match", phase: "countdown", startsAt: base + 9_000, minPlayers: 2, maxPlayers: 4 });
  await s.run(12_000);
  assert.deepEqual(w.raised.map((e) => e.name), [], "no event for the waiting room's phases or ready check, nor when startsAt or endsAt passes");
  await post({ type: "nf:room:match", phase: "started", minPlayers: 2, maxPlayers: 4 });
  assert.deepEqual(w.raised.map((e) => [e.name, ...e.args]), [["match", { phase: "started" }]], "the start is match event");
  assert.equal(s.nimble.debug.dropped, dropped);
});

test("accepted down vectors raise no waiting-room event and no Player with ready or rttMs", async () => {
  const downs = readVectors("bridge.jsonl").filter((v) => v.slice === "waiting-room" && v.op === "control" && v.dir === "down" && v.expect.action === "accept");
  assert.ok(downs.length >= 20, `${downs.length} accepted down vectors`);
  const failures: string[] = [];
  for (const v of downs) {
    const s = await joinedRoom(sdk.createNimble);
    const w = watchEmits();
    try {
      s.parent.port.postMessage(expandMessage(v.msg));
      await s.run(20);
    } finally {
      w.stop();
    }
    const names = w.raised.map((e) => e.name);
    if (v.msg.type === "nf:room:match" || v.msg.type === "nf:room:readyCheck") {
      // A match's started or over raises one match event, nothing else.
      const allowed = v.msg.type === "nf:room:match" && (v.msg.phase === "started" || v.msg.phase === "over") ? ["match"] : [];
      if (names.join(",") !== allowed.join(",")) failures.push(`${v.id} ${v.note}: raised ${names.join(",") || "nothing"}`);
    }
    // A card for a player the game already has, differing only in ready/rttMs, raises nothing; other cards may raise
    // join/update/leave, but the Player never carries the new fields.
    for (const p of [...w.raised.flatMap((e) => e.args), ...s.nimble.room.players].filter(isPlayer))
      if ("ready" in p || "rttMs" in p) failures.push(`${v.id} ${v.note}: a Player with ${"ready" in p ? "ready" : "rttMs"}`);
  }
  assert.deepEqual(failures, []);
});

test("the slice refusals through the receive path raise nothing and are counted", async () => {
  const downs = readVectors("bridge.jsonl").filter((v) => v.slice === "match-start" && v.op === "control" && v.dir === "down");
  assert.equal(downs.length, 7);
  const failures: string[] = [];
  for (const v of downs) {
    const s = await joinedRoom(sdk.createNimble);
    const before = s.events.length;
    const dropped = s.nimble.debug.dropped;
    s.parent.port.postMessage(expandMessage(v.msg));
    await s.run(20);
    const raised = s.events.slice(before).map((e) => e.name);
    if (raised.length) failures.push(`${v.id} ${v.note}: raised ${raised.join(",")}`);
    if (s.nimble.debug.dropped !== dropped + 1) failures.push(`${v.id} ${v.note}: debug.dropped ${dropped} -> ${s.nimble.debug.dropped}`);
  }
  assert.deepEqual(failures, []);
});
