// Tests: mp servers.

import assert from "node:assert/strict";
import test from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { card, joinedMessage, PID_A, PID_B, setup } from "./support/parent.ts";
import { FakeShell, ORIGIN, fail, ok, track } from "./support/shell.ts";

type Obj = Record<string, any>;
const SUMMARY = [
  { id: "eu-1", name: "Europe 1", players: 3, maxPlayers: 16, region: "fra", status: "awake", meta: { season: 2 } },
  { id: "us-1", name: "America 1", players: 0, maxPlayers: 16, region: "iad", status: "asleep", meta: {} },
];
/** The shell's answer to joinServer: RoomInfo with its server, and the `?server=` link on its own host. */
const SERVER_INFO = {
  roomId: "srv-eu-1", code: "", mode: "world", access: "public", maxPlayers: 16, region: "fra", isHost: true, start: "auto",
  server: "eu-1", inviteUrl: `${ORIGIN}/?server=eu-1`,
};

async function initialised() {
  const s = await setup(sdk.createNimble);
  const shell = new FakeShell(s);
  const mp = s.nimble.mp as Obj;
  const room = s.nimble.room as Obj;
  const init = track(mp.init());
  await s.run(100);
  assert.equal(init.state, "resolved", "mp.init() resolves");
  return { s, shell, mp, room };
}
type T = Awaited<ReturnType<typeof initialised>>;

/** The shell seats A on eu-1 and forwards the room's joined, with its server. */
function servesServer(t: T, server: Obj = { id: "eu-1", stateVersion: 2 }, extra: Obj = {}) {
  t.shell.handlers.joinServer = (args) => {
    t.s.clock.setTimeout(() => {
      const msg = joinedMessage({ mode: "world", hostPid: PID_A, players: [card(PID_A, 0, { you: true }), card(PID_B, 1)], serverTime: t.s.clock.now() + 50_000, ...extra });
      t.s.parent.port.postMessage({ ...msg, room: { ...msg.room, id: SERVER_INFO.roomId }, server: { ...server, id: args.id } });
    }, 5);
    return ok({ ...SERVER_INFO, server: args.id });
  };
}
async function onServer(server?: Obj, extra?: Obj) {
  const t = await initialised();
  servesServer(t, server, extra);
  const joined = track(t.mp.joinServer("eu-1"));
  await t.s.run(100);
  assert.equal(joined.state, "resolved", `joinServer resolves: ${joined.error}`);
  return { ...t, info: joined.value as Obj };
}
const rejected = async (t: T, p: Promise<unknown>, code: string, what: string, runMs = 100) => {
  const r = track(p);
  await t.s.run(runMs);
  assert.equal(r.state, "rejected", `${what}: rejects`);
  assert.ok(r.error instanceof sdk.NimbleError, `${what}: a NimbleError, got ${r.error}`);
  assert.equal(r.error.code, code, `${what}: ${code}`);
  return r.error as Obj;
};
const push = (t: T, msg: Obj) => t.s.parent.send(msg);

test("guard (passes today): mp.listServers() asks listServers and resolves the shell's ServerSummary[] as they are", async () => {
  const t = await initialised();
  t.shell.handlers.listServers = () => ok(SUMMARY);
  const list = track(t.mp.listServers());
  await t.s.run(100);
  assert.deepEqual(t.shell.ops("listServers")[0]!.args, {});
  assert.deepEqual(list.value, SUMMARY);
});

test("mp.joinServer(id) resolves RoomInfo with its server; ready's info names the server; room.server is {id, keep, reset}", async () => {
  const t = await initialised();
  servesServer(t);
  const infos: Obj[] = [];
  t.room.on("ready", (info: Obj) => infos.push(info));
  const joined = track(t.mp.joinServer("eu-1"));
  await t.s.run(100);
  assert.deepEqual(t.shell.ops("joinServer")[0]!.args, { id: "eu-1" });
  assert.equal((joined.value as Obj).server, "eu-1");
  assert.equal(infos.length, 1, "ready once");
  assert.equal(infos[0]!.server, "eu-1", `ready's info: ${JSON.stringify(infos[0])}`);
  assert.equal(infos[0]!.mineVersion, undefined, "no mineVersion without a migration");
  const server = t.room.server as Obj;
  assert.equal(typeof server, "object", "room.server on a server");
  assert.equal(server?.id, "eu-1");
  for (const name of ["keep", "reset"]) assert.equal(typeof server?.[name], "function", `room.server.${name}`);
});

test("room.server is null in an ordinary room", async () => {
  const t = await initialised();
  t.shell.servesRooms();
  const made = track(t.mp.createRoom({ mode: "duel" }));
  await t.s.run(100);
  assert.equal(made.state, "resolved");
  assert.ok("server" in t.room, "room.server exists");
  assert.equal(t.room.server, null);
});

test("a waking server (SERVER_ASLEEP_RETRY waking) is asked again once, after retryAfterMs, by the SDK itself", async () => {
  const t = await initialised();
  servesServer(t);
  const serve = t.shell.handlers.joinServer!;
  let asked = 0;
  t.shell.handlers.joinServer = (args, msg) => (++asked === 1 ? fail("SERVER_ASLEEP_RETRY", true, { reason: "waking", retryAfterMs: 800 }) : serve(args, msg));
  const joined = track(t.mp.joinServer("eu-1"));
  await t.s.run(500);
  assert.equal(t.shell.ops("joinServer").length, 1, "not before retryAfterMs");
  assert.equal(joined.state, "pending");
  await t.s.run(600);
  assert.equal(t.shell.ops("joinServer").length, 2, "asked once more");
  assert.equal(joined.state, "resolved", `the retry seats: ${joined.error}`);
});

test("a second waking answer reaches the game (one retry only)", async () => {
  const t = await initialised();
  t.shell.handlers.joinServer = () => fail("SERVER_ASLEEP_RETRY", true, { reason: "waking", retryAfterMs: 300 });
  const e = await rejected(t, t.mp.joinServer("eu-1"), "SERVER_ASLEEP_RETRY", "still waking", 1_500);
  assert.equal(e.reason, "waking");
  assert.equal(t.shell.ops("joinServer").length, 2);
});

test("guard (passes today):: an updating server is refused to the game at once, with its reason and retryAfterMs, and not retried", async () => {
  const t = await initialised();
  t.shell.handlers.joinServer = () => fail("SERVER_ASLEEP_RETRY", true, { reason: "updating", retryAfterMs: 60_000 });
  const e = await rejected(t, t.mp.joinServer("eu-1"), "SERVER_ASLEEP_RETRY", "updating", 2_000);
  assert.deepEqual([e.reason, e.retryAfterMs, e.retryable], ["updating", 60_000, true]);
  assert.equal(t.shell.ops("joinServer").length, 1);
});

test("guard (passes today):: a visitor's joinServer is refused SIGN_IN_REQUIRED, as the shell says", async () => {
  const t = await initialised();
  t.shell.handlers.joinServer = () => fail("SIGN_IN_REQUIRED");
  await rejected(t, t.mp.joinServer("eu-1"), "SIGN_IN_REQUIRED", "a visitor");
});

test("nf:room:server raises room.on(\"saved\") and room.on(\"updating\", {inMs})", async () => {
  const t = await onServer();
  const seen: unknown[] = [];
  t.room.on("saved", (e: Obj) => seen.push(["saved", e]));
  t.room.on("updating", (e: Obj) => seen.push(["updating", e]));
  push(t, { type: "nf:room:server", event: "saved", at: 1_764_160_000_000 });
  push(t, { type: "nf:room:server", event: "updating", inMs: 1_800_000 });
  await t.s.run(100);
  assert.deepEqual(seen, [["saved", { at: 1_764_160_000_000 }], ["updating", { inMs: 1_800_000 }]]);
});

test("a drained server closes the room with \"updated\"", async () => {
  const t = await onServer();
  push(t, { type: "nf:room:left", reason: "updated" });
  await t.s.run(100);
  assert.deepEqual(t.s.named("closed").at(-1), ["updated"]);
});

test("migrate reaches the host's game; room.server.keep(shared) asks serverDecide keep with it, and resolves", async () => {
  const t = await onServer();
  const migrations: Obj[] = [];
  t.room.on("migrate", (m: Obj) => migrations.push(m));
  push(t, { type: "nf:room:server", event: "migrate", from: 1, to: 2, shared: { world: "old" }, mine: { hp: 3 } });
  await t.s.run(100);
  assert.deepEqual(migrations, [{ from: 1, to: 2, shared: { world: "old" }, mine: { hp: 3 } }]);
  t.shell.handlers.serverDecide = () => ok();
  const kept = track((t.room.server as Obj).keep({ world: "v2:old" }));
  await t.s.run(100);
  assert.deepEqual(t.shell.ops("serverDecide")[0]?.args, { decision: "keep", shared: { world: "v2:old" } });
  assert.equal(kept.state, "resolved");
});

test("keep() with no argument keeps the old world as it is; reset() asks reset; a refusal (STATE_FULL, HOST_ONLY) rejects", async () => {
  const t = await onServer();
  t.shell.handlers.serverDecide = (args) => (args.shared && JSON.stringify(args.shared).length > 100 ? fail("STATE_FULL") : ok());
  const server = t.room.server as Obj;
  assert.equal(typeof server?.keep, "function", "room.server.keep");
  track(server.keep());
  await t.s.run(50);
  assert.deepEqual(t.shell.ops("serverDecide").at(-1)?.args, { decision: "keep" });
  track(server.reset());
  await t.s.run(50);
  assert.deepEqual(t.shell.ops("serverDecide").at(-1)?.args, { decision: "reset" });
  await rejected(t, server.keep({ big: "x".repeat(200) }), "STATE_FULL", "a keep past the caps");
  t.shell.handlers.serverDecide = () => fail("HOST_ONLY");
  await rejected(t, server.reset(), "HOST_ONLY", "a guest's decision");
});

test("a returning player's ready carries mineVersion {from, to}, and their old mine as their own state", async () => {
  const t = await initialised();
  servesServer(t, { id: "eu-1", stateVersion: 2, mineVersion: { from: 1, to: 2 } }, { states: { [PID_A]: { xp: 3 } } });
  const infos: Obj[] = [];
  t.room.on("ready", (info: Obj) => infos.push(info));
  const joined = track(t.mp.joinServer("eu-1"));
  await t.s.run(100);
  assert.equal(joined.state, "resolved");
  assert.deepEqual(infos[0]?.mineVersion, { from: 1, to: 2 }, `ready's info: ${JSON.stringify(infos[0])}`);
  assert.deepEqual(t.room.me.state, { xp: 3 }, "the old mine comes back as this player's own state");
});

test("room.server's calls outside a server reject NOT_IN_ROOM without asking", async () => {
  const t = await onServer();
  const server = t.room.server as Obj;
  assert.equal(typeof server?.keep, "function", "room.server.keep");
  push(t, { type: "nf:room:left", reason: "updated" });
  await t.s.run(100);
  const before = t.shell.ops("serverDecide").length;
  await rejected(t, server.keep(), "NOT_IN_ROOM", "keep after the room closed");
  assert.equal(t.shell.ops("serverDecide").length, before);
});

// ---------- /63 (ruling) ----------

test("/63: an nf:room:server event the SDK doesn't know is no migrate", async () => {
  const t = await onServer();
  const seen: unknown[] = [];
  t.room.on("migrate", (e: Obj) => seen.push(e));
  push(t, { type: "nf:room:server", event: "renamed", from: 1, to: 2, shared: {}, mine: {} });
  await t.s.run(100);
  assert.deepEqual(seen, [], "no migrate for another event");
  push(t, { type: "nf:room:server", event: "migrate", from: 1, to: 2, shared: { w: 1 }, mine: {} });
  await t.s.run(100);
  assert.deepEqual(seen, [{ from: 1, to: 2, shared: { w: 1 }, mine: {} }], "migrate itself still reaches the game");
});

test("/63: joinServer's RoomInfo.isHost follows the room: the waker is the host once joined, and not after a host change", async () => {
  const t = await initialised();
  servesServer(t);
  const answer = t.shell.handlers.joinServer!;
  // The shell can't know at the ticket who the relay will elect, so it answers isHost false (mp-shell-ops.ts).
  t.shell.handlers.joinServer = (args, msg) => {
    const r = answer(args, msg) as Obj;
    return ok({ ...r.value, isHost: false });
  };
  const joined = track(t.mp.joinServer("eu-1"));
  await t.s.run(100);
  assert.equal(joined.state, "resolved", `joinServer resolves: ${joined.error}`);
  const info = joined.value as Obj;
  assert.equal(info.isHost, true, "joined says A (this player) hosts");
  push(t, { type: "nf:room:host", pid: PID_B });
  await t.s.run(100);
  assert.equal(info.isHost, false, "B hosts now");
});
