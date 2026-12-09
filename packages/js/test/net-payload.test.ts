// Tests: net payload.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { deflateRawSync } from "node:zlib";
import { createNimble } from "../src/multiplayer/nimble-multiplayer.ts";
import { encodeSnapshotPayload, parseSchema } from "./support/protocol.ts";
import { bytesFrom, expandValue, GOLDEN_DIR, hexToBytes, plain, readVectors, type Vector } from "./support/vectors.ts";
import { batch, downFrame, encodeFields, encodePartialFields, eventPayload, hex, readAcks, snapshotPayload, type Node } from "./support/codec.ts";
import { joinedMessage, joinedRoom, setup, type Setup } from "./support/parent.ts";

type Obj = Record<string, any>;
type Base = { tick: number; state: unknown; private?: unknown };

const vectors = readVectors("payload.jsonl");

/** A vector's raw schema.json: a `schema` line of payload.jsonl or a golden codegen case (vectors/README.md). */
function rawSchema(name: string): Obj {
  const inline = vectors.find((v) => v.op === "schema" && v.name === name);
  return inline ? inline.schema : JSON.parse(readFileSync(join(GOLDEN_DIR, "codegen", name, "schema.json"), "utf8"));
}
const fields = (raw: Obj, block: string) => (raw[block] ?? {}) as Record<string, Node>;

/** The full snapshot (kind 4, channel 1, latest-wins) of `snap`, as a host sends it. */
function fullFrame(raw: Obj, snap: Base & { ackSeq?: number; serverTimeMs?: number }) {
  return downFrame({
    kind: 4,
    channel: 1,
    latestWins: true,
    payload: snapshotPayload({
      tick: snap.tick,
      ackSeq: snap.ackSeq ?? 0,
      serverTimeMs: snap.serverTimeMs ?? 1_000_000 + snap.tick * 50,
      state: encodePartialFields(fields(raw, "state"), snap.state, raw.lists),
      private: "private" in snap ? encodePartialFields(fields(raw, "private"), snap.private, raw.lists) : undefined,
    }),
  });
}

const snapshotFrame = (kind: 3 | 4, payload: Uint8Array, compressed = false) => downFrame({ kind, channel: 1, latestWins: true, compressed, payload });
const eventFrame = (seq: number, payload: Uint8Array, compressed = false) => downFrame({ kind: 2, channel: 2, reliable: true, seq, compressed, payload });

async function level2(raw: Obj) {
  const s = await joinedRoom(createNimble, { connect: { schema: raw } });
  const snapshots: Obj[] = [];
  const netEvents: Obj[] = [];
  s.nimble.net.on("snapshot", (x: Obj) => snapshots.push(x));
  s.nimble.net.on("event", (x: Obj) => netEvents.push(x));
  return Object.assign(s, { snapshots, netEvents });
}

/** Every `upToSeq` the SDK acked on `channel`, in order. */
const acked = (s: Setup, channel: number) =>
  s.parent.frames.filter((f) => f.frame.kind === 5).flatMap((f) => readAcks(f.frame.payload).filter((e) => e.channel === channel).map((e) => e.upToSeq));

/** Sends `base` as a full snapshot and waits for its ack (the host deltas only against acked ticks). */
async function holdBase(s: Setup, raw: Obj, base: Base) {
  s.parent.sendFrame(fullFrame(raw, base));
  await s.run(150);
  assert.ok(acked(s, 1).includes(base.tick), `the base's tick ${base.tick} was acked (${acked(s, 1)})`);
}

/** Sends a snapshot frame and waits for the SDK to ack its tick (so the host may delta against it). */
async function sendAcked(s: Setup, frame: Uint8Array, tick: number) {
  s.parent.sendFrame(frame);
  await s.run(150);
  assert.ok(acked(s, 1).includes(tick), `tick ${tick} was acked (${acked(s, 1)})`);
}

/**
 * A schema with `bytes(n)` fields (; the golden `party` schema has `badge: bytes(64)`), and its snapshots,
 * written by hand: the state fields in name order are blob, hp, p, so a delta changing only hp is `changed` 0b010,
 * `present` 0b111, then hp's byte; it ends after `state`, so `private` is as in its base.
 */
const BYTES: Obj = {
  format: 1,
  inputs: { v: "int(0, 10)" },
  state: { hp: "int(0, 100)", blob: "bytes(8)", p: { object: { x: "int(0, 100)" } } },
  private: { key: "bytes(4)" },
  events: { ping: { n: "int(0, 1000)" }, fat: { a: "bytes(16384)", b: "bytes(16384)" } },
};
const BYTES_STATE = (hp: number) => ({ blob: Uint8Array.of(1, 2, 3), hp, p: { x: 5 } });
const BYTES_PRIVATE = { key: Uint8Array.of(9, 9) };
const bytesPayload = (tick: number) =>
  snapshotPayload({ tick, ackSeq: 0, serverTimeMs: 1_000_000 + tick * 50, state: encodePartialFields(fields(BYTES, "state"), BYTES_STATE(50)), private: encodePartialFields(fields(BYTES, "private"), BYTES_PRIVATE) });
const bytesDeltaPayload = (tick: number, baseTick: number, hp: number) =>
  snapshotPayload({ tick, baseTick, ackSeq: 0, serverTimeMs: 1_000_000 + tick * 50, state: Uint8Array.of(0b010, 0b111, hp) });
const bytesFull = (tick: number) => snapshotFrame(4, bytesPayload(tick));
const bytesDelta = (tick: number, baseTick: number, hp: number) => snapshotFrame(3, bytesDeltaPayload(tick, baseTick, hp));

/** A raised snapshot against a decodeSnapshot vector's `expect`; `latest()` and `private()` follow it. */
function sameSnapshot(s: Setup, got: Obj | undefined, expect: Obj, label: string) {
  assert.ok(got, `${label}: a snapshot was raised`);
  const want = expandValue(expect) as Obj;
  assert.deepEqual({ tick: got.tick, ackSeq: got.ackSeq, serverTimeMs: got.serverTimeMs }, { tick: want.tick, ackSeq: want.ackSeq, serverTimeMs: want.serverTimeMs }, label);
  assert.deepEqual(plain(got.state), plain(want.state), `${label}: state`);
  assert.deepEqual(plain(s.nimble.net.latest()), plain(want.state), `${label}: latest()`);
  if ("private" in want) {
    assert.deepEqual(plain(got.private), plain(want.private), `${label}: private`);
    assert.deepEqual(plain(s.nimble.net.private()), plain(want.private), `${label}: private()`);
  } else assert.equal(got.private, undefined, `${label}: no private`);
}

/** Runs `each` for every picked vector in a fresh SDK and reports every failure at once. */
async function eachVector(picked: Vector[], each: (v: Vector) => Promise<void>) {
  assert.ok(picked.length > 0, "vectors were picked");
  const failures: string[] = [];
  for (const v of picked) {
    try {
      await each(v);
    } catch (e) {
      failures.push(`${v.id} ${v.note ?? ""}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  assert.deepEqual(failures, [], `${failures.length} of ${picked.length} vectors failed`);
}

// ---- the oracle ----------------------------------------------------------------------------------------------------

test("test-support/codec.ts encodes every full snapshot, event and input of payload.jsonl byte for byte (the oracle's own check)", () => {
  let n = 0;
  for (const v of vectors) {
    if (v.expect?.throws || !["encodeSnapshot", "encodeEvent", "encodeInput"].includes(v.op) || v.base) continue;
    const raw = rawSchema(v.schemaRef);
    let got: string, want: string = v.expect.hex;
    if (v.op === "encodeSnapshot") {
      got = hex(fullFrame(raw, expandValue(v.snapshot) as Base).subarray(10)); // after the 10-byte down header
    } else if (v.op === "encodeEvent") got = hex(eventPayload(v.event, encodeFields(raw.events[v.event], expandValue(v.data), raw.lists)));
    else {
      got = hex(encodeFields(fields(raw, "inputs"), expandValue(v.input), raw.lists));
      want = want.slice(16); // after [seq u32][tick u32]
    }
    assert.equal(got, want, `${v.id} ${v.note ?? ""}`);
    n++;
  }
  assert.ok(n >= 15, `${n} vectors checked`);
});

// ---- full snapshots (kind 4) ---------------------------------------------------------------------------------------

test("full snapshots (payload.jsonl) through the receive path: presence bitmaps, optional private; refused ones are dropped and counted, never acked", async () => {
  await eachVector(vectors.filter((v) => v.op === "decodeSnapshot" && v.kind === 4), async (v) => {
    const s = await level2(rawSchema(v.schemaRef));
    const dropped = s.nimble.debug.dropped;
    s.parent.sendFrame(snapshotFrame(4, hexToBytes(v.hex)));
    await s.run(150);
    if (v.expect.ok) {
      assert.equal(s.snapshots.length, 1);
      sameSnapshot(s, s.snapshots[0], v.expect, v.id);
      assert.ok(acked(s, 1).includes(v.expect.tick), `acked ${v.expect.tick}`);
    } else {
      assert.equal(s.snapshots.length, 0, "no snapshot raised");
      assert.equal(s.nimble.debug.dropped, dropped + 1, "dropped and counted");
      assert.deepEqual(acked(s, 1), [], "nothing acked");
    }
    assert.deepEqual(s.parent.problems, []);
  });
});

// ---- deltas (kind 3) against the snapshots the SDK acked --------------------------------------------------------

test("delta snapshots (payload.jsonl): against the base the SDK acked, each delta decodes as the vector says; refused ones change nothing", async () => {
  await eachVector(vectors.filter((v) => v.op === "decodeSnapshot" && v.kind === 3 && v.base), async (v) => {
    const raw = rawSchema(v.schemaRef);
    const base = expandValue(v.base) as Base;
    const s = await level2(raw);
    await holdBase(s, raw, base);
    const dropped = s.nimble.debug.dropped;
    s.parent.sendFrame(snapshotFrame(3, hexToBytes(v.hex)));
    await s.run(150);
    if (v.expect.ok) {
      assert.equal(s.snapshots.length, 2);
      sameSnapshot(s, s.snapshots[1], v.expect, v.id);
      assert.ok(acked(s, 1).includes(v.expect.tick), `acked ${v.expect.tick}`);
    } else {
      assert.equal(s.snapshots.length, 1, `no snapshot raised for a refused delta (${v.expect.code})`);
      assert.equal(s.nimble.debug.dropped, dropped + 1, "dropped and counted");
      assert.deepEqual(plain(s.nimble.net.latest()), plain(base.state), "latest() is still the base");
      assert.deepEqual(acked(s, 1).filter((t) => t > base.tick), [], "no tick past the base is acked");
    }
    assert.deepEqual(s.parent.problems, []);
  });
});

test("deltas: the SDK keeps the snapshots it acked as baselines, not only the newest (the host deltas against the newest ack it has seen)", async () => {
  const raw = rawSchema("snap");
  // the deltas of payload.jsonl against one base at tick 2, ticks 5, 6, …: by the time each arrives the SDK has acked
  // the one before, yet the host (which hasn't seen that ack) still sends it against tick 2
  const run = vectors.filter((v) => v.op === "decodeSnapshot" && v.kind === 3 && v.expect.ok && v.schemaRef === "snap" && v.base?.tick === 2);
  const base = expandValue(run[0].base) as Base;
  const same = run.filter((v) => JSON.stringify(v.base) === JSON.stringify(run[0].base)).sort((a, b) => a.expect.tick - b.expect.tick);
  const chain = same.filter((v, i) => i === 0 || v.expect.tick > same[i - 1].expect.tick);
  assert.ok(chain.length >= 8, `${chain.length} deltas against tick 2`);
  const s = await level2(raw);
  await holdBase(s, raw, base);
  for (const [i, v] of chain.entries()) {
    if (i > 0) assert.ok(acked(s, 1).includes(chain[i - 1].expect.tick), `tick ${chain[i - 1].expect.tick} was acked before ${v.expect.tick} arrived`);
    s.parent.sendFrame(snapshotFrame(3, hexToBytes(v.hex)));
    await s.run(150);
    sameSnapshot(s, s.snapshots[i + 1], v.expect, `${v.id} (tick ${v.expect.tick} against 2)`);
  }
  assert.equal(s.snapshots.length, chain.length + 1);
  assert.equal(acked(s, 1).at(-1), chain.at(-1)!.expect.tick);
});

test("missing_baseline: a delta against a tick the SDK doesn't hold is dropped and counted, never acked; the SDK waits for a full snapshot and goes on from it", async () => {
  const raw = rawSchema("snap");
  const s = await level2(raw);
  const dropped = s.nimble.debug.dropped;
  const orphan = vectors.find((v) => v.op === "decodeSnapshot" && v.expect.code === "missing_baseline" && !v.base)!; // tick 5 against 2
  s.parent.sendFrame(snapshotFrame(3, hexToBytes(orphan.hex)));
  await s.run(300);
  assert.equal(s.snapshots.length, 0, "nothing raised");
  assert.equal(s.nimble.debug.dropped, dropped + 1, "dropped and counted");
  assert.equal(s.nimble.net.latest(), undefined);
  assert.deepEqual(acked(s, 1), [], "the orphan's tick is never acked");
  // the next full snapshot (payload.jsonl's whole frame, tick 12) is raised and acked, and deltas against it decode
  const full = vectors.find((v) => v.op === "frame" && v.expect.header.kind === 4 && !v.expect.header.compressed)!;
  s.parent.sendFrame(hexToBytes(full.hex));
  await s.run(150);
  assert.equal(s.snapshots.length, 1);
  sameSnapshot(s, s.snapshots[0], full.expect.payload, full.id);
  assert.deepEqual(acked(s, 1).filter((t) => t !== 12), [], "only tick 12 is acked");
  assert.ok(acked(s, 1).includes(12));
});

// ---- compressed down frames (flag bit 2) -------------------------------------------------------------------------

const downFrames = vectors.filter((v) => v.op === "frame" && v.direction === "down");

test("whole down frames (payload.jsonl): plain and compressed full snapshots, a compressed delta", async () => {
  await eachVector(downFrames.filter((v) => v.expect.header.kind !== 2), async (v) => {
    const raw = rawSchema(v.schemaRef);
    const s = await level2(raw);
    if (v.base) await holdBase(s, raw, expandValue(v.base) as Base);
    const before = s.snapshots.length;
    s.parent.sendFrame(hexToBytes(v.hex));
    await s.run(150);
    assert.equal(s.snapshots.length, before + 1);
    sameSnapshot(s, s.snapshots.at(-1), v.expect.payload, v.id);
    assert.deepEqual(s.parent.problems, []);
  });
});

test("whole down frames (payload.jsonl): a plain event (seq 1) and a compressed one (seq 2), raised in order", async () => {
  const frames = downFrames.filter((v) => v.expect.header.kind === 2).sort((a, b) => a.expect.header.seq - b.expect.header.seq);
  assert.ok(frames.length >= 2 && frames.some((v) => v.expect.header.compressed));
  const s = await level2(rawSchema(frames[0].schemaRef));
  for (const v of frames) s.parent.sendFrame(hexToBytes(v.hex));
  await s.run(150);
  const want = frames.map((v) => plain(expandValue({ event: v.expect.payload.event, data: v.expect.payload.data })));
  assert.deepEqual(s.netEvents.map((e) => plain({ event: e.event, data: e.data })), want);
  assert.equal(acked(s, 2).at(-1), frames.at(-1)!.expect.header.seq);
  assert.deepEqual(s.parent.problems, []);
});

test("compressed: a raw-DEFLATE snapshot (node:zlib) raises exactly what its plain payload raises", async () => {
  const raw = rawSchema("net");
  const full = vectors.find((v) => v.op === "decodeSnapshot" && v.schemaRef === "net" && v.kind === 4 && v.expect.ok && "private" in v.expect)!;
  for (const level of [0, 1, 9]) {
    const s = await level2(raw);
    s.parent.sendFrame(snapshotFrame(4, Uint8Array.from(deflateRawSync(hexToBytes(full.hex), { level })), true));
    await s.run(150);
    assert.equal(s.snapshots.length, 1, `level ${level}`);
    sameSnapshot(s, s.snapshots[0], full.expect, `deflate level ${level}`);
  }
});

test("compressed: a stream inflatePayload refuses (payload.jsonl: over 64 KiB, a bomb, broken streams) is dropped and counted, with no event", async () => {
  const raw = rawSchema("snap");
  await eachVector(vectors.filter((v) => v.op === "inflate" && !v.expect.ok && v.maxBytes === undefined), async (v) => {
    const s = await level2(raw);
    const dropped = s.nimble.debug.dropped;
    const stream = v.bytes ? bytesFrom(v.bytes) : hexToBytes(v.hex);
    s.parent.sendFrame(snapshotFrame(4, stream, true));
    s.parent.sendFrame(eventFrame(1, stream, true));
    await s.run(150);
    assert.deepEqual([s.snapshots.length, s.netEvents.length], [0, 0], `${v.expect.code}: nothing raised`);
    assert.equal(s.nimble.debug.dropped, dropped + 2, "both dropped and counted");
  });
});

// ---- events (kind 2, reliable, channel 2) ------------------------------------------------------------------------

test("events (payload.jsonl) through the receive path: net raises event {event, data}; refused ones are dropped and counted", async () => {
  await eachVector(vectors.filter((v) => v.op === "decodeEvent"), async (v) => {
    const s = await level2(rawSchema(v.schemaRef));
    const dropped = s.nimble.debug.dropped;
    s.parent.sendFrame(eventFrame(1, hexToBytes(v.hex)));
    await s.run(50);
    if (v.expect.ok) assert.deepEqual(s.netEvents.map((e) => plain({ event: e.event, data: e.data })), [plain(expandValue({ event: v.expect.event, data: v.expect.data }))]);
    else {
      assert.deepEqual(s.netEvents, [], "nothing raised");
      assert.equal(s.nimble.debug.dropped, dropped + 1, "dropped and counted");
    }
  });
});

test("events: delivered once each, in seq order with everything else, never skipped by latest-wins draining; acked by seq on channel 2", async () => {
  const raw = rawSchema("snap");
  const ping = (seq: number, n: number) => eventFrame(seq, eventPayload("ping", encodeFields(raw.events.ping, { n })));
  const state = (expandValue(vectors.find((v) => v.op === "decodeSnapshot" && v.kind === 3 && v.base)!.base) as Base).state;
  const s = await level2(raw);
  const seen: string[] = [];
  s.nimble.net.on("event", (e: Obj) => seen.push(`${e.event} ${e.data.n}`));
  s.nimble.net.on("snapshot", (x: Obj) => seen.push(`snapshot ${x.tick}`));
  // all of this arrives between two frames (one drain)
  s.parent.sendFrame(ping(1, 10));
  s.parent.sendFrame(fullFrame(raw, { tick: 3, state }));
  s.parent.sendFrame(ping(2, 20));
  s.parent.sendFrame(fullFrame(raw, { tick: 4, state }));
  s.parent.sendFrame(ping(3, 30));
  s.parent.sendFrame(ping(2, 20)); // a duplicate
  s.parent.sendFrame(ping(4, 40));
  await s.clock.advance(5);
  s.nimble.pump();
  assert.deepEqual(seen, ["ping 10", "ping 20", "snapshot 4", "ping 30", "ping 40"]);
  await s.run(150);
  s.parent.sendFrame(ping(3, 30)); // a later duplicate
  s.parent.sendFrame(ping(5, 50));
  await s.run(150);
  assert.deepEqual(seen.slice(5), ["ping 50"], "a seq already delivered is not raised again");
  assert.equal(acked(s, 2).at(-1), 5, "the newest delivered seq is acked on channel 2");
  assert.deepEqual(s.parent.problems, []);
});

// ---- delivered snapshots are read-only ---------------------------------------------------------------

/**
 * The paths of every part of `v` a game could write through: an object or array that isn't frozen, or a typed array
 * (a `bytes(n)` field; those can't be frozen) that is also in `earlier`, the typed arrays of earlier deliveries: each
 * delivery hands the game its own copies.
 */
function unfrozen(v: unknown, path: string, earlier: Set<unknown> = new Set(), out: string[] = []): string[] {
  if (v === null || typeof v !== "object") return out;
  if (ArrayBuffer.isView(v)) {
    if (earlier.has(v)) out.push(`${path} (the same typed array as an earlier delivery's)`);
    return out;
  }
  if (!Object.isFrozen(v)) out.push(path);
  for (const [k, x] of Object.entries(v)) unfrozen(x, `${path}.${k}`, earlier, out);
  return out;
}

/** Every typed array in `v`. */
const typedArrays = (v: unknown, out: unknown[] = []): unknown[] => {
  if (ArrayBuffer.isView(v)) out.push(v);
  else if (v !== null && typeof v === "object") for (const x of Object.values(v)) typedArrays(x, out);
  return out;
};

/** The first integer leaf (two levels deep or more) whose value is the same in `a` and `b`: a part a delta leaves alone. */
function sameIntLeaf(a: any, b: any, path: string[] = []): string[] | undefined {
  if (typeof a === "number" && a === b && Number.isInteger(a) && path.length >= 2) return path;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return undefined;
  for (const k of Object.keys(a).sort()) {
    if (!Object.hasOwn(b, k)) continue;
    const found = sameIntLeaf(a[k], b[k], [...path, k]);
    if (found) return found;
  }
  return undefined;
}

const at = (v: any, path: string[]) => path.reduce((o, k) => o?.[k], v);

test("the state and private of every delivered snapshot (full and delta, raised and from latest()/private()) are frozen, all the way down", async () => {
  const net = vectors.find((v) => v.op === "decodeSnapshot" && v.schemaRef === "net" && v.kind === 4 && v.expect.ok && "private" in v.expect)!;
  const s1 = await level2(rawSchema("net"));
  s1.parent.sendFrame(snapshotFrame(4, hexToBytes(net.hex)));
  await s1.run(150);
  assert.equal(s1.snapshots.length, 1);
  assert.deepEqual(unfrozen(s1.snapshots[0].state, "state"), [], "full: state");
  assert.deepEqual(unfrozen(s1.snapshots[0].private, "private"), [], "full: private");
  assert.deepEqual(unfrozen(s1.nimble.net.latest(), "latest()"), []);
  assert.deepEqual(unfrozen(s1.nimble.net.private(), "private()"), []);
  const delta = vectors.find((v) => v.op === "decodeSnapshot" && v.kind === 3 && v.expect.ok && v.base && v.schemaRef === "snap")!;
  const raw = rawSchema("snap");
  const s2 = await level2(raw);
  await holdBase(s2, raw, expandValue(delta.base) as Base);
  assert.deepEqual(unfrozen(s2.snapshots[0].state, "base state"), [], "the full snapshot used as a base");
  s2.parent.sendFrame(snapshotFrame(3, hexToBytes(delta.hex)));
  await s2.run(150);
  assert.equal(s2.snapshots.length, 2);
  assert.deepEqual(unfrozen(s2.snapshots[1].state, "delta state"), [], "the delta's result, the parts it shares with its base too");
  // typed arrays aren't skipped: a delta that leaves a bytes field alone hands the game a new copy of it
  const s3 = await level2(BYTES);
  await sendAcked(s3, bytesFull(10), 10);
  await sendAcked(s3, bytesDelta(11, 10, 49), 11);
  assert.equal(s3.snapshots.length, 2);
  const first = new Set([...typedArrays(s3.snapshots[0].state), ...typedArrays(s3.snapshots[0].private)]);
  assert.equal(first.size, 2, "the full snapshot's blob and key");
  assert.deepEqual(unfrozen(s3.snapshots[0].state, "bytes: full state"), []);
  assert.deepEqual(unfrozen(s3.snapshots[1].state, "bytes: delta state", first), [], "the delta's state");
  assert.deepEqual(unfrozen(s3.snapshots[1].private, "bytes: delta private", first), [], "the delta's private (as in its base)");
  assert.deepEqual(unfrozen(s3.nimble.net.latest(), "bytes: latest()", first), []);
  assert.deepEqual(unfrozen(s3.nimble.net.private(), "bytes: private()", first), []);
});

test("a game that mutates a delivered snapshot can't change the SDK's baseline: the write throws or has no effect, and the next delta decodes to the server's values", async () => {
  const raw = rawSchema("snap");
  const picked = vectors
    .filter((v) => v.op === "decodeSnapshot" && v.kind === 3 && v.expect.ok && v.base && v.schemaRef === "snap")
    .map((v) => ({ v, base: expandValue(v.base) as Base, path: sameIntLeaf(plain((expandValue(v.base) as Base).state), plain((expandValue(v.expect) as Obj).state)) }))
    .find((x) => x.path);
  assert.ok(picked, "a delta vector that leaves an integer of its base alone");
  const { v, base, path } = picked!;
  const serverValue = at(plain(base.state), path!);
  const s = await level2(raw);
  const writes: string[] = [];
  s.nimble.net.on("snapshot", (snap: Obj) => {
    if (snap.tick !== base.tick) return;
    const parent = at(snap.state, path!.slice(0, -1));
    try {
      parent[path!.at(-1)!] = serverValue + 7; // e.g. a game overwriting "my position" for smoothing
      writes.push("no throw");
    } catch (e) {
      writes.push((e as Error).name);
    }
  });
  await holdBase(s, raw, base);
  assert.equal(writes.length, 1);
  assert.ok(writes[0] === "TypeError" || at(s.snapshots[0].state, path!) === serverValue, `the write to state.${path!.join(".")} took effect (${writes[0]})`);
  assert.equal(at(s.nimble.net.latest(), path!), serverValue, "latest() still holds the server's value");
  s.parent.sendFrame(snapshotFrame(3, hexToBytes(v.hex)));
  await s.run(150);
  assert.equal(s.snapshots.length, 2);
  sameSnapshot(s, s.snapshots[1], v.expect, `${v.id} after the game's write`);
  assert.equal(at(s.snapshots[1].state, path!), serverValue, `state.${path!.join(".")} is the server's ${serverValue}`);
});

// ---- bytes fields: a fresh copy per delivery ----------------------------------------------------------

test("test-support/codec.ts: the bytes schema's full snapshot and hp-only delta are what encoder writes (the oracle's own check)", () => {
  const parsed = parseSchema(BYTES) as { ok: boolean; schema?: unknown };
  assert.ok(parsed.ok, "the bytes schema parses");
  const base = { tick: 10, ackSeq: 0, serverTimeMs: 1_000_500, state: BYTES_STATE(50), private: BYTES_PRIVATE };
  assert.equal(hex(encodeSnapshotPayload(parsed.schema as any, base)), hex(bytesPayload(10)));
  const next = { tick: 11, ackSeq: 0, serverTimeMs: 1_000_550, state: BYTES_STATE(49), private: BYTES_PRIVATE };
  assert.equal(hex(encodeSnapshotPayload(parsed.schema as any, next, { tick: 10, state: base.state, private: base.private })), hex(bytesDeltaPayload(11, 10, 49)));
});

test("a game that writes into a delivered bytes field (a Uint8Array) never changes later deltas: blob[0] = 99, and the next delta still decodes to the server's [1, 2, 3]", async () => {
  const s = await level2(BYTES);
  s.nimble.net.on("snapshot", (snap: Obj) => {
    if (snap.tick !== 10) return;
    snap.state.blob[0] = 99; // the reviewer's probe: a game scribbling on "its" copy
    snap.private.key[0] = 77;
  });
  await sendAcked(s, bytesFull(10), 10);
  assert.ok(s.snapshots[0].state.blob instanceof Uint8Array, "bytes fields stay Uint8Arrays");
  assert.ok(s.snapshots[0].private.key instanceof Uint8Array);
  s.nimble.net.latest().blob[1] = 98; // and through latest() and private()
  s.nimble.net.private().key[1] = 66;
  await sendAcked(s, bytesDelta(11, 10, 49), 11); // changes hp only
  assert.equal(s.snapshots.length, 2);
  assert.deepEqual(plain(s.snapshots[1].state), plain(BYTES_STATE(49)), "the delta decodes to the server's state");
  assert.deepEqual(plain(s.snapshots[1].private), plain(BYTES_PRIVATE), "and private");
  assert.deepEqual(plain(s.nimble.net.latest()), plain(BYTES_STATE(49)), "latest()");
  assert.deepEqual(plain(s.nimble.net.private()), plain(BYTES_PRIVATE), "private()");
  // writes into the second delivery don't reach the third either
  s.snapshots[1].state.blob.fill(0);
  s.snapshots[1].private.key.fill(0);
  await sendAcked(s, bytesDelta(12, 11, 48), 12);
  assert.deepEqual(plain(s.snapshots[2].state), plain(BYTES_STATE(48)), "a delta against the second delivery's tick");
  assert.deepEqual(plain(s.snapshots[2].private), plain(BYTES_PRIVATE));
  assert.deepEqual(s.parent.problems, []);
});

test("each delivery hands the game its own copy of every bytes field: no two deliveries share a Uint8Array", async () => {
  const s = await level2(BYTES);
  await sendAcked(s, bytesFull(10), 10);
  await sendAcked(s, bytesDelta(11, 10, 49), 11);
  await sendAcked(s, bytesDelta(12, 11, 48), 12);
  assert.equal(s.snapshots.length, 3);
  const arrays = s.snapshots.flatMap((x) => [x.state.blob, x.private.key]);
  assert.ok(arrays.every((a) => a instanceof Uint8Array));
  assert.equal(new Set(arrays).size, 6, "three deliveries, two bytes fields each, six arrays");
  const earlier = new Set(s.snapshots.slice(0, 2).flatMap((x) => [x.state.blob, x.private.key]));
  assert.ok(!earlier.has(s.nimble.net.latest().blob) && !earlier.has(s.nimble.net.private().key), "latest() and private() share no array with an earlier delivery");
});

// ---- frames of a new connection that arrive before its joined ----------------------------------------

const pingEvent = (raw: Obj, seq: number, n: number) => eventFrame(seq, eventPayload("ping", encodeFields(raw.events.ping, { n })));

/** level2 plus a log of events, snapshots and connection changes in the order the game sees them. */
async function logged(raw: Obj) {
  const s = await level2(raw);
  const seen: string[] = [];
  s.nimble.net.on("event", (e: Obj) => seen.push(`ping ${e.data.n}`));
  s.nimble.net.on("snapshot", (x: Obj) => seen.push(`snapshot ${x.tick}`));
  s.nimble.room.on("connection", (c: string) => seen.push(c));
  return Object.assign(s, { seen });
}

test("(bridge): a new connection's event seq 1 and full snapshot that arrive before its joined are held, then applied after it: raised, acked, and a delta against that snapshot decodes", async () => {
  const raw = rawSchema("snap");
  const delta = vectors.find((v) => v.op === "decodeSnapshot" && v.kind === 3 && v.expect.ok && v.base && v.schemaRef === "snap")!;
  const base = expandValue(delta.base) as Base;
  const s = await logged(raw);
  for (const seq of [1, 2, 3]) s.parent.sendFrame(pingEvent(raw, seq, seq));
  await s.run(150);
  assert.deepEqual(s.seen, ["ping 1", "ping 2", "ping 3"]);
  // the parent's socket dropped; the new one's first frames reach the game before the new joined does
  s.parent.send({ type: "nf:room:status", state: "reconnecting", detail: { attempt: 1, deadlineMs: 120_000 } });
  await s.run(50);
  s.parent.sendFrame(pingEvent(raw, 1, 100));
  s.parent.sendFrame(fullFrame(raw, base));
  await s.run(50); // pumped while waiting for joined
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(150);
  assert.deepEqual(s.seen.slice(3), ["reconnecting", "resumed", "ping 100", `snapshot ${base.tick}`], "held until joined, then applied in arrival order");
  assert.ok(acked(s, 2).includes(1), `the new connection's event seq 1 is acked (${acked(s, 2)})`);
  assert.ok(acked(s, 1).includes(base.tick), `the held snapshot's tick is acked (${acked(s, 1)})`);
  s.parent.sendFrame(snapshotFrame(3, hexToBytes(delta.hex)));
  await s.run(150);
  sameSnapshot(s, s.snapshots.at(-1), delta.expect, `${delta.id} against the snapshot held before joined`);
  assert.deepEqual(s.parent.problems, []);
});

test("at most 64 frames are held before a joined; more are dropped and counted", async () => {
  const raw = rawSchema("snap");
  const s = await logged(raw);
  s.parent.send({ type: "nf:room:status", state: "reconnecting", detail: { attempt: 1, deadlineMs: 120_000 } });
  await s.run(50);
  const dropped = s.nimble.debug.dropped;
  for (let seq = 1; seq <= 70; seq++) s.parent.sendFrame(pingEvent(raw, seq, seq));
  await s.run(50);
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(150);
  const pings = s.seen.filter((x) => x.startsWith("ping")).map((x) => Number(x.split(" ")[1]));
  assert.equal(pings.length, 64, `${pings.length} held frames applied`);
  assert.deepEqual(pings, [...pings].sort((a, b) => a - b), "in arrival order");
  assert.equal(s.nimble.debug.dropped, dropped + 6, "the other 6 are dropped and counted");
});

test("frames held more than 1 s without a joined are dropped and counted, never raised", async () => {
  const raw = rawSchema("snap");
  const s = await logged(raw);
  s.parent.send({ type: "nf:room:status", state: "reconnecting", detail: { attempt: 1, deadlineMs: 120_000 } });
  await s.run(50);
  const dropped = s.nimble.debug.dropped;
  for (const seq of [1, 2, 3]) s.parent.sendFrame(pingEvent(raw, seq, seq));
  await s.run(1200);
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(150);
  assert.deepEqual(s.seen.filter((x) => x.startsWith("ping")), [], "none raised");
  assert.equal(s.nimble.debug.dropped, dropped + 3, "all three dropped and counted");
  assert.deepEqual(acked(s, 2), [], "none acked");
});

test("(direct): a new socket's frames that arrive before its joined are held and applied after it", async () => {
  const raw = rawSchema("snap");
  const s = await setup(createNimble, { transport: "direct" });
  const seen: string[] = [];
  s.nimble.net.on("event", (e: Obj) => seen.push(`ping ${e.data.n}`));
  s.nimble.room.on("connection", (c: string) => seen.push(c));
  s.nimble.room.connect({ mode: "duel", schema: raw });
  await s.run(50);
  s.parent.send({ type: "nf:room:status", state: "connecting" });
  await s.run(100);
  const first = s.net.sockets[0];
  first.serverBinary(batch([1, 2, 3].map((seq) => pingEvent(raw, seq, seq))));
  await s.run(150);
  assert.deepEqual(seen, ["connecting", "connected", "ping 1", "ping 2", "ping 3"]);
  // the next socket's room sends its event seq 1 before its joined
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    sock.serverBinary(batch([pingEvent(raw, 1, 100)]));
    sock.serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  };
  first.drop(1006);
  await s.run(2000);
  assert.equal(s.net.sockets.length, 2);
  assert.deepEqual(seen.slice(5), ["reconnecting", "resumed", "ping 100"]);
  assert.deepEqual([...s.parent.problems, ...s.net.problems], []);
});

// ---- a stalled pump across a reconnect ---------------------------------------------------------------

/** Every `upToSeq` an SDK acked on `channel` over one direct-mode socket. */
const ackedOn = (sock: Setup["net"]["sockets"][number], channel: number) =>
  sock.sentFrames.filter((f) => f.frame.kind === 5).flatMap((f) => readAcks(f.frame.payload).filter((e) => e.channel === channel).map((e) => e.upToSeq));

for (const stall of [400, 650, 900]) {
  test(`(direct): the pump stalls ${stall} ms across a reconnect: the old socket's unpumped frames are never applied after the new joined; the new connection's events 1-5 are raised and acked to the new host`, async () => {
    const raw = rawSchema("snap");
    const s = await setup(createNimble, { transport: "direct" });
    const seen: string[] = [];
    s.nimble.net.on("event", (e: Obj) => seen.push(`ping ${e.data.n}`));
    s.nimble.room.on("connection", (c: string) => seen.push(c));
    s.nimble.room.connect({ mode: "duel", schema: raw });
    await s.run(50);
    s.parent.send({ type: "nf:room:status", state: "connecting" });
    await s.run(100);
    const first = s.net.sockets[0];
    first.serverBinary(batch([pingEvent(raw, 1, 1), pingEvent(raw, 2, 2)]));
    await s.run(150);
    assert.deepEqual(seen, ["connecting", "connected", "ping 1", "ping 2"]);
    // A hidden or throttled frame: requestAnimationFrame stops, so nothing is pumped from here on; timers still run.
    // The old socket's events 3 and 4 wait in the inbox, the socket drops, and the next one joins and sends seq 1-5.
    first.serverBinary(batch([pingEvent(raw, 3, 3), pingEvent(raw, 4, 4)]));
    s.net.room!.onOpen = (sock) => {
      sock.accept();
      sock.serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
      sock.serverBinary(batch([1, 2, 3, 4, 5].map((seq) => pingEvent(raw, seq, 100 + seq))));
    };
    first.drop(1006);
    await s.clock.advance(stall);
    assert.equal(s.net.sockets.length, 2, "the SDK reconnected during the stall");
    await s.run(150); // the frame is drawn again
    const fresh = ["reconnecting", "resumed", "ping 101", "ping 102", "ping 103", "ping 104", "ping 105"];
    const after = seen.slice(4);
    // a superseded connection's frames are dropped; raised before `reconnecting` (inbox order) would be correct too
    assert.ok(isDeepStrictEqual(after, fresh) || isDeepStrictEqual(after, ["ping 3", "ping 4", ...fresh]), `the game saw: ${after.join(", ")}`);
    const acks = ackedOn(s.net.sockets[1], 2);
    assert.equal(acks.at(-1), 5, `the new host is acked up to its seq 5 (${acks})`);
    for (const a of acks) assert.ok(seen.includes(`ping ${100 + a}`), `seq ${a}, acked to the new host, is one of its events the game got`);
    assert.deepEqual([...s.parent.problems, ...s.net.problems], []);
  });
}

for (const stall of [400, 900]) {
  test(`(bridge, unchanged): the pump stalls ${stall} ms across the parent's reconnect: the old connection's frames come before reconnecting, the new one's events 1-5 after resumed`, async () => {
    const raw = rawSchema("snap");
    const s = await logged(raw);
    for (const seq of [1, 2]) s.parent.sendFrame(pingEvent(raw, seq, seq));
    await s.run(150);
    assert.deepEqual(s.seen, ["ping 1", "ping 2"]);
    // nothing is pumped from here on
    for (const seq of [3, 4]) s.parent.sendFrame(pingEvent(raw, seq, seq));
    s.parent.send({ type: "nf:room:status", state: "reconnecting", detail: { attempt: 1, deadlineMs: 120_000 } });
    await s.clock.advance(300);
    s.parent.sendFrame(pingEvent(raw, 1, 101)); // the new connection's first event, before its joined
    s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
    for (const seq of [2, 3, 4, 5]) s.parent.sendFrame(pingEvent(raw, seq, 100 + seq));
    await s.clock.advance(stall - 300);
    await s.run(150);
    assert.deepEqual(s.seen.slice(2), ["ping 3", "ping 4", "reconnecting", "resumed", "ping 101", "ping 102", "ping 103", "ping 104", "ping 105"]);
    assert.equal(acked(s, 2).at(-1), 5);
    assert.deepEqual(s.parent.problems, []);
  });
}

// ---- the inbox while the pump is stopped -------------------------------------------------------------

/** A direct-mode room on BYTES, joined and settled (the first time-sync pings answered), with a log of what the game sees. */
async function directSettled() {
  const s = await setup(createNimble, { transport: "direct" });
  s.nimble.room.connect({ mode: "duel", schema: BYTES });
  await s.run(50);
  s.parent.send({ type: "nf:room:status", state: "connecting" });
  await s.run(1000);
  assert.equal(s.net.sockets.length, 1);
  const seen: string[] = [];
  s.nimble.net.on("event", (e: Obj) => seen.push(`${e.event} ${e.data.n ?? ""}`.trim()));
  s.nimble.room.on("connection", (c: string) => seen.push(c));
  return Object.assign(s, { seen });
}

const bytesPing = (seq: number, n: number) => eventFrame(seq, eventPayload("ping", encodeFields(fields(BYTES, "events").ping as any, { n })));

/** After an inbox overflow: the next socket joins and sends one event; the game sees only the new connection. */
async function expectReconnected(s: Awaited<ReturnType<typeof directSettled>>) {
  s.net.room!.onOpen = (sock) => {
    sock.accept();
    sock.serverText(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
    sock.serverBinary(batch([bytesPing(1, 1000)]));
  };
  await s.run(3000);
  assert.equal(s.net.sockets.length, 2, "the SDK reconnects on a new socket");
  assert.equal(s.parent.tickets.length, 2, "with a fresh ticket");
  assert.deepEqual(s.seen, ["reconnecting", "resumed", "ping 1000"], "none of the dropped connection's frames is raised");
  assert.deepEqual([...s.parent.problems, ...s.net.problems], []);
}

test("while the pump is stopped the inbox holds at most 1,024 frames; the 1,025th drops the connection: the SDK closes the socket, counts it in debug.inboxOverflows and reconnects", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  assert.equal(s.nimble.debug.inboxOverflows, 0, "debug.inboxOverflows starts at 0");
  // a hidden tab: no pump from here; the room keeps sending
  for (let seq = 1; seq <= 1024; seq += 64) first.serverBinary(batch(Array.from({ length: 64 }, (_, k) => bytesPing(seq + k, (seq + k) % 1000))));
  await s.clock.advance(1);
  assert.equal(first.readyState, 1, "1,024 frames waiting: the socket stays open");
  assert.equal(s.nimble.debug.inboxOverflows, 0);
  first.serverBinary(batch([bytesPing(1025, 25)]));
  await s.clock.advance(1);
  assert.equal(first.closedBy, "client", "the 1,025th frame: the SDK closes the socket");
  assert.equal(s.nimble.debug.inboxOverflows, 1, "and counts it");
  await expectReconnected(s);
  assert.equal(s.nimble.debug.inboxOverflows, 1);
});

test("while the pump is stopped the inbox holds at most 4 MiB of frames: 128 frames of 32 KiB (exactly 4 MiB) wait; one more frame drops the connection, counted, and the SDK reconnects", async () => {
  const s = await directSettled();
  const first = s.net.sockets[0];
  // fat's payload: "fat" (4 bytes), a (varuint 3 + 16384), b (varuint 2 + 16365); with the 10-byte header, 32768 bytes
  const fat = (seq: number) => eventFrame(seq, eventPayload("fat", encodeFields(fields(BYTES, "events").fat as any, { a: new Uint8Array(16384).fill(seq & 0xff), b: new Uint8Array(16365) })));
  assert.equal(fat(1).length, 32 * 1024, "the oracle: each fat frame is 32 KiB");
  for (let seq = 1; seq <= 128; seq++) first.serverBinary(batch([fat(seq)]));
  await s.clock.advance(1);
  assert.equal(first.readyState, 1, "4 MiB of frames waiting (128 frames): the socket stays open");
  assert.equal(s.nimble.debug.inboxOverflows, 0);
  first.serverBinary(batch([bytesPing(129, 1)]));
  await s.clock.advance(1);
  assert.equal(first.closedBy, "client", "over 4 MiB: the SDK closes the socket");
  assert.equal(s.nimble.debug.inboxOverflows, 1);
  await expectReconnected(s);
});
