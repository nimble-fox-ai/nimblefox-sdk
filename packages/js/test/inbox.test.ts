// Tests: inbox.

import assert from "node:assert/strict";
import test from "node:test";
import { createNimble } from "../src/multiplayer/nimble-multiplayer.ts";
import { decodeText, validateControl } from "./support/protocol.ts";
import { batch, downFrame, encodeFields, eventPayload, type Node } from "./support/codec.ts";
import { joinedMessage, setup, type FakeSocket, type Setup } from "./support/parent.ts";

type Obj = Record<string, any>;

const BYTES: Obj = {
  format: 1,
  inputs: { v: "int(0, 10)" },
  state: { hp: "int(0, 100)", blob: "bytes(8)", p: { object: { x: "int(0, 100)" } } },
  private: { key: "bytes(4)" },
  events: { ping: { n: "int(0, 1000)" }, fat: { a: "bytes(16384)", b: "bytes(16384)" } },
};
const EVENTS = BYTES.events as Record<string, Record<string, Node>>;
const ping = (seq: number, n: number) => downFrame({ kind: 2, channel: 2, reliable: true, seq, payload: eventPayload("ping", encodeFields(EVENTS.ping, { n })) });
// fat's payload: "fat" (4 bytes), a (varuint 3 + 16384), b (varuint 2 + 16365); with the 10-byte header, 32768 bytes
const fat = (seq: number) => downFrame({ kind: 2, channel: 2, reliable: true, seq, payload: eventPayload("fat", encodeFields(EVENTS.fat, { a: new Uint8Array(16384).fill(seq & 0xff), b: new Uint8Array(16365) })) });

/** A shared-state write from the room: what a Level-1 game (no schema) receives most. */
const sharedWrite = (rev: number, pad = "") => ({ type: "nf:room:state", scope: "shared", from: "server", patch: { [`k${rev % 8}`]: { rev, pad } }, revs: { [`k${rev % 8}`]: rev } });
/** The text FakeSocket.serverText puts on the wire for `msg`. */
const wireText = (msg: Obj) => JSON.stringify({ protocol: 1, ...msg });
/** A server message (`nf:room:message`) whose wire text is exactly `bytes` long (ASCII). */
function messageOf(bytes: number): Obj {
  const empty = { type: "nf:room:message", from: "server", event: "pad", data: "" };
  const msg = { ...empty, data: "x".repeat(bytes - wireText(empty).length) };
  assert.equal(wireText(msg).length, bytes, "the oracle: the message's text length");
  return msg;
}

type Room = Setup & { seen: string[]; resumedOn: (FakeSocket | undefined)[] };

/**
 * A direct-mode room, joined and settled (the first time-sync pings answered), pumped until just now, with a log of
 * what the game sees: connection changes, `net` events, `room` events and `shared` keys. `resumedOn` records the live
 * socket at each `resumed`.
 */
async function directSettled(schema: Obj | undefined = BYTES): Promise<Room> {
  const s = await setup(createNimble, { transport: "direct", random: () => 0.5 });
  s.nimble.room.connect({ mode: "duel", ...(schema ? { schema } : {}) });
  await s.run(50);
  s.parent.send({ type: "nf:room:status", state: "connecting" });
  await s.run(1000);
  assert.equal(s.net.sockets.length, 1);
  assert.equal(s.net.sockets[0].readyState, 1);
  const seen: string[] = [];
  const resumedOn: (FakeSocket | undefined)[] = [];
  if (schema) s.nimble.net.on("event", (e: Obj) => seen.push(`${e.event} ${e.data.n ?? ""}`.trim()));
  s.nimble.room.on("event", (e: Obj) => seen.push(`room ${e.type}`));
  s.nimble.room.on("shared", (k: string) => seen.push(`shared ${k}`));
  s.nimble.room.on("connection", (c: string) => {
    seen.push(c);
    if (c === "resumed") resumedOn.push(s.net.live());
  });
  return Object.assign(s, { seen, resumedOn });
}

const connections = (s: Setup) => s.named("connection").map((a) => a[0]);
const problems = (s: Setup) => [...s.parent.problems, ...s.net.problems];

/** The pump stays stopped; every 50 ms the room sends one small event on whichever socket is live (a 20 Hz stream). */
let streamSeq = 0;
async function stream(s: Setup, ms: number) {
  for (let t = 0; t < ms; t += 50) {
    const live = s.net.live();
    if (live) live.serverBinary(batch([ping(++streamSeq, streamSeq % 1000)]));
    await s.clock.advance(50);
  }
}

/** Advances the clock with the pump stopped, in steps so the SDK's timers (heartbeat, backoff, deadline) all run. */
async function stopped(s: Setup, ms: number) {
  for (let t = 0; t < ms; t += 1000) await s.clock.advance(Math.min(1000, ms - t));
}

/** After the room was lost: the SDK must be back on a live socket, resumed once, with that socket live at `resumed`. */
function assertBackOnline(s: Room, sockets: number) {
  assert.equal(s.net.sockets.length, sockets, `${sockets} sockets in all (${s.net.sockets.length})`);
  const last = s.net.sockets.at(-1)!;
  assert.equal(last.readyState, 1, "the SDK ends on a live socket");
  assert.equal(s.net.live(), last);
  assert.deepEqual(connections(s), ["connecting", "connected", "reconnecting", "resumed"], "one reconnecting, one resumed, never lost");
  assert.deepEqual(s.resumedOn, [last], "resumed was raised once, while the new socket was live (never with no socket)");
  assert.deepEqual(s.named("closed"), [], "the room isn't closed");
  assert.equal(s.nimble.room.info.rejoined, true);
}

/** The game can still talk to the room: a shared write goes out on the live socket. */
async function assertTalks(s: Setup) {
  const last = s.net.sockets.at(-1)!;
  const before = last.sentText.length;
  s.nimble.room.setShared("after", 1);
  await s.run(100);
  assert.ok(last.sentText.slice(before).some((m) => m.msg.type === "nf:room:state"), "a write after resuming goes out on the new socket");
}

// ---- a superseded connection's entries, control messages included, are never applied ---------------------------

test("(direct): a dropped socket's control messages still waiting when the pump runs are dropped with its frames; the new connection's joined brings the state", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    sock.serverText(joinedMessage({ shared: { k: 2 }, revs: { k: 2 }, serverTime: s.clock.now() + 50_000 }));
  };
  // The pump stalls; the old socket's last messages wait in the inbox, then it drops and the SDK reconnects.
  first.serverText({ type: "nf:room:message", from: "server", event: "boom", data: {} });
  first.serverText({ type: "nf:room:state", scope: "shared", from: "server", patch: { k: 1 }, revs: { k: 1 } });
  first.serverBinary(batch([ping(1, 7)]));
  first.drop(1006);
  await s.clock.advance(450);
  assert.equal(s.net.sockets.length, 2, "the SDK reconnected during the stall");
  await s.run(200);
  assert.deepEqual(s.seen.filter((x) => !x.startsWith("shared")), ["reconnecting", "resumed"], "none of the old socket's entries is raised: no room event boom, no ping 7");
  assert.deepEqual(s.seen.filter((x) => x.startsWith("shared")), ["shared k"], "shared k once, for the new joined's value, not for the old socket's patch");
  assert.equal(s.nimble.room.getShared("k"), 2, "the state is the new joined's");
  assertBackOnline(s, 2);
  assert.deepEqual(problems(s), []);
});

test("(direct, ; the 2849e2dd case): two drops across a stalled pump; the tab turns visible while the SDK waits to reconnect: socket 2's joined is never applied, and the SDK reconnects to a live socket 3", async () => {
  const s = await directSettled();
  let opened = 0;
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    sock.serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
    if (++opened === 1) {
      sock.serverText({ type: "nf:room:message", from: "server", event: "stale", data: {} });
      s.clock.setTimeout(() => sock.drop(1006), 50);
    }
  };
  // The pump stalls: socket 1 drops, socket 2 opens, joins (unpumped) and drops 50 ms later.
  s.net.sockets[0].drop(1006);
  for (let i = 0; i < 200 && !(s.net.sockets.length === 2 && s.net.sockets[1].readyState === 3); i++) await s.clock.advance(10);
  assert.equal(s.net.sockets.length, 2, "socket 2 opened during the stall");
  assert.equal(s.net.sockets[1].readyState, 3, "and dropped");
  assert.equal(s.net.live(), undefined, "no socket is live: the SDK waits to reconnect");
  // The tab is shown during that wait: the pump runs.
  s.nimble.pump();
  assert.ok(!connections(s).includes("resumed"), "socket 2's joined, superseded, doesn't end the outage");
  assert.ok(!s.seen.includes("room stale"), "nor is anything else of socket 2 raised");
  await s.run(60_000);
  assertBackOnline(s, 3);
  assert.equal(s.parent.tickets.length, 3, "each socket had its own ticket");
  await assertTalks(s);
  assert.deepEqual(problems(s), []);
});

test("(direct, ; the reviewer's case with the cap): the pump stops for 60 s under a 20 Hz stream, so the inbox overflows; the tab turns visible while the SDK waits to reconnect: it reconnects and ends on a live socket", async () => {
  const s = await directSettled();
  streamSeq = 0;
  await stream(s, 60_000);
  assert.ok(s.nimble.debug.inboxOverflows >= 1, "the inbox overflowed while the pump was stopped");
  // Whatever the SDK did meanwhile, find a moment when no socket is live (it waits to reconnect) and show the tab then.
  for (let i = 0; i < 4000 && s.net.live(); i++) await stream(s, 50);
  assert.equal(s.net.live(), undefined, "a moment with no live socket");
  const sockets = s.net.sockets.length;
  s.nimble.pump();
  await s.run(60_000);
  assert.equal(s.net.sockets.length, sockets + 1, "one reconnect once the pump runs");
  assertBackOnline(s, sockets + 1);
  await assertTalks(s);
  assert.deepEqual(problems(s), []);
});

// ---- a drop while the pump is stopped defers the reconnect; the 120 s count only pumping time -----------------

test("(direct, ; the reviewer's hidden tab): 300 s with the pump stopped under a 20 Hz stream: one overflow, the socket closed and no reconnect while stopped; the room isn't lost; once pumping resumes, one reconnect and resumed", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  streamSeq = 0;
  await stream(s, 300_000);
  assert.equal(s.nimble.debug.inboxOverflows, 1, "one overflow (1,025 entries at 20 Hz: about 51 s), never a loop");
  assert.equal(first.closedBy, "client", "the SDK closed the socket");
  assert.equal(s.net.sockets.length, 1, "no new socket while the pump is stopped");
  assert.equal(s.parent.tickets.length, 1, "no new ticket while the pump is stopped");
  // The tab is shown.
  await s.run(3000, { frameMs: 16 });
  assert.equal(s.net.sockets.length, 2, "one reconnect once the pump runs");
  assert.equal(s.parent.tickets.length, 2, "with a fresh ticket");
  assertBackOnline(s, 2);
  assert.ok(!s.seen.some((x) => x.startsWith("ping")), "none of the dropped connection's frames is raised");
  await s.run(130_000, { frameMs: 50 });
  assertBackOnline(s, 2);
  assert.equal(s.nimble.debug.inboxOverflows, 1);
  await assertTalks(s);
  assert.deepEqual(problems(s), []);
});

test("(direct): any drop while the pump is stopped: no ticket, no socket and no lost for 200 s; once pumping resumes the SDK reconnects within its first wait and resumes", async () => {
  const s = await directSettled();
  await stopped(s, 10_000); // hidden for 10 s, the socket healthy
  assert.equal(s.net.sockets[0].readyState, 1, "a healthy socket stays open while the pump is stopped");
  s.net.sockets[0].drop(1006);
  await stopped(s, 200_000);
  assert.equal(s.net.sockets.length, 1, "no socket opened while the pump is stopped");
  assert.equal(s.parent.tickets.length, 1, "no ticket asked for while the pump is stopped");
  const shownAt = s.clock.now();
  await s.run(1500);
  assert.equal(s.net.sockets.length, 2, "one reconnect once the pump runs");
  const wait = s.net.sockets[1].openedAt - shownAt;
  assert.ok(wait <= 500 + 40, `the new socket opened ${wait} ms after the pump ran again (attempt 1's wait is at most 0.5 s)`);
  assertBackOnline(s, 2);
  assert.deepEqual(problems(s), []);
});

test("(direct): the outage's 120 s count only while the game pumps: 60 s pumped, 300 s stopped, then lost after about 60 s more of pumping, not at once", async () => {
  const s = await directSettled();
  s.parent.answerTickets = false; // the room can't be reached: every attempt fails
  s.net.sockets[0].drop(1006);
  await s.run(60_000, { frameMs: 50 });
  assert.deepEqual(connections(s), ["connecting", "connected", "reconnecting"], "60 s into the outage");
  await stopped(s, 300_000);
  const shownAt = s.clock.now();
  let lostAt: number | undefined;
  s.nimble.room.on("connection", (c: string) => {
    if (c === "lost") lostAt ??= s.clock.now();
  });
  await s.run(80_000, { frameMs: 50 });
  assert.ok(lostAt !== undefined, "the seat is given up once 120 s of pumping time have passed");
  const after = lostAt! - shownAt;
  assert.ok(after >= 55_000 && after <= 65_000, `lost ${after} ms after pumping resumed (the outage had 60 s left)`);
  assert.deepEqual(connections(s), ["connecting", "connected", "reconnecting", "lost"]);
  assert.deepEqual(s.named("closed"), [["error"]]);
});

// ---- the cap counts control messages too ------------------------------------------------------------------------

/** After an overflow: the next socket joins; the game sees only the new connection. */
async function expectReconnected(s: Room, sockets = 2) {
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    sock.serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
    sock.serverText({ type: "nf:room:message", from: "server", event: "fresh", data: {} });
  };
  await s.run(3000);
  assert.equal(s.net.sockets.length, sockets, "the SDK reconnects on a new socket");
  assert.equal(s.parent.tickets.length, sockets, "with a fresh ticket");
  assert.deepEqual(s.seen, ["reconnecting", "resumed", "room fresh"], "none of the dropped connection's entries is raised");
  assertBackOnline(s, sockets);
  assert.deepEqual(problems(s), []);
}

test("(direct): a Level-1 game (no schema): while the pump is stopped at most 1,024 control messages wait; the 1,025th drops the connection, counted, and the SDK reconnects", async () => {
  const s = await directSettled(undefined);
  const first = s.net.sockets[0];
  for (let rev = 1; rev <= 1024; rev++) first.serverText(sharedWrite(rev));
  await s.clock.advance(1);
  assert.equal(first.readyState, 1, "1,024 entries waiting: the socket stays open");
  assert.equal(s.nimble.debug.inboxOverflows, 0);
  first.serverText(sharedWrite(1025));
  await s.clock.advance(1);
  assert.equal(first.closedBy, "client", "the 1,025th control message: the SDK closes the socket");
  assert.equal(s.nimble.debug.inboxOverflows, 1, "and counts it");
  await expectReconnected(s);
});

test("(direct): frames and control messages share the cap: 512 of each wait; one more control message drops the connection", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  for (let i = 1; i <= 512; i++) {
    first.serverBinary(batch([ping(i, i % 1000)]));
    first.serverText(sharedWrite(i));
  }
  await s.clock.advance(1);
  assert.equal(first.readyState, 1, "1,024 entries waiting: the socket stays open");
  assert.equal(s.nimble.debug.inboxOverflows, 0);
  first.serverText(sharedWrite(513));
  await s.clock.advance(1);
  assert.equal(first.closedBy, "client", "the 1,025th entry, a control message: the SDK closes the socket");
  assert.equal(s.nimble.debug.inboxOverflows, 1);
  await expectReconnected(s);
});

test("(direct): control messages count their text toward the 4 MiB: 127 frames of 32 KiB and two 16 KiB messages (exactly 4 MiB) wait; one more small message drops the connection", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  const big = messageOf(16_384);
  assert.equal(validateControl({ protocol: 1, ...big }, { direction: "down" }).action, "accept", "the oracle: the 16 KiB message is valid down");
  assert.ok(decodeText(wireText(big)).ok, "and within the text cap");
  assert.equal(fat(1).length, 32 * 1024, "the oracle: each fat frame is 32 KiB");
  for (let seq = 1; seq <= 127; seq++) first.serverBinary(batch([fat(seq)]));
  first.serverText(big);
  first.serverText(big);
  await s.clock.advance(1);
  assert.equal(first.readyState, 1, "127 × 32 KiB + 2 × 16 KiB = 4 MiB waiting (129 entries): the socket stays open");
  assert.equal(s.nimble.debug.inboxOverflows, 0);
  first.serverText(sharedWrite(1));
  await s.clock.advance(1);
  assert.equal(first.closedBy, "client", "over 4 MiB: the SDK closes the socket");
  assert.equal(s.nimble.debug.inboxOverflows, 1);
  await expectReconnected(s);
});

test("(direct, ; the reviewer's Level-1 probe): 160 shared writes a second for 120 s with the pump stopped: the inbox stays bounded (one overflow), the first pump raises at most 1,024 of them, and the SDK reconnects", async () => {
  const s = await directSettled(undefined);
  let rev = 0;
  for (let t = 0; t < 120_000; t += 50) {
    const live = s.net.live();
    for (let k = 0; k < 8; k++) live?.serverText(sharedWrite(++rev, "x".repeat(200)));
    await s.clock.advance(50);
  }
  assert.equal(s.nimble.debug.inboxOverflows, 1, "the cap was reached (after 1,024 messages, about 6.4 s) once");
  assert.equal(s.net.sockets[0].closedBy, "client");
  assert.equal(s.net.sockets.length, 1, "and no reconnect while the pump is stopped");
  s.nimble.pump();
  const raised = s.seen.filter((x) => x.startsWith("shared")).length;
  assert.ok(raised <= 1024, `the first pump raised ${raised} shared events (at most the cap)`);
  const rest = s.seen.filter((x) => !x.startsWith("shared"));
  s.seen.splice(0, s.seen.length, ...rest);
  await expectReconnected(s);
});

// ---- a superseded connection's leftovers never count ------------------------------------------------------------

test("(direct): 1,000 frames of a dropped socket still wait when the next one joins; they don't count: the new socket's joined and 1,000 frames wait without an overflow, and only the new connection is raised", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  for (let seq = 1; seq <= 1000; seq += 100) first.serverBinary(batch(Array.from({ length: 100 }, (_, k) => ping(seq + k, 0))));
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    sock.serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
    for (let seq = 1; seq <= 1000; seq += 100) sock.serverBinary(batch(Array.from({ length: 100 }, (_, k) => ping(seq + k, (seq + k) % 1000))));
  };
  first.drop(1006);
  await s.clock.advance(450);
  assert.equal(s.net.sockets.length, 2, "the SDK reconnected during the stall");
  const second = s.net.sockets[1];
  assert.equal(second.readyState, 1, "the new socket stays open: the old socket's leftovers aren't counted");
  assert.equal(s.nimble.debug.inboxOverflows, 0);
  await s.run(200);
  const want = ["reconnecting", "resumed", ...Array.from({ length: 1000 }, (_, i) => `ping ${(i + 1) % 1000}`)];
  assert.deepEqual(s.seen, want, "the new connection's events only, all of them");
  assert.deepEqual(problems(s), []);
});

test("(direct): after an overflow on the new socket, neither its entries nor the older socket's leftovers are raised; the next socket is the one the game sees", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  for (let seq = 1; seq <= 1000; seq += 100) first.serverBinary(batch(Array.from({ length: 100 }, (_, k) => ping(seq + k, 0))));
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    sock.serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
    for (let seq = 1; seq <= 1100; seq += 100) sock.serverBinary(batch(Array.from({ length: 100 }, (_, k) => ping(seq + k, 1))));
  };
  first.drop(1006);
  await s.clock.advance(450);
  assert.equal(s.net.sockets.length, 2);
  assert.equal(s.net.sockets[1].closedBy, "client", "1,101 entries on the new socket: it overflows");
  assert.equal(s.nimble.debug.inboxOverflows, 1);
  await expectReconnected(s, 3);
});

// ---- a control message counts its UTF-8 bytes ---------------------------------------------------

/** A server message whose wire text is exactly `bytes` UTF-8 bytes, mostly 4- and 3-byte characters (far fewer UTF-16 units). */
function multibyteOf(bytes: number): Obj {
  const empty = { type: "nf:room:message", from: "server", event: "pad", data: "" };
  let left = bytes - Buffer.byteLength(wireText(empty), "utf8");
  const emoji = Math.floor(left / 2 / 4);
  left -= emoji * 4;
  const euro = Math.floor(left / 3);
  left -= euro * 3;
  const msg = { ...empty, data: "\u{1F98A}".repeat(emoji) + "\u20AC".repeat(euro) + "x".repeat(left) };
  const text = wireText(msg);
  assert.equal(Buffer.byteLength(text, "utf8"), bytes, "the oracle: the message's UTF-8 size (Node's Buffer)");
  assert.ok(text.length < bytes * 0.7, `the oracle: its UTF-16 length (${text.length}) is well under its UTF-8 size`);
  return msg;
}

test("(direct): 127 frames of 32 KiB and two multibyte messages of exactly 16 KiB in UTF-8 (4 MiB) wait; one more small message drops the connection", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  const big = multibyteOf(16_384);
  assert.equal(validateControl({ protocol: 1, ...big }, { direction: "down" }).action, "accept", "the oracle: the message is valid down");
  assert.ok(decodeText(wireText(big)).ok, "and within the text cap");
  for (let seq = 1; seq <= 127; seq++) first.serverBinary(batch([fat(seq)]));
  first.serverText(big);
  first.serverText(big);
  await s.clock.advance(1);
  assert.equal(first.readyState, 1, "exactly 4 MiB counted in UTF-8 bytes: the socket stays open (inclusive)");
  assert.equal(s.nimble.debug.inboxOverflows, 0);
  first.serverText(sharedWrite(1));
  await s.clock.advance(1);
  assert.equal(first.closedBy, "client", "over 4 MiB in UTF-8 bytes: the SDK closes the socket");
  assert.equal(s.nimble.debug.inboxOverflows, 1);
  await expectReconnected(s);
});

test("(direct): 127 frames of 32 KiB and a 16 KiB ASCII message wait; a multibyte message one UTF-8 byte over the room left (16,385 bytes, under 7,000 UTF-16 units) drops the connection", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  const ascii = messageOf(16_384);
  const over = multibyteOf(16_385);
  for (let seq = 1; seq <= 127; seq++) first.serverBinary(batch([fat(seq)]));
  first.serverText(ascii);
  await s.clock.advance(1);
  assert.equal(first.readyState, 1, "4 MiB − 16 KiB waiting: the socket stays open");
  first.serverText(over);
  await s.clock.advance(1);
  assert.equal(first.closedBy, "client", "4 MiB + 1 byte in UTF-8: the SDK closes the socket");
  assert.equal(s.nimble.debug.inboxOverflows, 1);
  await expectReconnected(s);
});
