// Tests: mp lobbies.

import assert from "node:assert/strict";
import test from "node:test";
import { ERROR_CODES } from "../src/protocol/constants.ts";
import { createNimble, NimbleError } from "../src/multiplayer/nimble-multiplayer.ts";
import { setup, type Msg, type Setup } from "./support/parent.ts";

const INIT = {
  available: true,
  player: { id: "PLAYERAAAAAAAAAAAAAA", name: "Swift Otter", guest: false, signedIn: true, isOwner: false },
  launch: null,
  host: { kind: "site", origin: "https://nimblefox.ai" },
  capabilities: ["mp-rooms", "mp-lobbies"],
  modes: [{ id: "arena", start: "auto", lobby: "open", minPlayers: 2, maxPlayers: 4 }],
  sdk: "2.0.0",
};
const SUMMARY = { code: "K7QF", mode: "arena", players: 2, maxPlayers: 4, meta: { map: "desert" }, region: "fra", phase: "waiting", full: false, start: "auto" };
const ROOM_INFO = { roomId: "r_1", code: "K7QF", mode: "arena", access: "public", maxPlayers: 4, region: "fra", isHost: false, start: "auto" };

type Mp = Record<string, (...args: any[]) => Promise<any>>;

/** The SDK over the fake parent, `mp.init()` answered as available; every `nf:mp:req` is kept in `requests`. */
async function mpSetup(): Promise<{ s: Setup; mp: Mp; requests: Msg[]; answer(req: Msg, res: Record<string, unknown>): void }> {
  const s = await setup(createNimble);
  const requests: Msg[] = [];
  // frozen wire (protocol/control.ts checkMp): an nf:mp:res carries the negotiated
  // protocol, and its error the code's `retryable` from the error table.
  const answer = (req: Msg, res: Record<string, unknown>) => {
    const error = res.error as { code: string } | undefined;
    s.parent.send({ type: "nf:mp:res", id: req.id, ...res,
      ...(error ? { error: { retryable: (ERROR_CODES as Record<string, { retryable: boolean }>)[error.code]?.retryable, ...error } } : {}) });
  };
  s.parent.onMessage((msg) => {
    if (msg?.type !== "nf:mp:req") return;
    requests.push(msg);
    if (msg.op === "init") answer(msg, { ok: true, value: INIT });
  });
  const mp = (s.nimble as unknown as { mp: Mp }).mp;
  assert.equal(typeof mp?.init, "function", "createNimble() has mp (SDK 2.0)");
  const ready = mp.init();
  await s.run(50);
  assert.equal((await ready).available, true);
  return { s, mp, requests, answer };
}

/** Starts `call`, runs the clock until its request is up, answers it with `res`, and settles the promise. */
async function roundTrip(m: Awaited<ReturnType<typeof mpSetup>>, op: string, call: () => Promise<unknown>, res: Record<string, unknown>) {
  const before = m.requests.length;
  const pending = call();
  pending.catch(() => {});
  await m.s.run(50);
  const req = m.requests.slice(before).find((r) => r.op === op);
  assert.ok(req, `an nf:mp:req for ${op}: ${JSON.stringify(m.requests.slice(before))}`);
  assert.match(String(req.id), /^[A-Za-z0-9_-]{1,32}$/, "ids as the shell's hygiene takes them");
  // wire: an nf:mp:req carries the negotiated protocol too (protocol/control.ts checkMp).
  assert.deepEqual(Object.keys(req).sort(), ["args", "id", "op", "protocol", "type"], "exact keys only");
  m.answer(req, res);
  await m.s.run(50);
  return { req, result: await pending.then((value) => ({ value }), (error) => ({ error })) as { value?: any; error?: any } };
}

test("guard (passes today): the protocol keeps HOST_ONLY, RATE_LIMITED and NOT_ALLOWED with their retry rules", () => {
  assert.deepEqual([ERROR_CODES.HOST_ONLY?.retryable, ERROR_CODES.RATE_LIMITED?.retryable, ERROR_CODES.NOT_ALLOWED?.retryable], [false, true, false]);
});

test("BAD_META is a protocol error code, not retryable", () => {
  assert.equal((ERROR_CODES as Record<string, { retryable: boolean }>).BAD_META?.retryable, false);
});

test("mp.listRooms({mode, where, limit}) is one listRooms request and resolves the summaries as the shell gives them", async () => {
  const m = await mpSetup();
  const { req, result } = await roundTrip(m, "listRooms", () => m.mp.listRooms({ mode: "arena", where: { map: "desert" }, limit: 20 }),
    { ok: true, value: [SUMMARY] });
  assert.deepEqual(req.args, { mode: "arena", where: { map: "desert" }, limit: 20 });
  assert.deepEqual(result.value, [SUMMARY]);
});

test("mp.listRooms() with no options asks for every mode", async () => {
  const m = await mpSetup();
  const { req, result } = await roundTrip(m, "listRooms", () => m.mp.listRooms(), { ok: true, value: [] });
  assert.deepEqual([req.args, result.value], [{}, []]);
});

test("mp.quickPlay({mode, where}) is one quickPlay request and resolves RoomInfo", async () => {
  const m = await mpSetup();
  const { req, result } = await roundTrip(m, "quickPlay", () => m.mp.quickPlay({ mode: "arena", where: { map: "desert" } }),
    { ok: true, value: ROOM_INFO });
  assert.deepEqual(req.args, { mode: "arena", where: { map: "desert" } });
  assert.deepEqual(result.value, ROOM_INFO);
});

test("mp.createRoom({mode, access: public, meta}) sends the access and meta as given", async () => {
  const m = await mpSetup();
  const meta = { map: "desert", ranked: true, level: 3, title: `<b>"Bob's"</b> 🦊` };
  const { req, result } = await roundTrip(m, "createRoom", () => m.mp.createRoom({ mode: "arena", access: "public", meta }),
    { ok: true, value: { ...ROOM_INFO, isHost: true } });
  assert.deepEqual(req.args, { mode: "arena", access: "public", meta });
  assert.equal(result.value.isHost, true);
});

test("room.setMeta(meta) and room.setAccess(access) are the host's setMeta and setAccess requests", async () => {
  const m = await mpSetup();
  const room = m.s.nimble.room as unknown as Mp;
  const meta = await roundTrip(m, "setMeta", () => room.setMeta({ map: "forest", round: 2 }), { ok: true, value: { meta: { map: "forest", round: 2 } } });
  assert.deepEqual(meta.req.args, { meta: { map: "forest", round: 2 } });
  const access = await roundTrip(m, "setAccess", () => room.setAccess("private"), { ok: true, value: { access: "private" } });
  assert.deepEqual(access.req.args, { access: "private" });
});

test("mp.count({mode}) is one count request", async () => {
  const m = await mpSetup();
  const { req, result } = await roundTrip(m, "count", () => m.mp.count({ mode: "arena" }), { ok: true, value: { playing: 3, rooms: 2 } });
  assert.deepEqual([req.args, result.value], [{ mode: "arena" }, { playing: 3, rooms: 2 }]);
});

test("refusals reject with NimbleError: RATE_LIMITED with retryAfterMs, BAD_META with its field, one-open-room's reason, HOST_ONLY", async () => {
  const m = await mpSetup();
  const room = m.s.nimble.room as unknown as Mp;
  const limited = await roundTrip(m, "listRooms", () => m.mp.listRooms({ mode: "arena" }),
    { ok: false, error: { code: "RATE_LIMITED", message: "Too many requests.", retryAfterMs: 2_000 } });
  assert.ok(limited.result.error instanceof NimbleError, String(limited.result.error));
  assert.deepEqual([limited.result.error.code, limited.result.error.retryable, limited.result.error.retryAfterMs], ["RATE_LIMITED", true, 2_000]);

  const badMeta = await roundTrip(m, "createRoom", () => m.mp.createRoom({ mode: "arena", access: "public", meta: { map: "x".repeat(65) } }),
    { ok: false, error: { code: "BAD_META", message: "That room detail isn't allowed.", field: "map" } });
  const metaError = badMeta.result.error as Record<string, unknown>;
  assert.ok(badMeta.result.error instanceof NimbleError);
  assert.deepEqual([metaError.code, metaError.field, metaError.retryable], ["BAD_META", "map", false]);

  const second = await roundTrip(m, "createRoom", () => m.mp.createRoom({ mode: "arena", access: "public" }),
    { ok: false, error: { code: "NOT_ALLOWED", message: "You already host an open room.", reason: "one-open-room" } });
  assert.deepEqual([second.result.error?.code, second.result.error?.reason], ["NOT_ALLOWED", "one-open-room"]);

  const notHost = await roundTrip(m, "setMeta", () => room.setMeta({ map: "ice" }), { ok: false, error: { code: "HOST_ONLY", message: "Only the host can do that." } });
  assert.equal(notHost.result.error?.code, "HOST_ONLY");
});
