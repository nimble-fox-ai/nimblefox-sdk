// Tests: net json.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { createNimble } from "../src/multiplayer/nimble-multiplayer.ts";
import { GOLDEN_DIR, readVectors } from "./support/vectors.ts";
import { concat, readAcks, SERVER } from "./support/codec.ts";
import { joinedRoom, type Setup } from "./support/parent.ts";

type Obj = Record<string, any>;

const vectors = readVectors("payload.jsonl");
const rawSchema = (name: string): Obj => {
  const inline = vectors.find((v) => v.op === "schema" && v.name === name);
  return inline ? inline.schema : JSON.parse(readFileSync(join(GOLDEN_DIR, "codegen", name, "schema.json"), "utf8"));
};

const RELIABLE = 1;
const LATEST_WINS = 2;
const COMPRESSED = 4;
const JSON_FLAG = 8;
const utf8 = (s: string) => new TextEncoder().encode(s);
const le = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => Math.floor(n / 2 ** (8 * i)) & 0xff);

/** A down frame from the server with these flags (header; bit 3 is `json`). */
const frame = (kind: number, flags: number, channel: number, seq: number, payload: Uint8Array) =>
  concat([kind, flags], le(channel, 2), le(seq, 4), le(SERVER, 2), payload);

/** 24-byte header, baseTick 0, then state's and private's JSON. */
function jsonSnapshotPayload(s: { tick: number; ackSeq?: number; serverTimeMs?: number; state: unknown; private?: unknown }) {
  const state = utf8(JSON.stringify(s.state));
  const head = new DataView(new ArrayBuffer(24));
  head.setUint32(0, s.tick, true);
  head.setUint32(8, s.ackSeq ?? 0, true);
  head.setFloat64(12, s.serverTimeMs ?? 1_000_000 + s.tick * 50, true);
  head.setUint32(20, state.length, true);
  return concat(new Uint8Array(head.buffer), state, "private" in s ? utf8(JSON.stringify(s.private)) : []);
}
const rawSnapshotPayload = (tick: number, state: Uint8Array, rest: Uint8Array = new Uint8Array(0)) => {
  const head = new DataView(new ArrayBuffer(24));
  head.setUint32(0, tick, true);
  head.setFloat64(12, 1_000_000 + tick * 50, true);
  head.setUint32(20, state.length, true);
  return concat(new Uint8Array(head.buffer), state, rest);
};
const jsonEventPayload = (event: string, data: unknown) => concat([event.length], utf8(event), utf8(JSON.stringify(data)));

const jsonSnapshot = (payload: Uint8Array, compressed = false) =>
  frame(4, LATEST_WINS | JSON_FLAG | (compressed ? COMPRESSED : 0), 1, 0, compressed ? new Uint8Array(deflateRawSync(payload)) : payload);
const jsonEvent = (seq: number, payload: Uint8Array, compressed = false) =>
  frame(2, RELIABLE | JSON_FLAG | (compressed ? COMPRESSED : 0), 2, seq, compressed ? new Uint8Array(deflateRawSync(payload)) : payload);

async function room(schema?: Obj) {
  const s = await joinedRoom(createNimble, { connect: schema ? { schema } : {} });
  const snapshots: Obj[] = [];
  const netEvents: Obj[] = [];
  s.nimble.net.on("snapshot", (x: Obj) => snapshots.push(x));
  s.nimble.net.on("event", (x: Obj) => netEvents.push(x));
  return Object.assign(s, { snapshots, netEvents });
}

const acked = (s: Setup, channel: number) =>
  s.parent.frames.filter((f) => f.frame.kind === 5).flatMap((f) => readAcks(f.frame.payload).filter((e) => e.channel === channel).map((e) => e.upToSeq));

/** The paths of every object or array in `v` that isn't frozen. */
function unfrozen(v: unknown, path: string, out: string[] = []): string[] {
  if (v === null || typeof v !== "object") return out;
  if (!Object.isFrozen(v)) out.push(path);
  for (const [k, x] of Object.entries(v)) unfrozen(x, `${path}.${k}`, out);
  return out;
}

const STATE = { round: 2, players: { p1: { x: 1.5, y: -2, tags: ["a", "b"] }, p2: { x: 0, y: 0, tags: [] } }, log: [[1, "x"], [2, "y"]], note: "é 😀" };
const PRIVATE = { hand: ["c3", "h9"], score: { won: 1 } };

test("without a schema, a JSON full snapshot raises net snapshot {tick, serverTimeMs, ackSeq, state, private}; latest()/private(); acked on channel 1", async () => {
  const s = await room();
  s.parent.sendFrame(jsonSnapshot(jsonSnapshotPayload({ tick: 12, ackSeq: 3, serverTimeMs: 2000400.25, state: STATE, private: PRIVATE })));
  await s.run(150);
  assert.equal(s.snapshots.length, 1, `one snapshot raised (dropped: ${s.nimble.debug.dropped})`);
  const got = s.snapshots[0];
  assert.deepEqual({ tick: got.tick, ackSeq: got.ackSeq, serverTimeMs: got.serverTimeMs }, { tick: 12, ackSeq: 3, serverTimeMs: 2000400.25 });
  assert.deepEqual(got.state, STATE);
  assert.deepEqual(got.private, PRIVATE);
  assert.deepEqual(s.nimble.net.latest(), STATE);
  assert.deepEqual(s.nimble.net.private(), PRIVATE);
  assert.ok(acked(s, 1).includes(12), `tick 12 acked (${acked(s, 1)})`);
  // the next one, without private and compressed, replaces it
  s.parent.sendFrame(jsonSnapshot(jsonSnapshotPayload({ tick: 13, state: { round: 3 } }), true));
  await s.run(150);
  assert.equal(s.snapshots.length, 2, "the compressed one is raised too");
  assert.deepEqual(s.snapshots[1].state, { round: 3 });
  assert.equal(s.snapshots[1].private, undefined, "no private when the payload ends after state");
  assert.deepEqual(s.nimble.net.latest(), { round: 3 });
  assert.ok(acked(s, 1).includes(13));
  assert.deepEqual(s.parent.problems, []);
});

test("a delivered JSON snapshot is frozen all the way down (as binary ones): a game's write throws", async () => {
  const s = await room();
  s.parent.sendFrame(jsonSnapshot(jsonSnapshotPayload({ tick: 5, state: STATE, private: PRIVATE })));
  await s.run(150);
  assert.equal(s.snapshots.length, 1, `raised (dropped: ${s.nimble.debug.dropped})`);
  const got = s.snapshots[0];
  assert.deepEqual(unfrozen(got, "snapshot"), [], "the snapshot, state and private");
  assert.deepEqual(unfrozen(s.nimble.net.latest(), "latest()"), []);
  assert.deepEqual(unfrozen(s.nimble.net.private(), "private()"), []);
  assert.throws(() => {
    got.state.players.p1.x = 99;
  }, TypeError);
  assert.throws(() => {
    got.state.log.push([3, "z"]);
  }, TypeError);
  assert.equal(s.nimble.net.latest().players.p1.x, 1.5);
});

test("JSON events (without a schema, and undeclared ones with a schema) raise net event {event, data} once each, in order, acked by seq on channel 2", async () => {
  const s = await room();
  s.parent.sendFrame(jsonEvent(1, jsonEventPayload("chat", { text: "hi", n: 2 })));
  s.parent.sendFrame(jsonEvent(1, jsonEventPayload("chat", { text: "again" }))); // a duplicate seq
  s.parent.sendFrame(jsonEvent(2, jsonEventPayload("boom", null), true));
  await s.run(150);
  assert.deepEqual(s.netEvents.map((e) => ({ event: e.event, data: e.data })), [
    { event: "chat", data: { text: "hi", n: 2 } },
    { event: "boom", data: null },
  ]);
  assert.ok(acked(s, 2).includes(2), `seq 2 acked on channel 2 (${acked(s, 2)})`);

  const t = await room(rawSchema("snap")); // declares ping and note
  t.parent.sendFrame(jsonEvent(1, jsonEventPayload("chat", ["a", 1, true])));
  await t.run(150);
  assert.deepEqual(t.netEvents.map((e) => ({ event: e.event, data: e.data })), [{ event: "chat", data: ["a", 1, true] }], "an undeclared event in a schema'd room");
  assert.ok(acked(t, 2).includes(1));
  assert.deepEqual([...s.parent.problems, ...t.parent.problems], []);
});

test("a form the room's schema rules out is dropped and counted (a JSON snapshot with a schema, a JSON declared event, binary without a schema); later frames still arrive", async () => {
  const t = await room(rawSchema("snap"));
  let dropped = t.nimble.debug.dropped;
  t.parent.sendFrame(jsonSnapshot(jsonSnapshotPayload({ tick: 4, state: { tick: 4 } })));
  await t.run(150);
  assert.deepEqual([t.snapshots.length, t.nimble.debug.dropped - dropped], [0, 1], "a JSON snapshot in a schema'd room: dropped, counted");
  assert.deepEqual(acked(t, 1), [], "never acked");
  dropped = t.nimble.debug.dropped;
  t.parent.sendFrame(jsonEvent(1, jsonEventPayload("ping", { n: 7 })));
  await t.run(50);
  assert.deepEqual([t.netEvents.length, t.nimble.debug.dropped - dropped], [0, 1], "a declared event in JSON: dropped, counted");
  t.parent.sendFrame(jsonEvent(2, jsonEventPayload("chat", 1)));
  await t.run(150);
  assert.deepEqual(t.netEvents.map((e) => e.event), ["chat"], "the next (undeclared) JSON event is raised");

  const s = await room();
  dropped = s.nimble.debug.dropped;
  // a binary full snapshot and event (layouts, no json flag) mean nothing without a schema
  s.parent.sendFrame(frame(4, LATEST_WINS, 1, 0, rawSnapshotPayload(6, Uint8Array.of(0x00))));
  s.parent.sendFrame(frame(2, RELIABLE, 2, 1, concat([4], utf8("ping"), [7, 0])));
  await s.run(150);
  assert.deepEqual([s.snapshots.length, s.netEvents.length, s.nimble.debug.dropped - dropped], [0, 0, 2], "binary frames without a schema: dropped, counted");
  s.parent.sendFrame(jsonSnapshot(jsonSnapshotPayload({ tick: 7, state: { ok: true } })));
  await s.run(150);
  assert.deepEqual(s.snapshots.map((x) => x.state), [{ ok: true }], "the next JSON snapshot is raised");
});

test("JSON frames that don't decode are dropped and counted, never acked, and change nothing; the next good one is raised", async () => {
  const deep = (n: number) => "[".repeat(n) + "]".repeat(n);
  const bad: [string, Uint8Array][] = [
    ["invalid JSON", jsonSnapshot(rawSnapshotPayload(20, utf8('{"a":')))],
    ["bytes after the value", jsonSnapshot(rawSnapshotPayload(21, utf8('{"a":1} x')))],
    ["invalid UTF-8", jsonSnapshot(rawSnapshotPayload(22, Uint8Array.of(0x22, 0xc0, 0xaf, 0x22)))],
    ["a byte order mark", jsonSnapshot(rawSnapshotPayload(23, Uint8Array.of(0xef, 0xbb, 0xbf, 0x7b, 0x7d)))],
    ["depth 65", jsonSnapshot(rawSnapshotPayload(24, utf8(deep(65))))],
    ["a number past double", jsonSnapshot(rawSnapshotPayload(25, utf8("1e400")))],
    ["private isn't JSON", jsonSnapshot(rawSnapshotPayload(26, utf8("{}"), utf8("{")))],
    ["an empty state", jsonSnapshot(rawSnapshotPayload(27, new Uint8Array(0)))],
    ["a JSON delta (kind 3)", frame(3, LATEST_WINS | JSON_FLAG, 1, 0, jsonSnapshotPayload({ tick: 28, state: {} }))],
    ["a JSON event that isn't JSON", jsonEvent(1, concat([4], utf8("chat"), utf8("{")))],
    ["a JSON event with an empty type", jsonEvent(2, concat([0], utf8("{}")))],
    ["a compressed stream that's broken", frame(4, LATEST_WINS | JSON_FLAG | COMPRESSED, 1, 0, Uint8Array.of(0x07))],
  ];
  const s = await room();
  const failures: string[] = [];
  for (const [what, f] of bad) {
    const dropped = s.nimble.debug.dropped;
    s.parent.sendFrame(f);
    await s.run(150);
    if (s.snapshots.length || s.netEvents.length || s.nimble.debug.dropped !== dropped + 1)
      failures.push(`${what}: raised ${s.snapshots.length + s.netEvents.length}, dropped +${s.nimble.debug.dropped - dropped}`);
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(acked(s, 1), [], "nothing acked");
  s.parent.sendFrame(jsonSnapshot(jsonSnapshotPayload({ tick: 30, state: { depth: JSON.parse(deep(63)) } })));
  s.parent.sendFrame(jsonEvent(3, jsonEventPayload("chat", "ok")));
  await s.run(150);
  assert.equal(s.snapshots.length, 1, `the good snapshot after them (depth 64) is raised (dropped: ${s.nimble.debug.dropped})`);
  assert.deepEqual(s.netEvents.map((e) => e.data), ["ok"], "and the good event");
  assert.ok(acked(s, 1).includes(30));
  assert.deepEqual(s.parent.problems, []);
});
