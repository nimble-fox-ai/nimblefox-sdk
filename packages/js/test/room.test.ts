// Tests: room.

import assert from "node:assert/strict";
import test from "node:test";
import { createNimble, NimbleError } from "../src/multiplayer/nimble-multiplayer.ts";
import { readVectors } from "./support/vectors.ts";
import { FakeClock } from "./support/clock.ts";
import { card, joinedMessage, joinedRoom, PID_A, PID_B, PID_C, setup, type Setup } from "./support/parent.ts";

const ROOM_PROBLEMS = (s: Setup) => [...s.parent.problems, ...s.net.problems];

/** Joins a room in direct mode: welcome says direct, status connecting, ticket, socket, joined on the socket. */
async function directRoom(opts: { random?: () => number } = {}) {
  const s = await setup(createNimble, { transport: "direct", random: opts.random });
  s.nimble.room.connect({ mode: "duel" });
  await s.run(50);
  s.parent.send({ type: "nf:room:status", state: "connecting" });
  await s.run(100);
  return s;
}

const named = (s: Setup, name: string) => s.named(name).map((a) => a[0]);

// ---- connecting over the bridge ------------------------------------------------------------------------------------

test("bridge: connect() sends nf:room:init with sdk js/<version> first, then nf:room:lobby with the mode after welcome", async () => {
  const s = await setup(createNimble);
  assert.equal(s.parent.received.length, 0, "nothing before connect()");
  s.nimble.room.connect({ mode: "duel" });
  await s.run(50);
  const [init, lobby] = s.parent.messages();
  assert.equal(init.type, "nf:room:init");
  assert.equal(init.protocol, 1);
  assert.match(init.sdk, /^js\/\d+\.\d+\.\d+$/);
  assert.equal(lobby.type, "nf:room:lobby");
  assert.equal(lobby.mode, "duel");
  assert.deepEqual(named(s, "connection"), ["connecting"]);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

test("(SDK part): nf:room:init carries the nonce __nfRoom.ready resolved with the port", async () => {
  const s = await setup(createNimble);
  s.nimble.room.connect({ mode: "duel" });
  await s.run(50);
  const [init] = s.parent.messages();
  assert.equal(init.type, "nf:room:init");
  assert.match(s.parent.nonce, /^[0-9a-f]{32}$/);
  assert.equal(init.nonce, s.parent.nonce, "the first message on the port echoes the roomScript's nonce");
  assert.equal(s.parent.messages("nf:room:init").length, 1);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

test("(SDK part): a social call that starts the bridge also echoes the nonce in nf:room:init", async () => {
  const s = await setup(createNimble);
  void s.nimble.social.getCounter("water").catch(() => {});
  await s.run(50);
  assert.deepEqual(s.parent.messages().map((m) => [m.type, m.nonce]).slice(0, 1), [["nf:room:init", s.parent.nonce]]);
});

test("in bridge mode the SDK adds no window message listener and posts nothing on window, for a whole session", async () => {
  const s = await joinedRoom(createNimble);
  s.nimble.room.setShared("a", 1);
  s.nimble.room.send("hit", { n: 1 });
  s.nimble.social.showLeaderboard("best");
  await s.run(3000);
  assert.deepEqual(s.parent.added, []);
  assert.equal(s.net.sockets.length, 0, "bridge mode opens no socket");
  assert.equal(s.parent.tickets.length, 0, "and asks for no ticket");
});

test("joined: ready once with room.info; me, players in seat order, isHost; connection connected", async () => {
  const players = [card(PID_B, 1), card(PID_A, 0, { you: true }), card(PID_C, 2, { guest: true })];
  const s = await joinedRoom(createNimble, { joined: { players, hostPid: PID_B } });
  const room = s.nimble.room;
  assert.equal(s.named("ready").length, 1);
  const info = s.named("ready")[0][0] as any;
  assert.deepEqual({ roomId: info.roomId, modeId: info.modeId, region: info.region, rejoined: info.rejoined }, { roomId: "room1", modeId: "duel", region: "ams", rejoined: false });
  assert.equal(room.me.id, PID_A);
  assert.equal(room.me.isMe, true);
  assert.equal(room.me.seat, 0);
  assert.equal(room.isHost, false);
  assert.deepEqual(room.players.map((p: any) => [p.id, p.seat, p.isHost, p.guest]), [[PID_A, 0, false, false], [PID_B, 1, true, false], [PID_C, 2, false, true]]);
  assert.deepEqual(named(s, "connection"), ["connecting", "connected"]);
});

test("players: nf:room:player join/leave and nf:room:host keep room.players and raise join, leave and host", async () => {
  const s = await joinedRoom(createNimble);
  s.parent.send({ type: "nf:room:player", event: "join", player: card(PID_C, 2) });
  await s.run(20);
  assert.deepEqual(s.nimble.room.players.map((p: any) => p.id), [PID_A, PID_B, PID_C]);
  assert.equal((named(s, "join")[0] as any).id, PID_C);
  s.parent.send({ type: "nf:room:player", event: "leave", player: card(PID_B, 1), reason: "disconnected" });
  s.parent.send({ type: "nf:room:host", pid: PID_C });
  await s.run(20);
  assert.deepEqual(s.nimble.room.players.map((p: any) => p.id), [PID_A, PID_C]);
  const [left, reason] = s.named("leave")[0] as any[];
  assert.deepEqual([left.id, reason], [PID_B, "disconnected"]);
  assert.equal((named(s, "host")[0] as any).id, PID_C);
  assert.equal(s.nimble.room.players.find((p: any) => p.id === PID_C).isHost, true);
  assert.equal(s.nimble.room.isHost, false);
});

// ---- shared and per-player state (relay vocabulary) -----------------------------------------------------

test("setShared sends a hostOnly shared patch; getShared changes only when the room's state arrives, with its revision", async () => {
  const s = await joinedRoom(createNimble);
  const room = s.nimble.room;
  room.setShared("score", 3);
  room.setShared("open", true, { hostOnly: false });
  await s.run(20);
  const writes = s.parent.messages("nf:room:state");
  assert.deepEqual(writes.map((m) => [m.scope, m.patch, m.hostOnly]), [["shared", { score: 3 }, true], ["shared", { open: true }, false]]);
  assert.equal(room.getShared("score"), undefined, "nothing until the room says so");
  assert.equal(room.getRevision("score"), 0);
  s.parent.send({ type: "nf:room:state", scope: "shared", from: PID_A, patch: { score: 3 }, revs: { score: 1 } });
  await s.run(20);
  assert.equal(room.getShared("score"), 3);
  assert.equal(room.getRevision("score"), 1);
  assert.deepEqual(named(s, "shared"), ["score"]);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

test("setSharedIf sends ifRev with a requestId and resolves with nf:room:applied's ok", async () => {
  const s = await joinedRoom(createNimble, { joined: { shared: { flag: null }, revs: { flag: 4 } } });
  const room = s.nimble.room;
  assert.equal(room.getRevision("flag"), 4);
  const first = room.setSharedIf("flag", PID_A, 4);
  const second = room.setSharedIf("flag", PID_A, 4);
  await s.run(20);
  const [m1, m2] = s.parent.messages("nf:room:state");
  assert.deepEqual([m1.scope, m1.patch, m1.ifRev], ["shared", { flag: PID_A }, { flag: 4 }]);
  assert.match(m1.requestId, /^[A-Za-z0-9_-]{1,64}$/);
  assert.notEqual(m1.requestId, m2.requestId);
  s.parent.send({ type: "nf:room:applied", requestId: m2.requestId, ok: false, code: "conflict", revs: { flag: 5 } });
  s.parent.send({ type: "nf:room:applied", requestId: m1.requestId, ok: true, revs: { flag: 5 } });
  await s.run(20);
  assert.equal(await first, true);
  assert.equal(await second, false);
});

test("setShared, setSharedIf and setMine send the JSON copy of the game's value, made before any check: a reused object and an undefined field reach the room as JSON", async () => {
  const s = await joinedRoom(createNimble, { joined: { revs: { pos: 2 } } });
  const room = s.nimble.room;
  const p = { x: 1, y: 2 };
  room.setShared("pos", { at: p, spawn: p });
  room.setShared("opt", { x: 1, y: undefined }, { hostOnly: false });
  const cas = room.setSharedIf("pos", { at: p, spawn: p, z: undefined }, 2);
  room.setMine({ at: p, spawn: p, hp: undefined });
  await s.run(100);
  const shared = s.parent.messages("nf:room:state").filter((m) => m.scope === "shared");
  assert.deepEqual(shared.map((m) => m.patch), [{ pos: { at: { x: 1, y: 2 }, spawn: { x: 1, y: 2 } } }, { opt: { x: 1 } }, { pos: { at: { x: 1, y: 2 }, spawn: { x: 1, y: 2 } } }]);
  assert.deepEqual(shared.map((m) => m.hostOnly).slice(0, 2), [true, false]);
  assert.deepEqual(shared[2].ifRev, { pos: 2 });
  assert.ok(!("y" in shared[1].patch.opt), "an undefined field is absent, as in JSON");
  const mine = s.parent.messages("nf:room:state").filter((m) => m.scope === "mine");
  assert.deepEqual(mine.map((m) => m.patch), [{ at: { x: 1, y: 2 }, spawn: { x: 1, y: 2 } }]);
  s.parent.send({ type: "nf:room:applied", requestId: shared[2].requestId, ok: true, revs: { pos: 3 } });
  await s.run(20);
  assert.equal(await cas, true);
  assert.deepEqual(ROOM_PROBLEMS(s), [], "the bridge accepts every one (validateControl)");
});

test("a state write whose value has no JSON (a BigInt, a cycle) throws nothing and sends nothing; setSharedIf resolves false; later writes still go", async () => {
  const s = await joinedRoom(createNimble);
  const room = s.nimble.room;
  const cycle: Record<string, unknown> = { a: 1 };
  cycle.self = cycle;
  assert.doesNotThrow(() => room.setShared("n", { n: 1n }));
  assert.doesNotThrow(() => room.setShared("c", cycle));
  assert.equal(await room.setSharedIf("n", 1n, 0), false);
  assert.doesNotThrow(() => room.setMine({ n: 1n }));
  await s.run(100);
  assert.equal(s.parent.messages("nf:room:state").length, 0);
  room.setShared("ok", 1);
  room.setMine({ ok: 1 });
  await s.run(100);
  assert.deepEqual(s.parent.messages("nf:room:state").map((m) => [m.scope, m.patch]), [["shared", { ok: 1 }], ["mine", { ok: 1 }]]);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

test("setTimer sends nf:room:timer; the room's nf:room:timer raises timer", async () => {
  const s = await joinedRoom(createNimble);
  s.nimble.room.setTimer("round_end", 30);
  await s.run(20);
  assert.deepEqual(s.parent.messages("nf:room:timer").map((m) => [m.name, m.seconds]), [["round_end", 30]]);
  s.parent.send({ type: "nf:room:timer", name: "round_end" });
  await s.run(20);
  assert.deepEqual(named(s, "timer"), ["round_end"]);
});

test("per-player state: the room's player patches merge into getState and raise state; getPrivate holds the private value", async () => {
  const s = await joinedRoom(createNimble, { joined: { states: { [PID_B]: { x: 1, y: 2 } }, private: { hand: [3, 7] } } });
  const room = s.nimble.room;
  assert.deepEqual(room.getState(PID_B), { x: 1, y: 2 });
  assert.deepEqual(room.getPrivate(), { hand: [3, 7] });
  s.parent.send({ type: "nf:room:state", scope: "player", pid: PID_B, patch: { y: 5, hp: 9 } });
  s.parent.send({ type: "nf:room:state", scope: "private", value: { hand: [7] } });
  await s.run(20);
  assert.deepEqual(room.getState(PID_B), { x: 1, y: 5, hp: 9 });
  assert.equal((named(s, "state")[0] as any).id, PID_B);
  assert.deepEqual(room.getPrivate(), { hand: [7] });
});

test("setMine every frame at 60 fps puts at most 20 messages a second on the wire, each the latest value, and the last value goes out", async () => {
  const s = await joinedRoom(createNimble);
  const room = s.nimble.room;
  let n = 0;
  const setAt = new Map<number, number>();
  await s.run(3000, {
    frameMs: 1000 / 60,
    each: () => {
      n++;
      setAt.set(n, s.clock.now());
      room.setMine({ x: n, y: -n });
    },
  });
  const lastSet = n, stopAt = s.clock.now();
  await s.run(100);
  const mine = s.parent.received.filter((r) => r.msg.type === "nf:room:state" && r.msg.scope === "mine");
  for (const m of mine) {
    const inWindow = mine.filter((o) => o.at >= m.at && o.at < m.at + 1000).length;
    assert.ok(inWindow <= 20, `${inWindow} SetMine messages in the second from ${m.at}`);
  }
  assert.ok(mine.length >= 45, `only ${mine.length} messages in 3 s`);
  for (const m of mine) {
    const latest = [...setAt].filter(([, at]) => at <= m.at).at(-1)![0];
    assert.ok(m.msg.patch.x >= latest - 3, `sent x=${m.msg.patch.x} at ${m.at} when ${latest} was already set`);
  }
  const final = mine.at(-1)!;
  assert.deepEqual(final.msg.patch, { x: lastSet, y: -lastSet });
  assert.ok(final.at - stopAt <= 50, `the last value went out ${final.at - stopAt} ms after it was set`);
  assert.deepEqual(room.getState(PID_A), { x: lastSet, y: -lastSet });
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

// ---- events and limits -------------------------------------------------------------------------------------

test("send: others has no `to`; player and host name one pid; all also raises the event locally; the room's messages raise event", async () => {
  const s = await joinedRoom(createNimble, { joined: { hostPid: PID_B } });
  const room = s.nimble.room;
  assert.deepEqual(room.send("hit", { n: 1 }), { ok: true });
  room.send("hit", { n: 2 }, { to: "player", playerId: PID_B });
  room.send("hit", { n: 3 }, { to: "host" });
  room.send("hit", { n: 4 }, { to: "all" });
  await s.run(20);
  assert.deepEqual(s.parent.messages("nf:room:send").map((m) => [m.event, m.data.n, m.to]), [["hit", 1, undefined], ["hit", 2, [PID_B]], ["hit", 3, [PID_B]], ["hit", 4, undefined]]);
  const local = named(s, "event") as any[];
  assert.deepEqual(local.map((e) => [e.type, e.from, e.data]), [["hit", PID_A, { n: 4 }]]);
  const fromServer: any[] = [];
  s.nimble.net.on("message", (m: any) => fromServer.push(m));
  s.parent.send({ type: "nf:room:message", from: PID_B, event: "wave", data: null });
  s.parent.send({ type: "nf:room:message", from: "server", event: "dealt", data: { k: 1 } });
  await s.run(20);
  assert.deepEqual((named(s, "event") as any[]).slice(1).map((e) => [e.type, e.from, e.data]), [["wave", PID_B, null], ["dealt", "server", { k: 1 }]]);
  assert.deepEqual(fromServer.map((m) => [m.type, m.from]), [["dealt", "server"]]);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

test("send over maxMessageBytes (UTF-8 bytes of its JSON) returns TOO_LARGE and sends nothing; exactly the limit is sent", async () => {
  const s = await joinedRoom(createNimble, { limits: { maxMessageBytes: 1000 } });
  const room = s.nimble.room;
  const exact = { s: "é".repeat(496) }; // {"s":"…"} = 8 + 2·496 = 1000 bytes, 505 characters
  const over = { s: "é".repeat(497) }; // 1002 bytes
  assert.deepEqual(room.send("big", over), { ok: false, code: "TOO_LARGE" });
  assert.deepEqual(room.send("big", exact), { ok: true });
  await s.run(20);
  assert.equal(s.parent.messages("nf:room:send").length, 1);
  assert.equal(s.parent.messages("nf:room:send")[0].data.s.length, 496);
});

test("send before joined is NOT_IN_ROOM", async () => {
  const s = await setup(createNimble);
  s.nimble.room.connect();
  await s.run(50);
  assert.deepEqual(s.nimble.room.send("hit", {}), { ok: false, code: "NOT_IN_ROOM" });
  await s.run(20);
  assert.equal(s.parent.messages("nf:room:send").length, 0);
});

type Bucket = { burst: number; rate: number };
/** The room's rate rule: a token bucket that starts full, holds 1.5 × L and refills at L a second. */
const roomBucket = (L: number): Bucket => ({ burst: 1.5 * L, rate: L });
/** The SDK's (amending): 95% of the room's, holding ⌊0.95 × 1.5 × L⌋ and refilling at 0.95 × L (85 and 57/s for L = 60). */
const sdkBucket = (L: number): Bucket => ({ burst: Math.floor(0.95 * 1.5 * L), rate: 0.95 * L });

/**
 * `times` (sorted) fit a token bucket that starts full iff every run of messages i..j has at most burst + rate × (t_j −
 * t_i) / 1000 of them. Returns the first run that doesn't fit.
 */
function overBucket(times: number[], b: Bucket): string | undefined {
  for (let i = 0; i < times.length; i++)
    for (let j = i; j < times.length; j++) {
      const allowed = b.burst + (b.rate * (times[j] - times[i])) / 1000;
      if (j - i + 1 > allowed + 1e-9) return `${j - i + 1} messages from ${times[i]} to ${times[j]} (the bucket allows ${allowed.toFixed(1)})`;
    }
  return undefined;
}

/** The room-side stand-in (the rule above): its token bucket over the times messages reach it; how many it refuses. */
function roomRefusals(arrivals: number[], b: Bucket): number {
  let tokens = b.burst, last = arrivals[0] ?? 0, refused = 0;
  for (const t of arrivals) {
    tokens = Math.min(b.burst, tokens + ((t - last) * b.rate) / 1000);
    last = t;
    if (tokens >= 1 - 1e-9) tokens -= 1;
    else refused++;
  }
  return refused;
}

test("over the message rate the excess is dropped with one RATE_LIMITED a second; the wire carries no more than the SDK's bucket (95% of the room's) allows", async () => {
  const s = await joinedRoom(createNimble, { limits: { maxMessagesPerSecond: 60 } });
  const room = s.nimble.room;
  const codes: string[] = [];
  const start = s.clock.now();
  for (let second = 0; second < 3; second++) {
    for (let k = 0; k < 200; k++) {
      const r = room.send("spam", { k });
      if (!r.ok) codes.push(r.code);
      if (k % 20 === 19) await s.run(50);
    }
    await s.run(1000 - 500);
  }
  const most = 85 + (57 * (s.clock.now() - start)) / 1000;
  assert.ok(codes.length >= 600 - most && codes.every((c) => c === "RATE_LIMITED"), `${codes.length} refusals: ${[...new Set(codes)]}`);
  const counted = s.parent.counted();
  assert.equal(overBucket(counted.map((m) => m.at), sdkBucket(60)), undefined);
  const errors = s.events.filter((e) => e.name === "error").map((e) => ({ at: e.at, err: e.args[0] as any }));
  assert.ok(errors.length >= 3, `${errors.length} RATE_LIMITED errors over 3 s of flooding`);
  for (const e of errors) {
    assert.ok(e.err instanceof NimbleError);
    assert.equal(e.err.code, "RATE_LIMITED");
    assert.equal(e.err.retryable, true);
  }
  for (let i = 1; i < errors.length; i++) assert.ok(errors[i].at - errors[i - 1].at >= 1000, `two RATE_LIMITED errors ${errors[i].at - errors[i - 1].at} ms apart`);
});

test("(amends): the SDK's bucket is 95% of the room's: a burst of 85 passes at once, the 86th is RATE_LIMITED locally, and it refills at 57 a second", async () => {
  const s = await joinedRoom(createNimble, { limits: { maxMessagesPerSecond: 60 } });
  const room = s.nimble.room;
  const burst = Array.from({ length: 85 }, (_, k) => room.send("burst", { k }));
  assert.deepEqual(burst.filter((r: any) => !r.ok), [], "a full bucket takes 85 at once");
  assert.deepEqual(room.send("burst", { k: 85 }), { ok: false, code: "RATE_LIMITED" });
  await s.run(500); // 28.5 tokens back
  let ok = 0;
  while (room.send("refill", { ok }).ok) ok++;
  assert.ok(ok >= 28 && ok <= 29, `${ok} sends 500 ms after an empty bucket (57/s refills 28.5)`);
  await s.run(2000); // full again (85), never more
  ok = 0;
  while (room.send("again", { ok }).ok) ok++;
  assert.equal(ok, 85, `${ok} sends after 2 s idle: the bucket holds 85`);
  await s.run(20);
  assert.equal(overBucket(s.parent.counted().map((m) => m.at), sdkBucket(60)), undefined);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

test("the SDK's bucket follows the room's limit L: ⌊0.95 × 1.5 × L⌋ at once and 0.95 × L a second (28 and 19/s for L = 20)", async () => {
  const s = await joinedRoom(createNimble, { limits: { maxMessagesPerSecond: 20 } });
  const room = s.nimble.room;
  let ok = 0;
  while (room.send("burst", { ok }).ok) ok++;
  assert.equal(ok, 28, `${ok} at once`);
  await s.run(1000);
  ok = 0;
  while (room.send("refill", { ok }).ok) ok++;
  assert.ok(ok >= 18 && ok <= 19, `${ok} sends 1 s after an empty bucket (19/s)`);
  assert.equal(overBucket(s.parent.counted().map((m) => m.at), sdkBucket(20)), undefined);
});

test("a burst to the SDK's limit, a 200 ms network stall, then 60 a second for 3 s: the room-side stand-in refuses nothing; only the SDK refuses, locally, with RATE_LIMITED", async () => {
  // The link stalls just after the burst's first 8 messages: the rest of the burst and the next 200 ms of sends reach
  // the room together (TCP keeps the order and closes the gaps). With the room's own bucket in the SDK (before
  //) the room gets 82 + 12 messages at once with 90 tokens and refuses 4; at 95% it gets 77 + 11.
  const clock = new FakeClock();
  let stallUntil = 0;
  const s = await joinedRoom(createNimble, { clock, limits: { maxMessagesPerSecond: 60 }, latency: () => Math.max(0, stallUntil - clock.now()) });
  const room = s.nimble.room;
  await s.run(2000); // idle: both buckets full
  const start = clock.now();
  const local: string[] = [];
  const send = () => {
    const r = room.send("burst", {});
    if (!r.ok) local.push(r.code);
    return r.ok;
  };
  for (let k = 0; k < 8; k++) assert.ok(send());
  stallUntil = clock.now() + 200;
  while (send()); // the rest of the burst, up to the SDK's limit
  await s.run(3000, { frameMs: 1000 / 60, each: send });
  await s.run(200);
  const arrivals = s.parent.counted().filter((m) => m.at >= start).map((m) => m.at);
  assert.ok(arrivals.filter((t) => t === start + 200).length >= 80, "the stall bunched the burst's tail with what followed");
  assert.equal(roomRefusals(arrivals, roomBucket(60)), 0, `the room's bucket (90, 60/s) refuses none of the ${arrivals.length} messages`);
  assert.ok(local.length > 0 && local.every((c) => c === "RATE_LIMITED"), `${local.length} local refusals: ${[...new Set(local)]}`);
  assert.equal(overBucket(arrivals.filter((t) => t > start + 200), sdkBucket(60)), undefined);
});

test("a steady 55 messages a second for 5 s loses nothing, and a burst of 60 then one more 1001 ms later both pass", async () => {
  const s = await joinedRoom(createNimble, { limits: { maxMessagesPerSecond: 60 } });
  const room = s.nimble.room;
  const refused: string[] = [];
  let n = 0;
  await s.run(5000, {
    frameMs: 1000 / 55,
    each: () => {
      const r = room.send("steady", { n: n++ });
      if (!r.ok) refused.push(r.code);
    },
  });
  assert.ok(n >= 270, `${n} sends`);
  assert.deepEqual(refused, [], `${refused.length} of ${n} refused at 55/s`);
  assert.equal(s.named("error").length, 0, "no RATE_LIMITED (55/s is under the SDK's 57/s)");
  await s.run(2000);
  for (let k = 0; k < 60; k++) assert.deepEqual(room.send("b", { k }), { ok: true });
  await s.run(1001);
  assert.deepEqual(room.send("b", { k: 60 }), { ok: true }, "the room's bucket has room for it, so the SDK sends it");
});

test("sustained 100 messages a second for 3 s: the SDK sends what its bucket allows (85 + 57/s) and refuses the rest", async () => {
  const s = await joinedRoom(createNimble, { limits: { maxMessagesPerSecond: 60 } });
  const room = s.nimble.room;
  const start = s.clock.now();
  let ok = 0, refused = 0;
  await s.run(3000, {
    frameMs: 10,
    each: () => {
      if (room.send("fast", { ok }).ok) ok++;
      else refused++;
    },
  });
  const most = 85 + (57 * (s.clock.now() - start)) / 1000;
  assert.ok(ok <= most + 1, `${ok} sent, the bucket allows ${most}`);
  assert.ok(ok >= most - 10, `only ${ok} sent where the bucket allows ${most} (the refill is 57/s, not less)`);
  assert.ok(refused >= 20, `${refused} refused`);
  assert.equal(overBucket(s.parent.counted().map((m) => m.at), sdkBucket(60)), undefined);
});

test("nf:room:error raises error with a NimbleError of its code", async () => {
  const s = await joinedRoom(createNimble);
  s.parent.send({ type: "nf:room:error", code: "HOST_ONLY", retryable: false });
  s.parent.send({ type: "nf:room:error", code: "RATE_LIMITED", retryable: true, retryAfterMs: 300 });
  await s.run(20);
  const errs = named(s, "error") as any[];
  assert.deepEqual(errs.map((e) => [e instanceof NimbleError, e.code, e.retryable, e.retryAfterMs]), [[true, "HOST_ONLY", false, undefined], [true, "RATE_LIMITED", true, 300]]);
});

test("visibility, overlay, status and left raise paused, overlay, status and closed (once, with left's reason)", async () => {
  const s = await joinedRoom(createNimble);
  s.parent.send({ type: "nf:room:visibility", visible: false });
  s.parent.send({ type: "nf:room:overlay", open: true });
  s.parent.send({ type: "nf:room:visibility", visible: true });
  s.parent.send({ type: "nf:room:status", state: "ended" });
  s.parent.send({ type: "nf:room:left", reason: "budget" });
  await s.run(20);
  assert.deepEqual(named(s, "paused"), [true, false]);
  assert.deepEqual(named(s, "overlay"), [true]);
  assert.deepEqual((named(s, "status") as any[]).map((m) => m.state), ["ended"]);
  assert.deepEqual(named(s, "closed"), ["budget"]);
  assert.deepEqual(s.nimble.room.send("hit", {}), { ok: false, code: "NOT_IN_ROOM" });
  s.nimble.room.emote("wave");
  s.nimble.room.leave();
  await s.run(20);
  assert.equal(s.named("closed").length, 1);
});

test("emote and leave send nf:room:emote and nf:room:leave", async () => {
  const s = await joinedRoom(createNimble);
  s.nimble.room.emote("wave");
  s.nimble.room.leave();
  await s.run(20);
  assert.deepEqual(s.parent.messages().filter((m) => ["nf:room:emote", "nf:room:leave"].includes(m.type)).map((m) => [m.type, m.id]), [["nf:room:emote", "wave"], ["nf:room:leave", undefined]]);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

test("(SDK part): a newer host's unknown message types and extra fields are ignored and the SDK keeps working", async () => {
  const s = await joinedRoom(createNimble);
  s.parent.send({ type: "nf:room:futureThing", anything: [1, 2, 3] });
  s.parent.send({ type: "nf:social:futureThing" });
  s.parent.send({ type: "nf:room:state", scope: "shared", from: PID_B, patch: { a: 1 }, revs: { a: 1 }, compression: "zstd", shardHint: 7 });
  await s.run(20);
  assert.equal(s.nimble.room.getShared("a"), 1);
  assert.deepEqual(named(s, "shared"), ["a"]);
  assert.equal(s.nimble.debug.dropped, 2);
});

// ---- solo --------------------------------------------------------------------------------------------------

test("with no __nfRoom, connect() raises solo with no socket, no ticket and nothing posted", async () => {
  const s = await setup(createNimble, { noBridge: true });
  s.nimble.room.connect({ mode: "duel" });
  await s.run(100);
  assert.deepEqual(s.named("solo"), [[{ mode: "duel", kind: "solo" }]]);
  assert.equal(s.net.sockets.length, 0);
  assert.equal(s.parent.received.length, 0);
  assert.equal(s.named("ready").length, 0);
});

test("a rejected __nfRoom.ready raises solo with no socket", async () => {
  const s = await setup(createNimble, { attach: false });
  s.nimble.room.connect();
  s.parent.refuse();
  await s.run(100);
  assert.deepEqual(s.named("solo"), [[{ mode: null, kind: "solo" }]]);
  assert.equal(s.net.sockets.length, 0);
});

for (const transport of ["bridge", "direct"] as const) {
  test(`nf:room:solo (${transport}) raises solo with its mode and kind and never asks for a ticket or opens a socket`, async () => {
    const s = await setup(createNimble, { transport });
    s.nimble.room.connect({ mode: "race" });
    await s.run(50);
    s.parent.send({ type: "nf:room:solo", mode: "race", kind: "bots" });
    await s.run(15_000);
    assert.deepEqual(s.named("solo"), [[{ mode: "race", kind: "bots" }]]);
    assert.equal(s.parent.tickets.length, 0);
    assert.equal(s.net.sockets.length, 0);
    assert.deepEqual(ROOM_PROBLEMS(s), []);
  });
}

// ---- direct mode ---------------------------------------------------------------------------------------------------

test("direct: on status connecting the SDK asks the port for a ticket and opens one socket with its url and protocols", async () => {
  const s = await directRoom();
  assert.equal(s.parent.tickets.length, 1);
  assert.match(s.parent.messages("nf:room:ticket")[0].requestId, /^[A-Za-z0-9_-]{1,64}$/);
  assert.equal(s.net.sockets.length, 1);
  const sock = s.net.sockets[0];
  assert.equal(sock.url, "wss://g-testlabel.rooms.example/r/room1");
  assert.deepEqual(sock.protocols, ["nf-mp-v1", s.parent.tickets[0]]);
  assert.equal(sock.binaryType, "arraybuffer");
  assert.equal(s.named("ready").length, 1, "joined arrives on the socket");
  s.nimble.room.setShared("a", 1);
  s.nimble.room.send("hit", { n: 1 });
  await s.run(2500);
  assert.deepEqual(sock.sentText.map((m) => m.msg.type).filter((t) => t !== "nf:room:ping"), ["nf:room:state", "nf:room:send"]);
  assert.ok(sock.sentText.some((m) => m.msg.type === "nf:room:ping"), "time sync pings go on the socket");
  assert.equal(s.parent.messages("nf:room:state").length + s.parent.messages("nf:room:send").length + s.parent.messages("nf:room:ping").length, 0, "room traffic never goes to the port");
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

test("direct: a ping at least every 20 s; 10 s without a pong is a drop: the SDK closes the socket and reconnects with a fresh ticket", async () => {
  const s = await directRoom();
  await s.run(60_000);
  const sock = s.net.sockets[0];
  const pings = sock.sentText.filter((m) => m.msg.type === "nf:room:ping").map((m) => m.at);
  for (let i = 1; i < pings.length; i++) assert.ok(pings[i] - pings[i - 1] <= 20_000, `pings ${pings[i] - pings[i - 1]} ms apart`);
  assert.equal(s.net.sockets.length, 1, "no reconnect while pongs come");
  s.net.room!.answerPings = false;
  const silentFrom = s.clock.now();
  await s.run(15_000);
  const firstUnanswered = sock.sentText.find((m) => m.msg.type === "nf:room:ping" && m.at >= silentFrom)!.at;
  assert.equal(sock.closedBy, "client", "the SDK closed the silent socket");
  assert.ok(s.net.sockets.length >= 2, "and opened a new one");
  const second = s.net.sockets[1];
  const after = sock.closedAt! - firstUnanswered;
  assert.ok(after >= 7_900 && after <= 10_200, `dropped ${after} ms after the first unanswered ping`);
  assert.ok(second.openedAt - sock.closedAt! <= 520, "the first attempt follows within 0.5 s");
  assert.equal(s.parent.tickets.length, 2, "a fresh ticket for the new socket");
  assert.deepEqual(second.protocols, ["nf-mp-v1", s.parent.tickets[1]]);
  assert.deepEqual(named(s, "connection"), ["connecting", "connected", "reconnecting", "resumed"]);
  assert.equal(s.nimble.room.info.rejoined, true);
  assert.equal(s.named("ready").length, 1, "no second ready on a resume");
});

const ticketAsks = (s: Setup) => s.parent.received.filter((r) => r.msg.type === "nf:room:ticket").map((r) => r.at);

test("direct: a ticket request with no answer within 10 s fails that attempt; the SDK asks again after its backoff and resumes once tickets come", async () => {
  const s = await directRoom({ random: () => 0.5 });
  s.parent.answerTickets = false;
  const droppedAt = s.clock.now();
  s.net.sockets[0].drop(1006);
  await s.run(25_000);
  const asks = ticketAsks(s).filter((at) => at >= droppedAt);
  assert.ok(asks.length >= 3, `${asks.length} ticket requests in 25 s without an answer`);
  for (let k = 1; k < asks.length; k++) {
    const gap = asks[k] - asks[k - 1];
    const hi = Math.min(10_000, 250 * 2 ** (k + 1));
    assert.ok(gap >= 10_000 + 249 && gap <= 10_000 + hi + 20, `ticket request ${k + 1} came ${gap} ms after the one before (10 s, then attempt ${k + 1}'s wait)`);
  }
  assert.equal(s.net.sockets.length, 1, "no socket without a ticket");
  s.parent.answerTickets = true;
  await s.run(20_000);
  assert.equal(s.net.sockets.length, 2, "the next answered ticket opens a socket");
  assert.deepEqual(named(s, "connection"), ["connecting", "connected", "reconnecting", "resumed"]);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

test("direct: an nf:room:error answering a ticket request (its requestId) fails that attempt; the SDK asks again after its backoff", async () => {
  const s = await directRoom({ random: () => 0.5 });
  s.parent.answerTickets = false;
  let refuse = 2;
  s.parent.onMessage((m) => {
    if (m.type !== "nf:room:ticket") return;
    if (refuse-- > 0) s.parent.send({ type: "nf:room:error", code: "SERVER_ERROR", retryable: true, requestId: m.requestId });
    else s.parent.answerTicket(m);
  });
  const droppedAt = s.clock.now();
  s.net.sockets[0].drop(1006);
  await s.run(8000);
  const asks = ticketAsks(s).filter((at) => at >= droppedAt);
  assert.equal(asks.length, 3, "two refused requests, then one answered");
  for (let k = 1; k < asks.length; k++) {
    const gap = asks[k] - asks[k - 1];
    const hi = Math.min(10_000, 250 * 2 ** (k + 1));
    assert.ok(gap >= 249 && gap <= hi + 20, `ticket request ${k + 1} came ${gap} ms after the refused one, outside [250, ${hi}]`);
  }
  assert.equal(s.net.sockets.length, 2);
  assert.deepEqual(named(s, "connection"), ["connecting", "connected", "reconnecting", "resumed"]);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

/** Refuses (closes with 1006) every socket still connecting 5 ms after it was made: the room is unreachable. */
const refuseConnecting = (s: Setup) => () => {
  for (const sock of s.net.sockets) if (sock.readyState === 0 && s.clock.now() - sock.openedAt >= 5) sock.drop(1006);
};

test("direct: after the reconnect the game gets full state then deltas, and exactly one reconnecting and one resumed", async () => {
  const s = await directRoom();
  const room = s.nimble.room;
  s.net.room!.write("a", 1);
  s.net.room!.write("b", "x");
  await s.run(50);
  assert.deepEqual([room.getShared("a"), room.getShared("b")], [1, "x"]);
  s.net.room!.admit = false;
  s.net.sockets[0].drop(1006);
  s.net.room!.write("a", 5); // changes while the player is away
  await s.run(5000, { each: refuseConnecting(s) }); // a few refused attempts
  assert.ok(s.net.sockets.length >= 3, `${s.net.sockets.length - 1} attempts in 5 s`);
  const sharedBefore = s.named("shared").length;
  s.net.room!.admit = true;
  await s.run(15_000);
  assert.equal(room.getShared("a"), 5, "full state on resume");
  assert.equal(room.getShared("b"), "x");
  assert.deepEqual(named(s, "shared").slice(sharedBefore), ["a"], "shared raised only for the key that changed");
  s.net.room!.write("b", "y");
  await s.run(50);
  assert.equal(room.getShared("b"), "y", "then deltas");
  assert.deepEqual(named(s, "connection"), ["connecting", "connected", "reconnecting", "resumed"]);
  assert.equal(new Set(s.parent.tickets).size, s.parent.tickets.length, "every attempt had its own ticket");
  assert.equal(s.parent.tickets.length, s.net.sockets.length);
  assert.deepEqual(ROOM_PROBLEMS(s), []);
});

for (const [label, random] of [["random near 1", () => 0.999], ["random 0", () => 0]] as const) {
  test(`direct (${label}): attempt k waits within [0.25 s, min(10 s, 0.25 s x 2^k)]; each attempt takes a fresh ticket`, async () => {
    const s = await directRoom({ random });
    s.net.room!.admit = false;
    s.net.sockets[0].drop(1006);
    await s.run(90_000, { each: refuseConnecting(s) });
    const w = s.net.sockets.slice(1).map((sock, k) => sock.openedAt - s.net.sockets[k].closedAt!);
    assert.ok(w.length >= 8, `only ${w.length} attempts in 90 s`);
    w.forEach((wait, i) => {
      const hi = Math.min(10_000, 250 * 2 ** (i + 1));
      assert.ok(wait >= 249 && wait <= hi + 20, `attempt ${i + 1} waited ${wait} ms, outside [250, ${hi}]`);
    });
    if (random() > 0.9) assert.ok(Math.max(...w) >= 9000, `the waits never reached the 10 s cap: ${w.join(",")}`);
    else assert.ok(Math.max(...w) <= 270, `with random 0 every wait is the minimum: ${w.join(",")}`);
    assert.equal(new Set(s.parent.tickets).size, s.net.sockets.length, "one fresh ticket per socket");
    assert.deepEqual(named(s, "connection"), ["connecting", "connected", "reconnecting"], "one reconnecting for the whole outage");
  });
}

test("direct: no seat after 120 s ends it: connection lost, closed once with error, no more attempts", async () => {
  const s = await directRoom();
  s.net.room!.admit = false;
  s.net.sockets[0].drop(1006);
  await s.run(125_000, { each: refuseConnecting(s) });
  const attempts = s.net.sockets.length;
  await s.run(30_000);
  assert.equal(s.net.sockets.length, attempts, "no attempts after the seat is gone");
  assert.deepEqual(named(s, "connection"), ["connecting", "connected", "reconnecting", "lost"]);
  assert.deepEqual(named(s, "closed"), ["error"]);
});

const closeVectors = readVectors("wire.jsonl").filter((v) => v.op === "close");

test("wire.jsonl's close vectors include 1001, 1005, 1012, 1013 (reconnect) and 4009 (no reconnect)", () => {
  const by = Object.fromEntries(closeVectors.map((v) => [v.code, v.expect.reconnect]));
  assert.deepEqual([by[1001], by[1005], by[1012], by[1013], by[4009]], [true, true, true, true, false]);
});

for (const v of closeVectors) {
  test(`direct: a close with ${v.code} (${v.expect.reason}) ${v.expect.reconnect ? "reconnects" : "doesn't reconnect"}${v.expect.backoff ? ", first waiting reconnectMaxMs (jittered)" : ""}`, async () => {
    const s = await directRoom({ random: () => 0.5 });
    const droppedAt = s.clock.now();
    s.net.sockets[0].drop(v.code);
    await s.run(12_000);
    if (!v.expect.reconnect) {
      assert.equal(s.net.sockets.length, 1, "no new socket");
      assert.equal(s.parent.tickets.length, 1, "no new ticket");
      assert.deepEqual(named(s, "connection").slice(-1), ["lost"]);
      assert.deepEqual(named(s, "closed"), [v.code === 4003 ? "kicked" : "error"]);
      return;
    }
    assert.equal(s.net.sockets.length, 2, "one new socket");
    const wait = s.net.sockets[1].openedAt - droppedAt;
    if (v.expect.backoff) assert.ok(wait >= 5000 && wait <= 10_100, `1013: the first attempt waited ${wait} ms`);
    else assert.ok(wait >= 250 - 20 && wait <= 500 + 40, `the first attempt waited ${wait} ms`);
    assert.deepEqual(named(s, "connection"), ["connecting", "connected", "reconnecting", "resumed"]);
  });
}

test("bridge: the parent reconnects; repeated status reconnecting raises one reconnecting, the next joined one resumed; no ticket or socket", async () => {
  const s = await joinedRoom(createNimble);
  for (const attempt of [1, 2, 3]) {
    s.parent.send({ type: "nf:room:status", state: "reconnecting", detail: { attempt, deadlineMs: 120_000 } });
    await s.run(500);
  }
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000, shared: { a: 2 }, revs: { a: 1 } }));
  await s.run(50);
  assert.deepEqual(named(s, "connection"), ["connecting", "connected", "reconnecting", "resumed"]);
  assert.equal(s.nimble.room.getShared("a"), 2);
  assert.equal(s.nimble.room.info.rejoined, true);
  assert.equal(s.named("ready").length, 1);
  assert.equal(s.parent.tickets.length, 0);
  assert.equal(s.net.sockets.length, 0);
});
