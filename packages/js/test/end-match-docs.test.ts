// Tests: end match docs.

import assert from "node:assert/strict";
import test from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { PID_A, PID_B, joinedRoom } from "./support/parent.ts";

type Obj = Record<string, any>;
type Room = Awaited<ReturnType<typeof joinedRoom>>;

const results = (s: Room) => s.parent.messages("nf:room:result");
const match = async (s: Room, phase: string, extra: Obj = {}) => {
  s.parent.port.postMessage({ type: "nf:room:match", protocol: 1, phase, minPlayers: 2, maxPlayers: 4, ...extra });
  await s.run(20);
};
const result = { winner: PID_A, scores: { [PID_A]: 3, [PID_B]: 1 } };
const said = (warn: { mock: { calls: { arguments: unknown[] }[] } }) => warn.mock.calls.map((c) => c.arguments.map(String).join(" ")).join("\n");

for (const phase of ["waiting", "countdown"])
  test(`c the host's endMatch while the room is ${phase} warns once on the console, naming endMatch and room.start(), and posts nothing; a frame loop's repeats add no warning`, async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const s = await joinedRoom(sdk.createNimble);
    const errors: string[] = [];
    s.nimble.room.on("error", (e: { code: string }) => errors.push(e.code));
    assert.equal(s.nimble.room.isHost, true, "this player hosts");
    await match(s, "waiting");
    if (phase === "countdown") await match(s, "countdown", { startsAt: s.clock.now() + 3_000 });
    let returned: unknown = "not called";
    assert.doesNotThrow(() => { returned = (s.nimble.room as Obj).endMatch(result); });
    assert.equal(returned, undefined, "endMatch returns nothing, as before");
    await s.run(20);
    assert.equal(results(s).length, 0, "no nf:room:result goes to the room");
    assert.equal(warn.mock.callCount(), 1, `one warning: ${said(warn)}`);
    assert.match(said(warn), /room\.endMatch/, "it names the call");
    assert.match(said(warn), /room\.start\(\)/, "and how a match starts");
    assert.match(said(warn), /\b(not started|hasn't started|has not started|no match)\b/i, "and that no match is on");
    for (let i = 0; i < 5; i++) (s.nimble.room as Obj).endMatch(result);
    await s.run(20);
    assert.equal(warn.mock.callCount(), 1, "the same waiting room warns once");
    assert.equal(results(s).length, 0);
    assert.deepEqual(errors, [], "no room error: the SDK kept it from the room");
    assert.deepEqual(s.parent.problems, []);
  });

test("c once the match starts, the host's endMatch posts its result with no warning; after Match over and a new waiting room (an auto mode's next round), a call warns again", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const s = await joinedRoom(sdk.createNimble);
  await match(s, "waiting");
  (s.nimble.room as Obj).endMatch(result);
  await s.run(20);
  assert.equal(warn.mock.callCount(), 1, `the waiting room's warning: ${said(warn)}`);
  await match(s, "countdown", { startsAt: s.clock.now() + 3_000 });
  await s.run(3_000);
  await match(s, "started");
  warn.mock.resetCalls();
  (s.nimble.room as Obj).endMatch(result);
  await s.run(20);
  assert.equal(results(s).length, 1, "the started match's result is posted");
  assert.equal(warn.mock.callCount(), 0, `no warning in a started match: ${said(warn)}`);
  await match(s, "over", { results: [{ pid: PID_A, rank: 1, score: 3 }, { pid: PID_B, rank: 2, score: 1 }] });
  await match(s, "waiting");
  warn.mock.resetCalls();
  (s.nimble.room as Obj).endMatch(result);
  await s.run(20);
  assert.equal(results(s).length, 1, "nothing more posted while it waits");
  assert.equal(warn.mock.callCount(), 1, `the next waiting room warns again: ${said(warn)}`);
  assert.match(said(warn), /room\.endMatch/);
  assert.deepEqual(s.parent.problems, []);
});
