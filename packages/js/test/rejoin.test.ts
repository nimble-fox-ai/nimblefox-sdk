// Tests: rejoin.

import assert from "node:assert/strict";
import test from "node:test";
import { createNimble } from "../src/multiplayer/nimble-multiplayer.ts";
import { settle } from "./support/clock.ts";
import { card, joinedMessage, PID_A, PID_B, PID_C, setup, type FakeSocket, type Setup } from "./support/parent.ts";

type Obj = Record<string, any>;
type Card = ReturnType<typeof card>;

const NAMES: Record<string, string> = { [PID_A]: "A", [PID_B]: "B", [PID_C]: "C" };
const short = (pid: string) => NAMES[pid] ?? pid;

type Room = Setup & {
  /** What the game hears: `connection` values, roster events, `closed` and `error`, in order. */
  log: string[];
  /** The next socket's `joined` (direct mode): the roster and host the room sends on a rejoin. */
  next: { players: Card[]; hostPid: string };
};

function listen(s: Setup, log: string[]) {
  const room = s.nimble.room;
  room.on("connection", (c: string) => log.push(c));
  room.on("join", (p: Obj) => log.push(`join ${short(p.id)}`));
  room.on("leave", (p: Obj, reason: string) => log.push(`leave ${short(p.id)} ${reason}`));
  room.on("update", (p: Obj) => log.push(`update ${short(p.id)}`));
  room.on("host", (p: Obj) => log.push(`host ${short(p.id)}`));
  room.on("closed", (r: string) => log.push(`closed ${r}`));
  room.on("error", (e: Obj) => log.push(`error ${e.code}`));
}

const ABC = () => [card(PID_A, 0, { you: true }), card(PID_B, 1), card(PID_C, 2)];
const AB = () => [card(PID_A, 0, { you: true }), card(PID_B, 1)];

/** A direct-mode room joined with `players` (A is this client) and A as host, pumped until now. */
async function direct(players: Card[] = AB()): Promise<Room> {
  const s = await setup(createNimble, { transport: "direct", random: () => 0.5 });
  const next = { players, hostPid: PID_A };
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    sock.serverText(joinedMessage({ players: next.players, hostPid: next.hostPid, serverTime: s.clock.now() + 50_000 }));
  };
  s.nimble.room.connect({ mode: "duel" });
  await s.run(50);
  s.parent.send({ type: "nf:room:status", state: "connecting" });
  await s.run(1000);
  assert.equal(s.net.sockets.length, 1);
  assert.equal(s.net.sockets[0].readyState, 1);
  const log: string[] = [];
  listen(s, log);
  return Object.assign(s, { log, next });
}

/** A bridge-mode room joined with `players` (A is this client) and A as host. */
async function bridge(players: Card[] = AB()): Promise<Setup & { log: string[] }> {
  const s = await setup(createNimble, { transport: "bridge" });
  s.nimble.room.connect({ mode: "duel" });
  await s.run(50);
  s.parent.port.postMessage(joinedMessage({ players, hostPid: PID_A, serverTime: s.clock.now() + 50_000 }));
  await s.run(50);
  const log: string[] = [];
  listen(s, log);
  return Object.assign(s, { log });
}

const ids = (s: Setup) => s.nimble.room.players.map((p: Obj) => short(p.id));
const problems = (s: Setup) => [...s.parent.problems, ...s.net.problems];

function assertResumedOnce(s: Room, sockets = 2) {
  assert.equal(s.net.sockets.length, sockets);
  assert.equal(s.net.live(), s.net.sockets.at(-1), "the SDK ends on the new, live socket");
  assert.equal(s.nimble.room.info.rejoined, true);
  assert.deepEqual(s.named("closed"), []);
}

/** A `setSharedIf` and how it settles: `state()` is "pending", true or false. */
function claim(s: Setup, key: string, rev: number) {
  let settled: unknown = "pending";
  s.nimble.room.setSharedIf(key, 1, rev).then(
    (v: unknown) => (settled = v),
    (e: unknown) => (settled = `rejected ${e}`),
  );
  return { state: () => settled };
}

/** The `requestId` of the newest `setSharedIf` the SDK sent on `sock`. */
function requestIdOn(sock: FakeSocket): string {
  const sent = sock.sentText.map((m) => m.msg).filter((m) => m.type === "nf:room:state" && typeof m.requestId === "string");
  assert.ok(sent.length > 0, "the setSharedIf went out on the socket");
  return sent.at(-1)!.requestId;
}

// ---- a rejoin announces every roster and host difference -----------------------------------------------------

test("(direct, ; the reviewer's r4b): a player join and a host change arrive unpumped, then the socket drops; the rejoin raises join C and host B before resumed, and me.isHost flips with them", async () => {
  const s = await direct(AB());
  assert.equal(s.nimble.room.isHost, true, "A starts as host");
  const first = s.net.sockets[0];
  first.serverText({ type: "nf:room:player", event: "join", player: card(PID_C, 2) });
  first.serverText({ type: "nf:room:host", pid: PID_B });
  s.next.players = ABC();
  s.next.hostPid = PID_B;
  first.drop(1006);
  await s.run(3000);
  assertResumedOnce(s);
  assert.deepEqual(s.log, ["reconnecting", "join C", "host B", "resumed"], "the roster events, once each, between reconnecting and resumed");
  assert.deepEqual(ids(s), ["A", "B", "C"]);
  assert.equal(s.nimble.room.me.isHost, false, "me.isHost follows the new host");
  assert.equal(s.nimble.room.isHost, false);
  const host = s.named("host").at(-1)![0] as Obj;
  assert.equal(host.id, PID_B, "host's player is B");
  assert.equal(host.isHost, true);
  const joined = s.named("join").at(-1)![0] as Obj;
  assert.equal(joined.id, PID_C, "join's player is C");
  assert.equal(joined.seat, 2);
  assert.equal(joined.name, "Cy");
  assert.deepEqual(problems(s), []);
});

test("(direct): a leave and a card update arrive unpumped, then the socket drops; the rejoin raises leave C (reason left) and update B with B's new card", async () => {
  const s = await direct(ABC());
  const first = s.net.sockets[0];
  first.serverText({ type: "nf:room:player", event: "leave", player: card(PID_C, 2), reason: "kicked" });
  first.serverText({ type: "nf:room:player", event: "update", player: card(PID_B, 1, { name: "Bob", color: 7 }) });
  s.next.players = [card(PID_A, 0, { you: true }), card(PID_B, 1, { name: "Bob", color: 7 })];
  const updates: Obj[] = [];
  s.nimble.room.on("update", (p: Obj) => updates.push(p));
  first.drop(1006);
  await s.run(3000);
  assertResumedOnce(s);
  assert.deepEqual(s.log, ["reconnecting", "leave C left", "update B", "resumed"], "leave before update, both before resumed; no event for the unchanged A");
  assert.deepEqual(ids(s), ["A", "B"]);
  assert.equal(updates.length, 1);
  const updated = updates[0];
  assert.equal(updated.id, PID_B);
  assert.equal(updated.name, "Bob", "update's player carries the new card");
  assert.equal(updated.color, 7);
  const b = s.nimble.room.players.find((p: Obj) => p.id === PID_B);
  assert.equal(b.name, "Bob");
  assert.equal(s.nimble.room.me.isHost, true, "A is still host: no host event");
  assert.deepEqual(problems(s), []);
});

test("(direct): changes made during the outage itself: B left, C joined and became host; the rejoin raises leave B, join C, host C, then resumed", async () => {
  const s = await direct(AB());
  s.next.players = [card(PID_A, 0, { you: true }), card(PID_C, 2)];
  s.next.hostPid = PID_C;
  s.net.sockets[0].drop(1006);
  await s.run(3000);
  assertResumedOnce(s);
  assert.deepEqual(s.log, ["reconnecting", "leave B left", "join C", "host C", "resumed"], "leaves, then joins, then host, all before resumed");
  assert.deepEqual(ids(s), ["A", "C"]);
  assert.equal(s.nimble.room.isHost, false);
  assert.equal((s.named("host").at(-1)![0] as Obj).isHost, true, "host's player C is host");
  assert.deepEqual(problems(s), []);
});

test("(direct): nothing is announced twice: a join pumped before the drop and an unchanged roster raise no roster event on the rejoin", async () => {
  const s = await direct(AB());
  const first = s.net.sockets[0];
  first.serverText({ type: "nf:room:player", event: "join", player: card(PID_C, 2) });
  await s.run(100);
  assert.deepEqual(s.log, ["join C"], "C's join was applied before the drop");
  s.next.players = ABC();
  first.drop(1006);
  await s.run(3000);
  assertResumedOnce(s);
  assert.deepEqual(s.log, ["join C", "reconnecting", "resumed"], "no second join C, nothing for A or B");
  // A second outage with the same roster again.
  s.net.sockets[1].drop(1006);
  await s.run(3000);
  assertResumedOnce(s, 3);
  assert.deepEqual(s.log, ["join C", "reconnecting", "resumed", "reconnecting", "resumed"]);
  assert.deepEqual(ids(s), ["A", "B", "C"]);
  assert.deepEqual(problems(s), []);
});

test("(bridge): changes during the parent's reconnect: the next joined raises join C and host B before resumed", async () => {
  const s = await bridge(AB());
  s.parent.send({ type: "nf:room:status", state: "reconnecting", detail: { attempt: 1, deadlineMs: 120_000 } });
  await s.run(500);
  s.parent.port.postMessage(joinedMessage({ players: ABC(), hostPid: PID_B, serverTime: s.clock.now() + 50_000 }));
  await s.run(50);
  assert.deepEqual(s.log, ["reconnecting", "join C", "host B", "resumed"]);
  assert.equal(s.nimble.room.me.isHost, false);
  assert.deepEqual(ids(s), ["A", "B", "C"]);
  assert.deepEqual(s.parent.problems, []);
});

// ---- requests settle across a drop -----------------------------------------------------------------------------

test("(direct, ; the reviewer's r4): a setSharedIf answered applied {ok: true} on a socket that drops before the pump resolves true when the pump reaches the answer, before the rejoin", async () => {
  const s = await direct();
  const first = s.net.sockets[0];
  const c = claim(s, "turn", 0);
  await s.clock.advance(1);
  first.serverText({ type: "nf:room:applied", requestId: requestIdOn(first), ok: true });
  first.drop(1006);
  await s.run(100);
  assert.equal(s.net.sockets.length, 1, "no new socket yet (attempt 1 waits 375 ms)");
  assert.equal(c.state(), true, "the superseded connection's applied is still applied: the room did apply the write");
  await s.run(3000);
  assertResumedOnce(s);
  assert.equal(c.state(), true);
  assert.deepEqual(s.log, ["reconnecting", "resumed"]);
  assert.deepEqual(problems(s), []);
});

test("(direct): a setSharedIf answered applied {ok: false} on a socket that drops before the pump resolves false from that answer, before the rejoin", async () => {
  const s = await direct();
  const first = s.net.sockets[0];
  const c = claim(s, "turn", 0);
  await s.clock.advance(1);
  first.serverText({ type: "nf:room:applied", requestId: requestIdOn(first), ok: false, code: "conflict", revs: { turn: 3 } });
  first.drop(1006);
  await s.run(100);
  assert.equal(s.net.sockets.length, 1);
  assert.equal(c.state(), false, "settled by the applied, before any joined");
  await s.run(3000);
  assertResumedOnce(s);
  assert.equal(c.state(), false);
  assert.deepEqual(problems(s), []);
});

test("(direct): a setSharedIf with no answer when its socket drops stays pending during the outage and resolves false on the rejoin's joined; one answered before the drop keeps its answer", async () => {
  const s = await direct();
  const first = s.net.sockets[0];
  const answered = claim(s, "a", 0);
  await s.clock.advance(1);
  first.serverText({ type: "nf:room:applied", requestId: requestIdOn(first), ok: true });
  const unanswered = claim(s, "b", 0);
  await s.clock.advance(1);
  requestIdOn(first);
  first.drop(1006);
  await s.run(100);
  assert.equal(answered.state(), true);
  assert.equal(unanswered.state(), "pending", "no answer can come any more, but the SDK waits for the joined's revisions");
  await s.run(3000);
  assertResumedOnce(s);
  assert.equal(unanswered.state(), false, "resolved false on the rejoin's joined");
  assert.equal(answered.state(), true);
  assert.deepEqual(problems(s), []);
});

test("(direct): a superseded connection's nf:room:error with a requestId is still raised and its setSharedIf settles false; an error without a requestId stays dropped", async () => {
  const s = await direct();
  const first = s.net.sockets[0];
  const c = claim(s, "turn", 0);
  await s.clock.advance(1);
  first.serverText({ type: "nf:room:error", code: "SERVER_ERROR", retryable: true });
  first.serverText({ type: "nf:room:error", code: "HOST_ONLY", retryable: false, requestId: requestIdOn(first) });
  first.drop(1006);
  await s.run(3000);
  assertResumedOnce(s);
  assert.deepEqual(s.log, ["error HOST_ONLY", "reconnecting", "resumed"], "the answer to the game's request is raised in inbox order (it came before the drop); the other error isn't");
  assert.equal(c.state(), false);
  assert.deepEqual(problems(s), []);
});

test("(bridge): a setSharedIf unanswered when the parent reports reconnecting resolves false on the next joined, not before", async () => {
  const s = await bridge();
  const c = claim(s, "turn", 0);
  await s.run(50);
  assert.ok(s.parent.messages("nf:room:state").some((m) => typeof m.requestId === "string"), "the setSharedIf went out on the port");
  s.parent.send({ type: "nf:room:status", state: "reconnecting", detail: { attempt: 1, deadlineMs: 120_000 } });
  await s.run(500);
  assert.equal(c.state(), "pending");
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(50);
  await settle(1);
  assert.deepEqual(s.log, ["reconnecting", "resumed"]);
  assert.equal(c.state(), false);
  assert.deepEqual(s.parent.problems, []);
});

// ---- the room's own reason reaches the game -------------------------------------------------------------------

/** A close for good, then the pump stalls `stall` ms (2 s: the pump counts as stopped) before running again. */
async function closeForGood(s: Room, stall: number, sendLeft: string | undefined, code: number, reason = "") {
  const sock = s.net.sockets[0];
  if (sendLeft) sock.serverText({ type: "nf:room:left", reason: sendLeft });
  sock.drop(code, reason);
  if (stall) await s.clock.advance(stall);
  await s.run(12_000);
  assert.equal(s.net.sockets.length, 1, "no new socket");
  assert.equal(s.parent.tickets.length, 1, "no new ticket");
  assert.ok(!s.log.includes("reconnecting") && !s.log.includes("resumed"));
  return s.log.filter((x) => x.startsWith("closed"));
}

for (const stall of [0, 2000]) {
  test(`(direct, ; the reviewer's r4): left {budget} then close 4000, pump stalled ${stall} ms: closed once with "budget", not "error"`, async () => {
    const s = await direct();
    assert.deepEqual(await closeForGood(s, stall, "budget", 4000), ["closed budget"]);
    assert.deepEqual(s.named("closed"), [["budget"]]);
    assert.deepEqual(problems(s), []);
  });

  test(`(direct, ; as the host closes a room): no left, close 4000 with reason "maintenance", pump stalled ${stall} ms: closed once with "maintenance"`, async () => {
    const s = await direct();
    assert.deepEqual(await closeForGood(s, stall, undefined, 4000, "maintenance"), ["closed maintenance"]);
    assert.deepEqual(problems(s), []);
  });
}

test('(direct): no left, close 4000 with reason "budget": closed "budget"', async () => {
  const s = await direct();
  assert.deepEqual(await closeForGood(s, 0, undefined, 4000, "budget"), ["closed budget"]);
});

test('(direct): a pending left wins over the close frame\'s reason: left {budget}, then 4000 "maintenance": closed "budget"', async () => {
  const s = await direct();
  assert.deepEqual(await closeForGood(s, 0, "budget", 4000, "maintenance"), ["closed budget"]);
});

test("(direct): left {kicked} then 4003 still gives closed kicked, once", async () => {
  const s = await direct();
  assert.deepEqual(await closeForGood(s, 2000, "kicked", 4003, "kicked"), ["closed kicked"]);
});

for (const [code, reason, want] of [
  [4000, "", "error"],
  [4000, "not-a-left-reason", "error"],
  [4009, "superseded", "error"],
  [4003, "", "kicked"],
] as const) {
  test(`(direct): no left, close ${code} with reason "${reason}" (not an nf:room:left reason): closed "${want}", as before`, async () => {
    const s = await direct();
    assert.deepEqual(await closeForGood(s, 0, undefined, code, reason), [`closed ${want}`]);
  });
}

// ---- settle on a close for good, the narrowed rejoin rule, one `lost` ---------------------------

/** The `requestId` of the newest `setSharedIf` the SDK posted on the port (bridge mode). */
function requestIdOnPort(s: Setup): string {
  const sent = s.parent.messages("nf:room:state").filter((m) => typeof m.requestId === "string");
  assert.ok(sent.length > 0, "the setSharedIf went out on the port");
  return sent.at(-1)!.requestId;
}

const reconnecting = (attempt: number) => ({ type: "nf:room:status", state: "reconnecting", detail: { attempt, deadlineMs: 120_000 } });

/** What the game heard of the room ending: `lost` at most once, `closed` once, and `lost` (if raised) before it. */
function assertOneEnd(log: string[], closedWith?: string) {
  const ends = log.filter((x) => x === "lost" || x.startsWith("closed"));
  const closed = ends.filter((x) => x.startsWith("closed"));
  assert.equal(closed.length, 1, `closed raised once (heard ${JSON.stringify(ends)})`);
  if (closedWith !== undefined) assert.equal(closed[0], `closed ${closedWith}`);
  assert.ok(ends.filter((x) => x === "lost").length <= 1, `connection: lost raised at most once (heard ${JSON.stringify(ends)})`);
  assert.equal(ends.at(-1), closed[0], `connection: lost is never raised after closed (heard ${JSON.stringify(ends)})`);
}

// a setSharedIf pending when a direct-mode room closes for good without nf:room:left resolves false.

for (const [code, reason, want] of [
  [4000, "maintenance", "maintenance"],
  [4003, "", "kicked"],
] as const) {
  test(`(direct, ; the reviewer's r5): a setSharedIf pending when the room closes ${code}${reason ?` "${reason}"` : ""} without nf:room:left resolves false, not rejected, as closed ${want} is raised`, async () => {
    const s = await direct();
    const first = s.net.sockets[0];
    const c = claim(s, "turn", 0);
    await s.clock.advance(1);
    requestIdOn(first);
    first.drop(code, reason);
    await s.run(100);
    assert.ok(s.log.includes(`closed ${want}`), `closed ${want} raised (heard ${JSON.stringify(s.log)})`);
    assert.equal(c.state(), false, "settled false by the close for good, like a close with nf:room:left");
    await s.run(12_000);
    assert.equal(c.state(), false);
    assert.equal(s.net.sockets.length, 1, "no reconnect");
    assert.deepEqual(problems(s), []);
  });
}

test("(direct, ; the reviewer's r5): a setSharedIf pending when the seat's 120 s of pumping run out (the room unreachable) stays pending during the outage, then resolves false with lost and closed error", async () => {
  const s = await direct();
  const first = s.net.sockets[0];
  const c = claim(s, "turn", 0);
  await s.clock.advance(1);
  requestIdOn(first);
  s.parent.answerTickets = false;
  first.drop(1006);
  await s.run(100_000, { frameMs: 100 });
  assert.deepEqual(s.log, ["reconnecting"], "still in the outage");
  assert.equal(c.state(), "pending", "no answer and no rejoin yet: it waits");
  await s.run(30_000, { frameMs: 100 });
  assert.ok(s.log.includes("lost") && s.log.includes("closed error"), `the seat is lost (heard ${JSON.stringify(s.log)})`);
  assert.equal(c.state(), false, "settled false when the room is lost for good");
});

// the narrowing (amends). Only a request in flight on the lost connection resolves false at the
// rejoin's joined; one sent during the outage stays pending through it and takes its answer from the new connection.

test("(direct): a setSharedIf sent on the new socket before its joined stays pending through that joined and resolves with the new connection's answer", async () => {
  const s = await direct();
  let second: FakeSocket | undefined;
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    second = sock;
  };
  s.net.sockets[0].drop(1006);
  await s.run(2000);
  assert.ok(second && second.readyState === 1, "the new socket is open, its joined not yet sent");
  const c = claim(s, "turn", 0);
  await s.clock.advance(1);
  const id = requestIdOn(second);
  second.serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(100);
  assertResumedOnce(s);
  assert.equal(c.state(), "pending", "sent during the outage: the joined doesn't settle it");
  second.serverText({ type: "nf:room:applied", requestId: id, ok: true });
  await s.run(100);
  assert.equal(c.state(), true, "the answer on the new connection settles it");
  assert.deepEqual(s.log, ["reconnecting", "resumed"]);
  assert.deepEqual(problems(s), []);
});

test("(direct, ; the reviewer's r5): a setSharedIf sent on socket 2 before its joined, then socket 2 is lost: pending during the outage, false at socket 3's joined", async () => {
  const s = await direct();
  const opened: FakeSocket[] = [];
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    opened.push(sock);
  };
  s.net.sockets[0].drop(1006);
  await s.run(2000);
  assert.equal(opened.length, 1);
  const c = claim(s, "turn", 0);
  await s.clock.advance(1);
  requestIdOn(opened[0]);
  opened[0].drop(1006);
  await s.run(3000);
  assert.equal(opened.length, 2, "socket 3 is open, its joined not yet sent");
  assert.equal(c.state(), "pending", "it stays pending during the outage");
  opened[1].serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(100);
  assertResumedOnce(s, 3);
  assert.equal(c.state(), false, "in flight on a lost connection: false at the rejoin's joined");
  assert.deepEqual(s.log, ["reconnecting", "resumed"]);
  assert.deepEqual(problems(s), []);
});

test("(direct): both kinds pending at once: the one in flight on the lost socket resolves false at the joined, the one sent on the new socket waits and takes its answer", async () => {
  const s = await direct();
  const first = s.net.sockets[0];
  const inFlight = claim(s, "a", 0);
  await s.clock.advance(1);
  requestIdOn(first);
  let second: FakeSocket | undefined;
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    second = sock;
  };
  first.drop(1006);
  await s.run(2000);
  assert.ok(second);
  const during = claim(s, "b", 0);
  await s.clock.advance(1);
  const id = requestIdOn(second);
  assert.equal(inFlight.state(), "pending");
  second.serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(100);
  assertResumedOnce(s);
  assert.equal(inFlight.state(), false, "in flight on the lost socket: false at the joined");
  assert.equal(during.state(), "pending", "sent during the outage: still pending");
  second.serverText({ type: "nf:room:applied", requestId: id, ok: true });
  await s.run(100);
  assert.equal(during.state(), true);
  assert.equal(inFlight.state(), false);
  assert.deepEqual(problems(s), []);
});

test("(bridge): a setSharedIf sent after reconnecting (attempt 1) stays pending through attempt 2 and the next joined, then resolves with the parent's answer", async () => {
  const s = await bridge();
  s.parent.send(reconnecting(1));
  await s.run(500);
  const c = claim(s, "turn", 0);
  await s.run(50);
  const id = requestIdOnPort(s);
  s.parent.send(reconnecting(2));
  await s.run(500);
  assert.equal(c.state(), "pending");
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(50);
  await settle(1);
  assert.deepEqual(s.log, ["reconnecting", "resumed"], "one reconnecting for both attempts");
  assert.equal(c.state(), "pending", "sent during the outage (the parent queued it): the joined doesn't settle it");
  s.parent.send({ type: "nf:room:applied", requestId: id, ok: true });
  await s.run(50);
  await settle(1);
  assert.equal(c.state(), true, "the answer from the new connection settles it");
  assert.deepEqual(s.parent.problems, []);
});

test("(bridge): both kinds pending at once: the one sent before reconnecting resolves false at the joined, the one sent after takes its answer", async () => {
  const s = await bridge();
  const inFlight = claim(s, "a", 0);
  await s.run(50);
  requestIdOnPort(s);
  s.parent.send(reconnecting(1));
  await s.run(500);
  const during = claim(s, "b", 0);
  await s.run(50);
  const id = requestIdOnPort(s);
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(50);
  await settle(1);
  assert.equal(inFlight.state(), false, "in flight on the lost connection: false at the joined");
  assert.equal(during.state(), "pending", "sent during the outage: still pending");
  s.parent.send({ type: "nf:room:applied", requestId: id, ok: true });
  await s.run(50);
  await settle(1);
  assert.equal(during.state(), true);
  assert.equal(inFlight.state(), false);
  assert.deepEqual(s.parent.problems, []);
});

// `connection: lost` at most once, and never after `closed`.

for (const [code, reason, left] of [
  [4000, "", "budget"],
  [4003, "kicked", "kicked"],
] as const) {
  test(`(direct, ; the reviewer's r5): left {${left}} pumped with the close for good ${code} after it: closed ${left} once, and no connection: lost after it`, async () => {
    const s = await direct();
    const first = s.net.sockets[0];
    first.serverText({ type: "nf:room:left", reason: left });
    first.drop(code, reason);
    await s.run(12_000);
    assertOneEnd(s.log, left);
    assert.deepEqual(s.named("closed"), [[left]]);
    assert.ok(!s.log.includes("reconnecting"));
    assert.deepEqual(problems(s), []);
  });
}

test("(direct, ; read, not probed, in): the seat's deadline passes in the same pump that applies a queued close for good: connection: lost once, closed once, nothing after closed", async () => {
  const s = await direct();
  const opened: FakeSocket[] = [];
  s.net.room!.onOpen = (sock) => {
    sock.accept(); // admitted, but its joined never comes: the outage goes on
    opened.push(sock);
  };
  s.net.sockets[0].drop(1006);
  await s.run(119_500, { frameMs: 100 });
  assert.deepEqual(s.log, ["reconnecting"], "still in the outage, 0.5 s of pumping before the seat's 120 s");
  const open = opened.filter((x) => x.readyState === 1);
  assert.equal(open.length, 1, "one new socket open, without a joined");
  open[0].drop(4003);
  // One pump 900 ms on (under 1 s, so a running pump): 120.4 s, past the seat's 120 s, with the queued close in the same inbox.
  for (let i = 0; i < 9; i++) await s.clock.advance(100);
  s.nimble.pump();
  await settle(1);
  await s.run(5000);
  assertOneEnd(s.log);
  assert.ok(s.log.includes("lost"), `the outage ends in connection: lost (heard ${JSON.stringify(s.log)})`);
  assert.equal(s.named("closed").length, 1);
});
