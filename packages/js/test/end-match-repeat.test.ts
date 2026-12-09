// Tests: end match repeat.

import assert from "node:assert/strict";
import test from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { PID_A, PID_B, joinedMessage, joinedRoom } from "./support/parent.ts";

type Obj = Record<string, any>;
type Room = Awaited<ReturnType<typeof joinedRoom>>;

const results = (s: Room) => s.parent.messages("nf:room:result");
const match = async (s: Room, phase: string, extra: Obj = {}) => {
  s.parent.port.postMessage({ type: "nf:room:match", protocol: 1, phase, minPlayers: 2, maxPlayers: 4, ...extra });
  await s.run(20);
};
const refuse = async (s: Room, code: string, retryable: boolean, extra: Obj = {}) => {
  s.parent.port.postMessage({ type: "nf:room:error", protocol: 1, code, retryable, ...extra });
  await s.run(20);
};

test("a result the room refuses (RATE_LIMITED, then HOST_ONLY) doesn't use up the match: the game's retry is posted", async () => {
  const s = await joinedRoom(sdk.createNimble);
  const errors: string[] = [];
  s.nimble.room.on("error", (e: { code: string }) => errors.push(e.code));
  await match(s, "started");
  const result = { winner: PID_A, scores: { [PID_A]: 3, [PID_B]: 1 } };
  (s.nimble.room as Obj).endMatch(result);
  await s.run(20);
  await refuse(s, "RATE_LIMITED", true, { retryAfterMs: 500 });
  await s.run(600);
  (s.nimble.room as Obj).endMatch(result);
  await s.run(20);
  await refuse(s, "HOST_ONLY", false);
  (s.nimble.room as Obj).endMatch(result);
  await s.run(20);
  assert.deepEqual(errors, ["RATE_LIMITED", "HOST_ONLY"], "the game hears each refusal");
  assert.equal(results(s).length, 3, "each retry is posted");
  assert.deepEqual(s.parent.problems, []);
});

test("a winner who isn't in the room is ignored with a console warning naming it; the scores still count", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const s = await joinedRoom(sdk.createNimble);
  (s.nimble.room as Obj).endMatch({ winner: "ZZZZZZZZZZZZZZZZZZZZ", scores: { [PID_A]: 1, [PID_B]: 4 } });
  await s.run(20);
  assert.deepEqual(results(s).map((m) => m.standings), [[{ pid: PID_B, rank: 1, score: 4 }, { pid: PID_A, rank: 2, score: 1 }]], "ranked by the scores alone");
  const said = warn.mock.calls.map((c) => c.arguments.map(String).join(" ")).join("\n");
  assert.match(said, /endMatch/, "the warning names the call");
  assert.match(said, /ZZZZZZZZZZZZZZZZZZZZ/, "and the winner it ignored");

  // A known winner says nothing.
  warn.mock.resetCalls();
  (s.nimble.room as Obj).endMatch({ winner: PID_A });
  await s.run(20);
  assert.equal(warn.mock.callCount(), 0);
  assert.deepEqual(s.parent.problems, []);
});

test("room.on(\"match\") is raised for the room's started and over: {phase: \"started\"}, then {phase: \"over\", standings}; Play again's next match raises started again; waiting and countdown raise nothing", async () => {
  const s = await joinedRoom(sdk.createNimble);
  const seen: unknown[] = [];
  (s.nimble.room as Obj).on("match", (m: unknown) => seen.push(m));
  await match(s, "waiting");
  await match(s, "countdown", { startsAt: s.clock.now() + 53_000 });
  await s.run(3_000);
  assert.deepEqual(seen, [], "nothing before the match starts");
  await match(s, "started");
  assert.deepEqual(seen, [{ phase: "started" }]);
  (s.nimble.room as Obj).endMatch({ winner: PID_A, scores: { [PID_A]: 3, [PID_B]: 1 } });
  await s.run(20);
  assert.equal(seen.length, 1, "posting the result raises nothing: the room's over does");
  const standings = [{ pid: PID_A, rank: 1, score: 3 }, { pid: PID_B, rank: 2, score: 1 }];
  await match(s, "over", { results: standings });
  assert.deepEqual(seen.at(-1), { phase: "over", standings });
  // Play again: countdown, then started.
  await match(s, "countdown", { startsAt: s.clock.now() + 53_000 });
  await s.run(3_000);
  await match(s, "started");
  // An over with no results (the game sent no winner or score): no standings field.
  await match(s, "over");
  assert.deepEqual(seen, [{ phase: "started" }, { phase: "over", standings }, { phase: "started" }, { phase: "over" }]);
  assert.deepEqual(s.parent.problems, []);
});

test("a guest's game gets the match events too, from the room, not from its own call", async (t) => {
  t.mock.method(console, "warn", () => {});
  const s = await joinedRoom(sdk.createNimble, { you: { pid: PID_B, slot: 1, name: "Bo" }, joined: { you: PID_B } });
  const seen: unknown[] = [];
  (s.nimble.room as Obj).on("match", (m: unknown) => seen.push(m));
  await match(s, "started");
  (s.nimble.room as Obj).endMatch({ winner: PID_B });
  await s.run(20);
  await match(s, "over", { results: [{ pid: PID_A, rank: 1 }, { pid: PID_B, rank: 2 }] });
  assert.deepEqual(seen, [{ phase: "started" }, { phase: "over", standings: [{ pid: PID_A, rank: 1 }, { pid: PID_B, rank: 2 }] }]);
});

// the relay re-sends the current match after every joined (relay.ts #afterJoined), and the
// bridge's resync re-posts it; a game must not hear a second start (or a second over) for one match.
const reconnect = async (s: Room) => {
  s.parent.send({ type: "nf:room:status", state: "reconnecting", detail: { attempt: 1, deadlineMs: 120_000 } });
  await s.run(20);
  s.parent.send(joinedMessage());
  await s.run(20);
};

test("a reconnect mid-match raises no second started, nor a second over after Match over; Play again's real next start still raises", async () => {
  const s = await joinedRoom(sdk.createNimble);
  const seen: unknown[] = [];
  const connection: unknown[] = [];
  (s.nimble.room as Obj).on("match", (m: unknown) => seen.push(m));
  s.nimble.room.on("connection", (c: unknown) => connection.push(c));
  await match(s, "started");
  await reconnect(s);
  await match(s, "started");
  assert.deepEqual(connection, ["reconnecting", "resumed"], "the game rejoined");
  assert.deepEqual(seen, [{ phase: "started" }], "the relay's repeat of started after joined raises nothing");

  const standings = [{ pid: PID_A, rank: 1, score: 3 }, { pid: PID_B, rank: 2, score: 1 }];
  await match(s, "over", { results: standings });
  await reconnect(s);
  await match(s, "over", { results: standings });
  assert.deepEqual(seen, [{ phase: "started" }, { phase: "over", standings }], "nor the repeat of over");

  await match(s, "countdown", { startsAt: s.clock.now() + 53_000 });
  await s.run(3_000);
  await match(s, "started");
  assert.deepEqual(seen, [{ phase: "started" }, { phase: "over", standings }, { phase: "started" }], "Play again's next match starts");
  assert.deepEqual(s.parent.problems, []);
});

test("once the room says the match is over, endMatch posts nothing and warns, until the next match starts", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const s = await joinedRoom(sdk.createNimble);
  await match(s, "started");
  (s.nimble.room as Obj).endMatch({ winner: PID_A });
  await s.run(20);
  await match(s, "over", { results: [{ pid: PID_A, rank: 1 }, { pid: PID_B, rank: 2 }] });
  for (let frame = 0; frame < 120; frame++) (s.nimble.room as Obj).endMatch({ winner: PID_A }); // a game calling it every frame
  await s.run(20);
  assert.equal(results(s).length, 1, "nothing more is posted while the match is over");
  assert.match(warn.mock.calls.map((c) => c.arguments.map(String).join(" ")).join("\n"), /endMatch[\s\S]*over/, "the warning says why");
  await match(s, "countdown", { startsAt: s.clock.now() + 53_000 });
  await s.run(3_000);
  await match(s, "started");
  (s.nimble.room as Obj).endMatch({ winner: PID_B });
  await s.run(20);
  assert.equal(results(s).length, 2, "the next match may end");
  assert.deepEqual(s.parent.problems, []);
});
