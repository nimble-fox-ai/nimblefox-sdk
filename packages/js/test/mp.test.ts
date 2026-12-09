// Tests: mp.

import assert from "node:assert/strict";
import test from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { card, PID_A, PID_B, setup, type Setup } from "./support/parent.ts";
import { FakeShell, HOLD, INIT, ORIGIN, fail, ok, track } from "./support/shell.ts";

type Obj = Record<string, any>;
// list.
const REASONS = ["off", "timeout", "unsupported-host", "service-down", "not-online-version"];
/** The shell's push when the player's identity changes (`mp.on("player")`). Proposed wire. */
const PLAYER_PUSH = "nf:mp:player";

/** A Nimble with a shell on its port; `mp` checked to exist first, so a missing one fails here and not as a TypeError. */
async function shellSetup(opts: Parameters<typeof setup>[1] = {}) {
  const s = await setup(sdk.createNimble, opts);
  const shell = new FakeShell(s);
  assert.equal(typeof s.nimble.mp, "object", "createNimble() has mp");
  return { s, shell, mp: s.nimble.mp as Obj, room: s.nimble.room as Obj };
}
async function initialised(opts: Parameters<typeof setup>[1] = {}) {
  const t = await shellSetup(opts);
  const init = track(t.mp.init());
  await t.s.run(100);
  assert.equal(init.state, "resolved", "mp.init() resolves");
  return { ...t, session: init.value as Obj };
}
/** Seated in K7QF as its host, through mp.createRoom. */
async function hosting() {
  const t = await initialised();
  t.shell.servesRooms();
  const made = track(t.mp.createRoom({ mode: "duel" }));
  await t.s.run(100);
  assert.equal(made.state, "resolved", `createRoom resolves: ${made.error}`);
  return t;
}
/** Seated in K7QF with B as host and A as guest. */
async function guest() {
  const t = await initialised();
  t.shell.servesRooms();
  const joined = track(t.mp.joinRoom("K7QF"));
  await t.s.run(100);
  assert.equal(joined.state, "resolved", `joinRoom resolves: ${joined.error}`);
  return t;
}
const rejected = async (s: Setup, p: Promise<unknown>, code: string, what: string) => {
  const t = track(p);
  await s.run(100);
  assert.equal(t.state, "rejected", `${what}: rejects`);
  assert.ok(t.error instanceof sdk.NimbleError, `${what}: with a NimbleError, got ${t.error}`);
  assert.equal(t.error.code, code, `${what}: ${code}`);
  return t.error as Obj;
};
const noUpTokens = (s: Setup) => {
  assert.equal(s.parent.messages("nf:room:ticket").length, 0, "the SDK never asks for a ticket");
  assert.equal(s.net.sockets.length, 0, "the SDK never opens a socket");
  for (const { msg } of s.parent.received) assert.doesNotMatch(JSON.stringify(msg), /eyJ[\w-]+\.[\w-]+\./, `no JWS in ${msg.type}`);
};

// ---------- the surface ----------

test("SDK 2.0.0 exports mp beside room, on the module and on createNimble()", () => {
  assert.equal(sdk.SDK_VERSION, "2.0.0");
  assert.equal(typeof (sdk as Obj).mp, "object", "the module's mp");
  const n = sdk.createNimble() as Obj;
  assert.equal(typeof n.mp, "object", "createNimble().mp");
  for (const name of ["init", "on", "createRoom", "joinRoom", "listRooms", "quickPlay", "listServers", "joinServer", "block", "unblock", "count"])
    assert.equal(typeof n.mp[name], "function", `mp.${name}`);
  for (const name of ["copyInvite", "shareInvite", "setReady", "start", "playAgain", "kick", "report", "setMeta", "setAccess", "endMatch", "leave", "send", "setShared"])
    assert.equal(typeof n.room[name], "function", `room.${name}`);
  for (const name of ["code", "inviteUrl"]) assert.ok(name in n.room, `room.${name}`);
});

test("making mp does nothing until a call needs it: no listener, message or timer", async () => {
  const s = await setup(sdk.createNimble, { attach: false });
  assert.equal(typeof s.nimble.mp, "object");
  await s.run(200);
  assert.deepEqual(s.parent.added, [], "no listener on the global");
  assert.equal(s.parent.received.length, 0, "nothing on the port");
});

// ---------- identity and init ----------

test("Identity: mp.init() says hello on the port, asks the shell once, and resolves {available, player, launch, host, capabilities, modes, sdk}", async () => {
  const { s, shell, session } = await initialised();
  const types = s.parent.received.map((r) => r.msg.type);
  assert.equal(types[0], "nf:room:init", "the bridge's own handshake first");
  assert.equal(s.parent.messages("nf:room:init")[0]!.sdk, "js/2.0.0");
  assert.equal(shell.ops("init").length, 1, "one init request");
  assert.deepEqual(shell.ops("init")[0]!.args, {});
  assert.deepEqual(session, { ...INIT, sdk: "2.0.0" });
  assert.equal(s.parent.messages("nf:room:lobby").length, 0, "no site lobby is asked for (removed for 2.0)");
  assert.deepEqual(s.parent.problems, [], "every message the SDK sent passes validateControl");
  assert.ok(!s.parent.added.includes("message"), "no window message listener: answers come only on the port");
});

test("mp.init() twice asks once and gives the same session", async () => {
  const { s, shell, mp } = await initialised();
  const again = track(mp.init());
  await s.run(100);
  assert.equal(again.state, "resolved");
  assert.equal(shell.ops("init").length, 1);
  assert.equal((again.value as Obj).player.id, PID_A);
});

test("Launch target: a deep link reaches the game as launch, and the game decides (nothing joins by itself)", async () => {
  const t = await shellSetup();
  t.shell.handlers.init = () => ok({ ...INIT, launch: { room: "K7QF", invitedBy: "Bo" } });
  const init = track(t.mp.init());
  await t.s.run(300);
  assert.deepEqual((init.value as Obj).launch, { room: "K7QF", invitedBy: "Bo" });
  assert.equal(t.shell.ops("joinRoom").length, 0, "the SDK joins nothing on its own");
});

test("mp.init settles within 3 s when the shell never answers: available false, reason timeout", async () => {
  const t = await shellSetup();
  t.shell.handlers.init = () => undefined;
  const init = track(t.mp.init());
  await t.s.run(2900, { frameMs: 100 });
  await t.s.run(200, { frameMs: 50 });
  assert.equal(init.state, "resolved", "settled by 3 s");
  assert.equal((init.value as Obj).available, false);
  assert.equal((init.value as Obj).reason, "timeout");
  await rejected(t.s, t.mp.createRoom({ mode: "duel" }), "MULTIPLAYER_OFF", "a call after it");
});

test("with no bridge at all (a page that isn't ours) mp.init() resolves available false, and calls reject MULTIPLAYER_OFF", async () => {
  const s = await setup(sdk.createNimble, { noBridge: true });
  const mp = s.nimble.mp as Obj;
  assert.equal(typeof mp, "object", "createNimble() has mp");
  const init = track(mp.init());
  await s.run(3100, { frameMs: 100 });
  assert.equal(init.state, "resolved");
  assert.equal((init.value as Obj).available, false);
  assert.ok(REASONS.includes((init.value as Obj).reason), `a reason of: ${(init.value as Obj).reason}`);
  await rejected(s, mp.joinRoom("K7QF"), "MULTIPLAYER_OFF", "joinRoom");
});

test("No multiplayer here: the shell's available false passes through, and every call then rejects MULTIPLAYER_OFF without asking", async () => {
  const t = await shellSetup();
  t.shell.handlers.init = () => ok({ available: false, reason: "off" });
  const init = track(t.mp.init());
  await t.s.run(100);
  assert.deepEqual({ available: (init.value as Obj).available, reason: (init.value as Obj).reason }, { available: false, reason: "off" });
  const before = t.shell.requests.length;
  await rejected(t.s, t.mp.createRoom({ mode: "duel" }), "MULTIPLAYER_OFF", "createRoom");
  await rejected(t.s, t.mp.count(), "MULTIPLAYER_OFF", "count");
  assert.equal(t.shell.requests.length, before, "nothing asked");
});

test("a sign-in mid-load raises mp.on(\"player\") with the new identity; the seat is kept as it is, and the next room uses the new one", async () => {
  const t = await hosting();
  const seen: Obj[] = [];
  t.mp.on("player", (p: Obj) => seen.push(p));
  const signedIn = { id: "SIGNEDINPIDAAAAAAAAA", name: "Ada Lovelace", guest: false, signedIn: true, isOwner: false };
  t.s.parent.send({ type: PLAYER_PUSH, player: signedIn });
  await t.s.run(100);
  assert.deepEqual(seen, [signedIn]);
  assert.equal(t.room.me.id, PID_A, "the seat keeps its pid until the player leaves");
  assert.equal(t.s.named("closed").length, 0, "nothing closes");
});

// ---------- private rooms ----------

test("Private room: mp.createRoom({mode}) asks createRoom, resolves RoomInfo, and the room fires ready as its host", async () => {
  const t = await initialised();
  t.shell.servesRooms();
  const codeAtReady: unknown[] = [];
  t.room.on("ready", () => codeAtReady.push(t.room.code));
  const made = track(t.mp.createRoom({ mode: "duel" }));
  await t.s.run(100);
  const req = t.shell.ops("createRoom")[0]!;
  assert.equal(req.args.mode, "duel");
  assert.equal(req.args.access ?? "private", "private", "private unless the game says public");
  assert.equal(made.state, "resolved");
  const info = made.value as Obj;
  for (const [k, v] of Object.entries({ roomId: "room-k7qf", code: "K7QF", mode: "duel", access: "private", maxPlayers: 2, region: "ams", isHost: true }))
    assert.deepEqual(info[k], v, `RoomInfo.${k}`);
  assert.equal(t.s.named("ready").length, 1, "ready once");
  assert.deepEqual(codeAtReady, ["K7QF"], "room.code is set when ready fires");
  assert.equal(t.room.isHost, true);
  assert.deepEqual(t.s.parent.problems, []);
  noUpTokens(t.s);
});

test("Invite: room.code and room.inviteUrl are the shell's, built from its host; the SDK names no site", async () => {
  const t = await hosting();
  assert.equal(t.room.code, "K7QF");
  assert.equal(t.room.inviteUrl, `${ORIGIN}/?room=K7QF`, "the link the shell minted on this host (a custom domain here)");
  const bundle = await import("node:fs").then((fs) => fs.readFileSync(new URL("../src/multiplayer/nimble.ts", import.meta.url), "utf8"));
  assert.doesNotMatch(bundle, /nimblefox\.ai/i, "nothing in the SDK names nimblefox.ai");
});

test("Join by code: mp.joinRoom takes a code in either case and asks with it in upper case; the room fires ready as a guest", async () => {
  const t = await initialised();
  t.shell.servesRooms();
  const joined = track(t.mp.joinRoom("k7qf"));
  await t.s.run(100);
  assert.deepEqual(t.shell.ops("joinRoom")[0]!.args, { code: "K7QF" });
  assert.equal(joined.state, "resolved");
  assert.equal((joined.value as Obj).code, "K7QF");
  assert.equal((joined.value as Obj).isHost, false);
  assert.equal(t.s.named("ready").length, 1);
  assert.equal(t.room.isHost, false);
  assert.equal(t.room.code, "K7QF");
  assert.equal(t.room.players.length, 2);
});

test("a code that can't be one is refused in the game with BAD_REQUEST, without asking the shell", async () => {
  const t = await initialised();
  for (const code of ["K7Q", "K7QFK7Q", "IO01", "", "https://x.test/?room=K7QF", 1234]) {
    const before = t.shell.requests.length;
    await rejected(t.s, t.mp.joinRoom(code), "BAD_REQUEST", `joinRoom(${JSON.stringify(code)})`);
    assert.equal(t.shell.requests.length, before, `${JSON.stringify(code)}: nothing asked`);
  }
});

test("refusals reject with NimbleError carrying the shell's code, message, retryable, retryAfterMs, allowed and field", async () => {
  const t = await initialised();
  t.shell.handlers.joinRoom = () => fail("ROOM_NOT_FOUND", false, { message: "No room with that code." });
  let e = await rejected(t.s, t.mp.joinRoom("K7QF"), "ROOM_NOT_FOUND", "an unknown code");
  assert.equal(e.retryable, false);
  assert.equal(e.message, "No room with that code.");
  t.shell.handlers.joinRoom = () => fail("ROOM_FULL");
  await rejected(t.s, t.mp.joinRoom("K7QF"), "ROOM_FULL", "a full room");
  t.shell.handlers.joinRoom = () => fail("RATE_LIMITED", true, { retryAfterMs: 2000 });
  e = await rejected(t.s, t.mp.joinRoom("K7QF"), "RATE_LIMITED", "too many");
  assert.equal(e.retryable, true);
  assert.equal(e.retryAfterMs, 2000);
  t.shell.handlers.createRoom = () => fail("UNSUPPORTED", false, { allowed: ["sync", "turns-live"] });
  e = await rejected(t.s, t.mp.createRoom({ mode: "duel" }), "UNSUPPORTED", "a mode not served here");
  assert.deepEqual(e.allowed, ["sync", "turns-live"]);
  t.shell.handlers.createRoom = () => fail("BAD_META", false, { field: "map" });
  e = await rejected(t.s, t.mp.createRoom({ mode: "duel", meta: { map: "x" } }), "BAD_META", "meta refused");
  assert.equal(e.field, "map");
});

test("a second join while one is pending rejects ALREADY_IN_ROOM; the first still lands", async () => {
  const t = await initialised();
  t.shell.servesRooms();
  const serve = t.shell.handlers.joinRoom!;
  let held: Obj | undefined;
  t.shell.handlers.joinRoom = (args, msg) => {
    if (held) return fail("ALREADY_IN_ROOM");
    held = { args, msg };
    return HOLD;
  };
  const first = track(t.mp.joinRoom("K7QF"));
  await t.s.run(50);
  await rejected(t.s, t.mp.joinRoom("B2CD"), "ALREADY_IN_ROOM", "the second join");
  const answer = serve(held!.args, held!.msg as any) as any;
  t.shell.answer(held!.msg.id, answer);
  await t.s.run(100);
  assert.equal(first.state, "resolved");
  assert.equal(t.room.code, "K7QF");
});

test("one room per frame: joining another room closes this one with \"switched\", then ready for the new one, in the same SDK", async () => {
  const t = await hosting();
  const order: string[] = [];
  t.room.on("closed", (r: unknown) => order.push(`closed:${r}`));
  t.room.on("ready", () => order.push(`ready:${t.room.code}`));
  const switched = track(t.mp.joinRoom("B2CD"));
  await t.s.run(100);
  assert.equal(switched.state, "resolved");
  assert.deepEqual(order, ["closed:switched", "ready:B2CD"]);
  assert.equal(t.room.code, "B2CD");
  assert.equal(t.room.isHost, false);
});

test("answers go by id: out of order, unknown ids and repeats are ignored, and a malformed answer settles nothing", async () => {
  const t = await initialised();
  const held: Obj[] = [];
  t.shell.handlers.count = (_a, msg) => (held.push(msg), HOLD);
  const one = track(t.mp.count({ mode: "duel" }));
  const two = track(t.mp.count());
  await t.s.run(50);
  assert.equal(held.length, 2);
  assert.notEqual(held[0]!.id, held[1]!.id, "each request its own id");
  t.shell.answer("not-a-request-id", ok({ playing: 99, rooms: 9 }));
  t.s.parent.send({ type: "nf:mp:res", id: held[0]!.id, ok: "yes", value: { playing: 7, rooms: 7 } });
  await t.s.run(50);
  assert.equal(one.state, "pending", "an unknown id and a malformed answer settle nothing");
  t.shell.answer(held[1]!.id, ok({ playing: 2, rooms: 1 }));
  t.shell.answer(held[0]!.id, ok({ playing: 1, rooms: 1 }));
  t.shell.answer(held[0]!.id, ok({ playing: 5, rooms: 5 }));
  await t.s.run(50);
  assert.deepEqual(two.value, { playing: 2, rooms: 1 });
  assert.deepEqual(one.value, { playing: 1, rooms: 1 }, "the first answer to an id counts, a repeat doesn't");
});

// ---------- invite: copy and share ----------

test("copyInvite with the frame's clipboard writes room.inviteUrl there and asks the shell nothing", async () => {
  const t = await hosting();
  const written: string[] = [];
  t.s.parent.global.navigator = { clipboard: { writeText: async (text: string) => void written.push(text) } };
  const copied = track(t.room.copyInvite());
  await t.s.run(100);
  assert.deepEqual(copied.value, { copied: true, url: `${ORIGIN}/?room=K7QF` });
  assert.deepEqual(written, [`${ORIGIN}/?room=K7QF`]);
  assert.equal(t.shell.ops("copyInvite").length, 0);
});

test("when the frame can't copy, copyInvite asks the shell with no text of the game's, and gives its {copied, url}", async () => {
  const t = await hosting();
  t.s.parent.global.navigator = { clipboard: { writeText: async () => { throw new Error("NotAllowedError"); } } };
  t.shell.handlers.copyInvite = () => ok({ copied: false, url: `${ORIGIN}/?room=K7QF` });
  const copied = track(t.room.copyInvite());
  await t.s.run(100);
  assert.deepEqual(t.shell.ops("copyInvite").map((m) => m.args), [{}], "the shell copies only the URL it minted");
  assert.deepEqual(copied.value, { copied: false, url: `${ORIGIN}/?room=K7QF` }, "so the game can show the link to copy by hand");
});

test("shareInvite asks the shell with the game's text only; outside a room invite calls reject NOT_IN_ROOM", async () => {
  const t = await hosting();
  t.shell.handlers.shareInvite = () => ok({ shared: true });
  const shared = track(t.room.shareInvite({ text: "Join my duel!" }));
  await t.s.run(100);
  assert.deepEqual(t.shell.ops("shareInvite").map((m) => m.args), [{ text: "Join my duel!" }]);
  assert.deepEqual(shared.value, { shared: true });
  const fresh = await initialised();
  await rejected(fresh.s, fresh.room.copyInvite(), "NOT_IN_ROOM", "copyInvite outside a room");
});

// ---------- the match: ready, start, readiness, play again ----------

test("Match lifecycle: setReady asks setReady; readiness comes from the room's player cards with allReady", async () => {
  const t = await hosting();
  t.shell.joined("room-k7qf", { players: [card(PID_A, 0, { you: true }), card(PID_B, 1)] });
  await t.s.run(50);
  t.shell.handlers.setReady = () => ok();
  const r = track(t.room.setReady(true));
  await t.s.run(50);
  assert.equal(r.state, "resolved");
  assert.deepEqual(t.shell.ops("setReady").map((m) => m.args), [{ ready: true }]);
  const seen: Obj[] = [];
  t.room.on("readiness", (e: Obj) => seen.push(e));
  t.s.parent.send({ type: "nf:room:player", event: "update", player: card(PID_B, 1, { ready: true }) });
  await t.s.run(50);
  t.s.parent.send({ type: "nf:room:player", event: "update", player: card(PID_A, 0, { you: true, ready: true }) });
  await t.s.run(50);
  assert.deepEqual(seen, [{ pid: PID_B, ready: true, allReady: false }, { pid: PID_A, ready: true, allReady: true }]);
});

test("start and playAgain are the host's ops; a guest's rejects HOST_ONLY, and an auto-start room's start NOT_ALLOWED", async () => {
  const h = await hosting();
  h.shell.handlers.start = () => ok();
  h.shell.handlers.playAgain = () => ok();
  const started = track(h.room.start());
  const again = track(h.room.playAgain());
  await h.s.run(100);
  assert.equal(started.state, "resolved");
  assert.equal(again.state, "resolved");
  assert.deepEqual(h.shell.ops("start").map((m) => m.args), [{}]);
  assert.deepEqual(h.shell.ops("playAgain").map((m) => m.args), [{}]);
  const g = await guest();
  g.shell.handlers.start = () => fail("HOST_ONLY");
  g.shell.handlers.playAgain = () => fail("HOST_ONLY");
  await rejected(g.s, g.room.start(), "HOST_ONLY", "a guest's start");
  await rejected(g.s, g.room.playAgain(), "HOST_ONLY", "a guest's playAgain");
  h.shell.handlers.start = () => fail("NOT_ALLOWED", false, { message: "This room starts by itself." });
  await rejected(h.s, h.room.start(), "NOT_ALLOWED", "start in a mode with start auto");
});

test("match events and endMatch work in a room made by mp.createRoom", async () => {
  const t = await hosting();
  t.shell.joined("room-k7qf", { players: [card(PID_A, 0, { you: true }), card(PID_B, 1)] });
  await t.s.run(50);
  const phases: string[] = [];
  t.room.on("match", (m: Obj) => phases.push(m.phase));
  t.s.parent.send({ type: "nf:room:match", phase: "started", minPlayers: 2, maxPlayers: 2 });
  await t.s.run(50);
  t.room.endMatch({ winner: PID_B, scores: { [PID_A]: 1, [PID_B]: 3 } });
  await t.s.run(50);
  assert.deepEqual(t.s.parent.messages("nf:room:result").map((m) => m.standings), [[{ pid: PID_B, rank: 1, score: 3 }, { pid: PID_A, rank: 2, score: 1 }]]);
  t.s.parent.send({ type: "nf:room:match", phase: "over", minPlayers: 2, maxPlayers: 2, results: [{ pid: PID_B, rank: 1, score: 3 }, { pid: PID_A, rank: 2, score: 1 }] });
  await t.s.run(50);
  assert.deepEqual(phases, ["started", "over"]);
});

// ---------- presence ----------

test("Presence: each player has a status, here for a seated player; mp.count asks count and gives {playing, rooms}", async () => {
  const t = await guest();
  for (const p of t.room.players) assert.equal(p.status, "here", `${p.id} is here`);
  t.shell.handlers.count = () => ok({ playing: 3, rooms: 1 });
  const n = track(t.mp.count({ mode: "duel" }));
  await t.s.run(50);
  assert.deepEqual(t.shell.ops("count").map((m) => m.args), [{ mode: "duel" }]);
  assert.deepEqual(n.value, { playing: 3, rooms: 1 });
});

// ---------- kick, report, block (through the shell, no token in the game) ----------

test("Kick: room.kick(pid, {ban?, hours?}) asks kick; a pid that can't be one is refused in the game", async () => {
  const t = await hosting();
  t.shell.handlers.kick = () => ok();
  for (const [opts, args] of [
    [undefined, { pid: PID_B }],
    [{ ban: "room" }, { pid: PID_B, ban: "room" }],
    [{ ban: "game", hours: 24 }, { pid: PID_B, ban: "game", hours: 24 }],
  ] as [Obj | undefined, Obj][]) {
    const k = track(opts === undefined ? t.room.kick(PID_B) : t.room.kick(PID_B, opts));
    await t.s.run(50);
    assert.equal(k.state, "resolved", JSON.stringify(opts));
    assert.deepEqual(t.shell.ops("kick").at(-1)!.args, args);
  }
  const before = t.shell.requests.length;
  await rejected(t.s, t.room.kick("someone"), "BAD_REQUEST", "kick of a non-pid");
  await rejected(t.s, t.room.kick(PID_B, { ban: "forever" }), "BAD_REQUEST", "an unknown ban");
  assert.equal(t.shell.requests.length, before);
  t.shell.handlers.kick = () => fail("HOST_ONLY");
  await rejected(t.s, t.room.kick(PID_B), "HOST_ONLY", "the server says who may kick");
  noUpTokens(t.s);
});

test("Kick: a kicked player's room closes with \"kicked\" and the same SDK can make a new room", async () => {
  const t = await guest();
  t.s.parent.send({ type: "nf:room:left", reason: "kicked" });
  await t.s.run(100);
  assert.deepEqual(t.s.named("closed").at(-1), ["kicked"]);
  const again = track(t.mp.createRoom({ mode: "duel" }));
  await t.s.run(100);
  assert.equal(again.state, "resolved", "the game goes on in the same frame");
  assert.equal(t.s.named("ready").length, 2);
});

// The reasons are the web's and reports take no note.
test("Report: room.report(pid, {reason}) asks report; an unknown reason or any note is refused in the game", async () => {
  const t = await hosting();
  t.shell.handlers.report = () => ok();
  const r = track(t.room.report(PID_B, { reason: "cheating" }));
  await t.s.run(50);
  assert.equal(r.state, "resolved");
  assert.deepEqual(t.shell.ops("report")[0]!.args, { pid: PID_B, reason: "cheating" });
  const before = t.shell.requests.length;
  await rejected(t.s, t.room.report(PID_B, { reason: "boring" }), "BAD_REQUEST", "an unknown reason");
  await rejected(t.s, t.room.report(PID_B, { reason: "other", note: "x" }), "BAD_REQUEST", "a note");
  assert.equal(t.shell.requests.length, before, "neither is asked");
  noUpTokens(t.s);
});

test("Block: mp.block and mp.unblock ask block and unblock with the pid", async () => {
  const t = await guest();
  t.shell.handlers.block = () => ok();
  t.shell.handlers.unblock = () => ok();
  const b = track(t.mp.block(PID_B));
  const u = track(t.mp.unblock(PID_B));
  await t.s.run(50);
  assert.equal(b.state, "resolved");
  assert.equal(u.state, "resolved");
  assert.deepEqual(t.shell.ops("block").map((m) => m.args), [{ pid: PID_B }]);
  assert.deepEqual(t.shell.ops("unblock").map((m) => m.args), [{ pid: PID_B }]);
});

// ---------- the whole friends' invite, as example game 1 calls it ----------

test("example 1's calls in order, start to finish, send only nf:room:* and nf:mp:req messages that validateControl accepts, and nothing token-shaped", async () => {
  const t = await hosting();
  for (const op of ["setReady", "start", "playAgain"]) t.shell.handlers[op] = () => ok();
  t.s.parent.global.navigator = { clipboard: { writeText: async () => {} } };
  const calls = [track(t.room.copyInvite()), track(t.room.setReady(true)), track(t.room.start())];
  await t.s.run(100);
  t.room.send("tap", { n: 1 });
  t.room.endMatch({ winner: PID_A });
  calls.push(track(t.room.playAgain()));
  await t.s.run(100);
  t.room.leave();
  await t.s.run(100);
  assert.deepEqual(calls.map((c) => c.state), ["resolved", "resolved", "resolved", "resolved"]);
  assert.deepEqual(t.s.parent.problems, []);
  for (const { msg } of t.s.parent.received) assert.ok(/^nf:(room|mp):/.test(msg.type), `${msg.type} is a bridge message`);
  noUpTokens(t.s);
});
