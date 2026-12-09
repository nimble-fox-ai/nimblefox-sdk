// Tests: net.

import assert from "node:assert/strict";
import test from "node:test";
import { createNimble } from "../src/multiplayer/nimble-multiplayer.ts";
import { downFrame, encodeFields, encodePartialFields, hex, readAcks, readInputPayload, snapshotPayload, type Node } from "./support/codec.ts";
import { joinedMessage, joinedRoom, PID_A, PID_B } from "./support/parent.ts";

const SCHEMA = {
  format: 1,
  inputs: { move: "vec2", fire: "bool" },
  state: { players: { map: { object: { pos: "vec2", hp: "int(0,100)" } }, max: 16 }, round: "int(0,1000)" },
  private: { ammo: "int(0,255)" },
} as const;
const fields = (block: "inputs" | "state" | "private") => SCHEMA[block] as unknown as Record<string, Node>;

const stateAt = (k: number) => ({ players: { [PID_A]: { pos: { x: 1.5 + k, y: -2.25 }, hp: 90 }, [PID_B]: { pos: { x: -k, y: 0.5 }, hp: 40 } }, round: k });

function snapshot(k: number, o: { channel?: number; latestWins?: boolean; ackSeq?: number; serverTimeMs?: number; withPrivate?: boolean } = {}) {
  return downFrame({
    kind: 4,
    channel: o.channel ?? 1,
    latestWins: o.latestWins ?? true,
    payload: snapshotPayload({
      tick: k,
      ackSeq: o.ackSeq ?? 0,
      serverTimeMs: o.serverTimeMs ?? 1_000_000 + k * 50,
      state: encodePartialFields(fields("state"), stateAt(k)),
      private: o.withPrivate ? encodePartialFields(fields("private"), { ammo: k % 256 }) : undefined,
    }),
  });
}

const level2 = (opts: Parameters<typeof joinedRoom>[1] = {}) => joinedRoom(createNimble, { ...opts, connect: { schema: SCHEMA } });

test("net.sendInput: an up kind 1 frame on channel 1, unreliable, payload [seq u32][tick u32][inputs]; seq 1, 2, 3, ...", async () => {
  const s = await level2();
  const net = s.nimble.net;
  assert.equal(net.sendInput({ move: { x: 1, y: -0.5 }, fire: true }), 1);
  assert.equal(net.sendInput({ move: { x: 0, y: 0 }, fire: false }), 2);
  await s.run(20);
  const inputs = s.parent.frames.filter((f) => f.frame.kind === 1).map((f) => f.frame);
  assert.equal(inputs.length, 2);
  for (const f of inputs) assert.deepEqual([f.channel, f.reliable, f.latestWins, f.seq], [1, false, false, 0]);
  const p = inputs.map((f) => readInputPayload(f.payload));
  assert.deepEqual(p.map((x) => x.seq), [1, 2]);
  assert.equal(hex(p[0].body), hex(encodeFields(fields("inputs"), { move: { x: 1, y: -0.5 }, fire: true })));
  assert.equal(hex(p[1].body), hex(encodeFields(fields("inputs"), { move: { x: 0, y: 0 }, fire: false })));
  assert.deepEqual(s.parent.problems, []);
});

test("net.sendInput: seq is never reset by a reconnect", async () => {
  const s = await level2();
  for (let k = 0; k < 5; k++) s.nimble.net.sendInput({ move: { x: 0, y: 0 }, fire: false });
  s.parent.send({ type: "nf:room:status", state: "reconnecting", detail: { attempt: 1, deadlineMs: 120_000 } });
  await s.run(300);
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(50);
  assert.equal(s.nimble.net.sendInput({ move: { x: 0, y: 0 }, fire: false }), 6);
});

test("net: a full snapshot (kind 4) raises snapshot with tick, serverTimeMs, ackSeq, state and private; latest(), private() and time.tick follow", async () => {
  const s = await level2();
  const got: any[] = [];
  s.nimble.net.on("snapshot", (x: any) => got.push(x));
  s.parent.sendFrame(snapshot(7, { ackSeq: 3, serverTimeMs: 1_234_567.5, withPrivate: true }));
  await s.run(20);
  assert.equal(got.length, 1);
  assert.deepEqual({ tick: got[0].tick, serverTimeMs: got[0].serverTimeMs, ackSeq: got[0].ackSeq }, { tick: 7, serverTimeMs: 1_234_567.5, ackSeq: 3 });
  assert.deepEqual(got[0].state, stateAt(7));
  assert.deepEqual(got[0].private, { ammo: 7 });
  assert.deepEqual(s.nimble.net.latest(), stateAt(7));
  assert.deepEqual(s.nimble.net.private(), { ammo: 7 });
  assert.equal(s.nimble.time.tick, 7);
  s.parent.sendFrame(snapshot(8));
  await s.run(20);
  assert.equal(got[1].private, undefined, "no private bytes, no private");
  assert.deepEqual(s.nimble.net.latest(), stateAt(8));
});

test("net: a snapshot payload that doesn't decode is dropped and counted, with no event", async () => {
  const s = await level2();
  let n = 0;
  s.nimble.net.on("snapshot", () => n++);
  const dropped = s.nimble.debug.dropped;
  const good = snapshot(3);
  s.parent.sendFrame(good.slice(0, good.length - 3)); // truncated state
  s.parent.sendFrame(downFrame({ kind: 4, channel: 1, payload: Uint8Array.of(1, 2, 3) })); // shorter than the header
  await s.run(20);
  assert.equal(n, 0);
  assert.equal(s.nimble.debug.dropped, dropped + 2);
});

test("net: snapshots are acked with kind 5 frames {channel, upToSeq: tick}, within 100 ms, at most 10 a second", async () => {
  const s = await level2();
  const sentAt = new Map<number, number>();
  for (let k = 1; k <= 90; k++) {
    sentAt.set(k, s.clock.now());
    s.parent.sendFrame(snapshot(k));
    await s.run(1000 / 30, { frameMs: 1000 / 30 });
  }
  await s.run(300);
  const acks = s.parent.frames.filter((f) => f.frame.kind === 5);
  assert.ok(acks.length >= 20, `${acks.length} acks in 3 s`);
  for (const a of acks) {
    assert.equal(a.frame.channel, 0);
    const inWindow = acks.filter((o) => o.at >= a.at && o.at < a.at + 1000).length;
    assert.ok(inWindow <= 10, `${inWindow} acks in a second`);
  }
  const acked = (tick: number) => acks.find((a) => readAcks(a.frame.payload).some((e) => e.channel === 1 && e.upToSeq >= tick));
  for (const k of [10, 45, 90]) {
    const a = acked(k);
    assert.ok(a, `snapshot ${k} was acked`);
    assert.ok(a.at - sentAt.get(k)! <= 100 + 34, `snapshot ${k} acked ${a.at - sentAt.get(k)!} ms after it arrived`);
  }
  assert.deepEqual(readAcks(acks.at(-1)!.frame.payload).find((e) => e.channel === 1), { channel: 1, upToSeq: 90 });
  assert.deepEqual(s.parent.problems, []);
});

test("net.sendInput: the stamped tick is within 2 of the server's current tick on a steady link", async () => {
  const offset = 50_000;
  const s = await level2({ latency: () => 30, serverOffset: offset, limits: { tickHz: 30 } });
  const tickMs = 1000 / 30;
  const base = Math.floor((s.clock.now() + offset) / tickMs) * tickMs - 100 * tickMs;
  const serverTick = (serverMs: number) => Math.floor((serverMs - base) / tickMs);
  let lastTick = -1;
  const off: string[] = [];
  for (let frame = 0; frame < 300; frame++) {
    const serverNow = s.clock.now() + offset;
    const k = serverTick(serverNow);
    if (k !== lastTick) {
      lastTick = k;
      s.parent.sendFrame(snapshot(k, { serverTimeMs: base + k * tickMs }));
    }
    if (frame > 120) {
      s.nimble.net.sendInput({ move: { x: 0, y: 0 }, fire: false });
    }
    await s.run(1000 / 60, { frameMs: 1000 / 60 });
  }
  for (const { at, frame } of s.parent.frames.filter((f) => f.frame.kind === 1)) {
    const stamped = readInputPayload(frame.payload).tick;
    const actual = serverTick(at - 30 + offset); // when it was sent (the port took 30 ms)
    if (Math.abs(stamped - actual) > 2) off.push(`stamped ${stamped}, server at ${actual}`);
  }
  assert.ok(s.parent.frames.some((f) => f.frame.kind === 1));
  assert.deepEqual(off.slice(0, 5), []);
});

test("latest-wins draining: one pump delivers every control message in order and only the newest latest-wins frame per channel", async () => {
  const s = await level2();
  const seen: string[] = [];
  s.nimble.net.on("snapshot", (x: any) => seen.push(`snapshot ${x.tick}`));
  s.nimble.room.on("shared", (key: string) => seen.push(`shared ${key}=${s.nimble.room.getShared(key)}`));
  const shared = (v: number) => ({ type: "nf:room:state", scope: "shared", from: "server", patch: { a: v }, revs: { a: v } });
  // all of this arrives between two frames (one drain)
  s.parent.sendFrame(snapshot(1, { channel: 1 }));
  s.parent.send(shared(1));
  s.parent.sendFrame(snapshot(2, { channel: 1 }));
  s.parent.sendFrame(snapshot(50, { channel: 3 }));
  s.parent.send(shared(2));
  s.parent.sendFrame(snapshot(3, { channel: 1 }));
  s.parent.sendFrame(snapshot(51, { channel: 3 }));
  s.parent.sendFrame(snapshot(4, { channel: 1 }));
  s.parent.send(shared(3));
  s.parent.sendFrame(snapshot(90, { channel: 2, latestWins: false }));
  s.parent.sendFrame(snapshot(91, { channel: 2, latestWins: false }));
  await s.clock.advance(5);
  assert.deepEqual(seen, [], "nothing is raised before the pump");
  s.nimble.pump();
  assert.deepEqual(seen, ["shared a=1", "shared a=2", "snapshot 51", "snapshot 4", "shared a=3", "snapshot 90", "snapshot 91"]);
  s.nimble.pump();
  assert.equal(seen.length, 7, "a second pump delivers nothing new");
});
