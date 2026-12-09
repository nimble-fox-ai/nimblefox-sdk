// Tests: end match.

import assert from "node:assert/strict";
import test from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { PID_A, PID_B, PID_C, card, joinedRoom, setup } from "./support/parent.ts";

type Obj = Record<string, any>;

const three = [card(PID_A, 0, { you: true }), card(PID_B, 1), card(PID_C, 2)];
const results = (s: Awaited<ReturnType<typeof joinedRoom>>) => s.parent.messages("nf:room:result");
/** The call, after checking it exists: a missing one fails here, never as a TypeError a test expects. */
const endMatch = (s: Awaited<ReturnType<typeof joinedRoom>>, result?: unknown) => {
  assert.equal(typeof (s.nimble.room as Obj).endMatch, "function", "room.endMatch exists");
  return (s.nimble.room as Obj).endMatch(result);
};
/** The room's match messages, as the parent forwards them (games never see them). */
const match = async (s: Awaited<ReturnType<typeof joinedRoom>>, phase: string, extra: Obj = {}) => {
  s.parent.port.postMessage({ type: "nf:room:match", protocol: 1, phase, minPlayers: 2, maxPlayers: 4, ...extra });
  await s.run(20);
};

test("room.endMatch is a function on the room, of createNimble's and of the default export", () => {
  assert.equal(typeof (sdk.createNimble().room as Obj).endMatch, "function", "createNimble().room.endMatch");
  assert.equal(typeof (sdk.room as Obj).endMatch, "function", "the module's room.endMatch");
});

test("the host's endMatch({winner, scores}) posts one nf:room:result on the port: the winner first, then by score", async () => {
  const s = await joinedRoom(sdk.createNimble);
  assert.equal(s.nimble.room.isHost, true);
  const before = s.parent.received.length;
  endMatch(s, { winner: PID_A, scores: { [PID_A]: 3, [PID_B]: 1 } });
  await s.run(20);
  const sent = results(s);
  assert.equal(sent.length, 1, "one nf:room:result");
  assert.deepEqual(sent[0]!.standings, [{ pid: PID_A, rank: 1, score: 3 }, { pid: PID_B, rank: 2, score: 1 }]);
  assert.deepEqual(s.parent.received.slice(before).map((r) => r.msg.type), ["nf:room:result"], "nothing else: no new message type");
  assert.deepEqual(s.parent.problems, [], "validateControl accepts it as an up message");
  assert.equal(s.net.sockets.length, 0, "on the bridge port, never a socket of its own");
});

test("the standings: every player in seat order of rank; equal scores share a rank; a winner outranks scores; no score field without one", async () => {
  const cases: { result: Obj | undefined; standings: Obj[]; what: string }[] = [
    {
      what: "scores only: higher first; a tie shares the rank and the next rank skips (1, 1, 3)",
      result: { scores: { [PID_A]: 2, [PID_B]: 5, [PID_C]: 5 } },
      standings: [{ pid: PID_B, rank: 1, score: 5 }, { pid: PID_C, rank: 1, score: 5 }, { pid: PID_A, rank: 3, score: 2 }],
    },
    {
      what: "a winner only: the winner 1, everyone else 2, no scores",
      result: { winner: PID_B },
      standings: [{ pid: PID_B, rank: 1 }, { pid: PID_A, rank: 2 }, { pid: PID_C, rank: 2 }],
    },
    {
      what: "the winner is first even with a lower score; the others by score",
      result: { winner: PID_C, scores: { [PID_A]: 9, [PID_B]: 4, [PID_C]: 1 } },
      standings: [{ pid: PID_C, rank: 1, score: 1 }, { pid: PID_A, rank: 2, score: 9 }, { pid: PID_B, rank: 3, score: 4 }],
    },
    {
      what: "a player with no score comes after those with one, and has no score field",
      result: { scores: { [PID_C]: 0, [PID_A]: -2.5 } },
      standings: [{ pid: PID_C, rank: 1, score: 0 }, { pid: PID_A, rank: 2, score: -2.5 }, { pid: PID_B, rank: 3 }],
    },
    {
      what: "a score for someone not in the room is left out",
      result: { scores: { [PID_A]: 1, [PID_B]: 2, [PID_C]: 3, ZZZZZZZZZZZZZZZZZZZZ: 99 } },
      standings: [{ pid: PID_C, rank: 1, score: 3 }, { pid: PID_B, rank: 2, score: 2 }, { pid: PID_A, rank: 3, score: 1 }],
    },
    { what: "nothing: the match ends with no results", result: undefined, standings: [] },
    { what: "an empty result: the same", result: {}, standings: [] },
  ];
  const failures: string[] = [];
  for (const c of cases) {
    const s = await joinedRoom(sdk.createNimble, { joined: { players: three } });
    try {
      endMatch(s, c.result);
    } catch (error) {
      failures.push(`${c.what}: threw ${(error as Error).message}`);
      continue;
    }
    await s.run(20);
    const sent = results(s);
    if (sent.length !== 1) failures.push(`${c.what}: ${sent.length} nf:room:result`);
    else {
      try {
        assert.deepEqual(sent[0]!.standings, c.standings);
      } catch {
        failures.push(`${c.what}: ${JSON.stringify(sent[0]!.standings)}`);
      }
    }
    if (s.parent.problems.length) failures.push(`${c.what}: ${s.parent.problems.join("; ")}`);
  }
  assert.deepEqual(failures, []);
});

test("a guest's call is ignored with a console warning: nothing is posted", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const s = await joinedRoom(sdk.createNimble, { you: { pid: PID_B, slot: 1, name: "Bo" }, joined: { you: PID_B } });
  assert.equal(s.nimble.room.isHost, false);
  assert.doesNotThrow(() => endMatch(s, { winner: PID_B, scores: { [PID_B]: 3, [PID_A]: 0 } }));
  await s.run(20);
  assert.equal(results(s).length, 0, "only the host's call counts");
  assert.ok(warn.mock.callCount() >= 1, "console.warn says why");
  const said = warn.mock.calls.map((c) => c.arguments.map(String).join(" ")).join("\n");
  assert.match(said, /endMatch/, "the warning names the call");
  assert.match(said, /host/i, "and says only the host's counts");
  assert.deepEqual(s.parent.problems, []);
});

test("a guest who becomes the host may end the match", async (t) => {
  t.mock.method(console, "warn", () => {});
  const s = await joinedRoom(sdk.createNimble, { you: { pid: PID_B, slot: 1, name: "Bo" }, joined: { you: PID_B } });
  endMatch(s, { winner: PID_B });
  await s.run(20);
  assert.equal(results(s).length, 0);
  s.parent.port.postMessage({ type: "nf:room:host", protocol: 1, pid: PID_B });
  await s.run(20);
  assert.equal(s.nimble.room.isHost, true);
  endMatch(s, { winner: PID_B });
  await s.run(20);
  assert.deepEqual(results(s).map((m) => m.standings), [[{ pid: PID_B, rank: 1 }, { pid: PID_A, rank: 2 }]], "the guest's earlier, ignored call doesn't use up the match");
});

test("a second call in the same match is posted too; the room refuses it and the game gets its error; the next match (Play again) may end again", async () => {
  const s = await joinedRoom(sdk.createNimble);
  const errors: string[] = [];
  s.nimble.room.on("error", (e: { code: string }) => errors.push(e.code));
  await match(s, "started");
  endMatch(s, { winner: PID_A, scores: { [PID_A]: 3, [PID_B]: 1 } });
  endMatch(s, { winner: PID_B, scores: { [PID_A]: 3, [PID_B]: 4 } });
  await s.run(20);
  assert.deepEqual(results(s).map((m) => m.standings[0].pid), [PID_A, PID_B], "the SDK keeps no once-per-match rule of its own: both calls are posted, in order");
  // The room took the first and ended the match; it refuses the second, and the game hears it.
  s.parent.port.postMessage({ type: "nf:room:error", protocol: 1, code: "NOT_ALLOWED", retryable: false });
  await match(s, "over", { results: [{ pid: PID_A, rank: 1, score: 3 }, { pid: PID_B, rank: 2, score: 1 }] });
  assert.deepEqual(errors, ["NOT_ALLOWED"], "the room's refusal reaches the game as an error");

  // Then the host's Play again starts the next match (countdown, then started), which may end again.
  await match(s, "countdown", { startsAt: s.clock.now() + 53_000 });
  await s.run(3_000);
  await match(s, "started");
  endMatch(s, { winner: PID_B, scores: { [PID_B]: 7 } });
  await s.run(20);
  assert.deepEqual(results(s).map((m) => m.standings).at(-1), [{ pid: PID_B, rank: 1, score: 7 }, { pid: PID_A, rank: 2 }], "the next match's call is posted");
  assert.deepEqual(s.parent.problems, []);
});

test("before the room is joined (or playing alone) the call posts nothing and doesn't throw", async (t) => {
  t.mock.method(console, "warn", () => {});
  const s = await setup(sdk.createNimble);
  s.nimble.room.connect({ mode: "duel" });
  await s.run(50);
  assert.doesNotThrow(() => endMatch(s, { winner: PID_A }));
  await s.run(20);
  assert.equal(s.parent.messages("nf:room:result").length, 0);

  const alone = await setup(sdk.createNimble, { noBridge: true });
  alone.nimble.room.connect({});
  await alone.run(50);
  assert.ok(alone.named("solo").length >= 1, "no bridge: solo");
  assert.doesNotThrow(() => endMatch(alone, { scores: { me: 1 } }));
});

test("a result that isn't one throws a TypeError and posts nothing", async () => {
  const s = await joinedRoom(sdk.createNimble);
  for (const bad of [{ winner: 3 }, { scores: { [PID_A]: Number.NaN } }, { scores: { [PID_A]: Infinity } }, { scores: { [PID_A]: "3" } }, { scores: [3, 1] }, "A wins", 7]) {
    assert.throws(() => endMatch(s, bad), TypeError, JSON.stringify(bad));
  }
  await s.run(20);
  assert.equal(results(s).length, 0, "nothing posted");
  endMatch(s, { winner: PID_A });
  await s.run(20);
  assert.equal(results(s).length, 1, "the refused calls don't use up the match");
});
