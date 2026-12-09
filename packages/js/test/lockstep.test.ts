// Tests: lockstep.

import assert from "node:assert/strict";
import test from "node:test";
import { createNimble, LOCKSTEP_DEFAULTS, LockstepSession, NFixed as N } from "../src/multiplayer/nimble-multiplayer.ts";
import { FakeClock } from "./support/clock.ts";
import { downFrame } from "./support/codec.ts";
import { card, joinedRoom, PID_A, PID_B } from "./support/parent.ts";

type F = { hi: number; lo: number };
type Pad = { dx: number; dy: number; boost: boolean };
const DEFAULT: Pad = { dx: 0, dy: 0, boost: false };
const encodeInput = (p: Pad) => Uint8Array.of(p.dx + 1, p.dy + 1, p.boost ? 1 : 0);
const decodeInput = (b: Uint8Array): Pad => ({ dx: b[0] - 1, dy: b[1] - 1, boost: b[2] === 1 });
const lt = (a: F, b: F) => a.hi < b.hi || (a.hi === b.hi && a.lo >>> 0 < b.lo >>> 0);
const ZERO: F = { hi: 0, lo: 0 };

/** A small deterministic NFixed simulation: two movers that turn, move and push each other apart (Arena). */
class Arena {
  resimulating: () => boolean = () => false;
  corruptFrom = Number.MAX_SAFE_INTEGER;
  steps = 0;
  resims = 0;
  problems: string[] = [];
  x: F[] = [N.fromInt(-3), N.fromInt(3)];
  y: F[] = [N.fromRatio(1, 3), N.fromRatio(-1, 7)];
  heading: F[] = [ZERO, ZERO];
  frame = -1;
  score = 0;

  step(inputs: Pad[], f: number) {
    this.steps++;
    if (this.resimulating()) this.resims++;
    if (inputs.length !== 2) this.problems.push(`inputs for ${inputs.length} seats`);
    if (f !== this.frame + 1) this.problems.push(`stepped frame ${f} on the state after frame ${this.frame}`);
    this.frame = f;
    const step = N.fromRatio(1, 20);
    for (let s = 0; s < 2; s++) {
      const speed = inputs[s].boost ? N.fromRatio(3, 2) : N.fromInt(1);
      this.heading[s] = N.add(this.heading[s], N.fromRatio(inputs[s].dx, 24));
      this.x[s] = N.add(this.x[s], N.mul(N.mul(N.mul(N.cos(this.heading[s]), step), speed), N.fromInt(inputs[s].dy)));
      this.y[s] = N.add(this.y[s], N.mul(N.mul(N.mul(N.sin(this.heading[s]), step), speed), N.fromInt(inputs[s].dy)));
    }
    const dx = N.sub(this.x[1], this.x[0]);
    const dy = N.sub(this.y[1], this.y[0]);
    const d2 = N.add(N.mul(dx, dx), N.mul(dy, dy));
    if (lt(d2, N.fromInt(1)) && lt(ZERO, d2)) {
      const push = N.div(N.fromRatio(1, 10), N.sqrt(d2));
      this.x[0] = N.sub(this.x[0], N.mul(dx, push));
      this.y[0] = N.sub(this.y[0], N.mul(dy, push));
      this.x[1] = N.add(this.x[1], N.mul(dx, push));
      this.y[1] = N.add(this.y[1], N.mul(dy, push));
      this.score = (this.score + 1) >>> 0;
    }
    if (f >= this.corruptFrom) this.score = (this.score + 7) >>> 0; // the injected sim difference
  }

  save(): Uint8Array {
    const b = new Uint8Array(8 + 6 * 8);
    const dv = new DataView(b.buffer);
    dv.setInt32(0, this.frame, true);
    dv.setUint32(4, this.score, true);
    let at = 8;
    for (let s = 0; s < 2; s++)
      for (const v of [this.x[s], this.y[s], this.heading[s]]) {
        dv.setInt32(at, v.hi, true);
        dv.setInt32(at + 4, v.lo, true);
        at += 8;
      }
    return b;
  }

  load(bytes: Uint8Array) {
    if (bytes.length !== 56) this.problems.push(`load of ${bytes.length} bytes`);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.frame = dv.getInt32(0, true);
    this.score = dv.getUint32(4, true);
    let at = 8;
    for (let s = 0; s < 2; s++) {
      const read = () => {
        const v = { hi: dv.getInt32(at, true), lo: dv.getInt32(at + 4, true) };
        at += 8;
        return v;
      };
      this.x[s] = read();
      this.y[s] = read();
      this.heading[s] = read();
    }
  }

  checksum(): number {
    let h = 2166136261;
    for (const b of this.save()) h = Math.imul(h ^ b, 16777619) >>> 0;
    return h >>> 0;
  }
}

/** The true input of a seat for a frame: changes every 7 frames, so predictions miss and force rollbacks. */
function input(seat: number, frame: number): Pad {
  let h = (Math.imul(Math.floor(frame / 7), 2654435761) ^ Math.imul(seat + 1, 40503)) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 0x5bd1e995) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return { dx: (h % 3) - 1, dy: (Math.floor(h / 3) % 3) - 1, boost: Math.floor(h / 9) % 4 === 0 };
}

function oracleChecksums(frames: number, inputDelay = 2, every = 30) {
  const sim = new Arena();
  const sums = new Map<number, number>();
  for (let f = 0; f < frames; f++) {
    sim.step([0, 1].map((s) => (f < inputDelay ? DEFAULT : input(s, f))), f);
    if (f % every === 0) sums.set(f, sim.checksum());
  }
  assert.deepEqual(sim.problems, []);
  return sums;
}

type Peer = { session: any; sim: Arena; checksums: Map<number, number>; rolledBack: number[]; desyncs: { frame: number; at: number }[]; problems: string[]; stalls: number; lastInputFrame: number };

const baseCfg = (extra: Record<string, unknown> = {}) => ({ encodeInput, decodeInput, defaultInput: DEFAULT, ...extra });

function play(mode: "rollback" | "delay", untilFrame: number, latency: number, o: { corruptSeat?: number; corruptFrom?: number; done?: (p: Peer[]) => boolean; maxLoops?: number } = {}) {
  const peers: Peer[] = [];
  const queue: { due: number; to: number; deliver: (s: any) => void }[] = [];
  let loop = 0;
  for (let s = 0; s < 2; s++) {
    const cfg = baseCfg({ mode, seats: 2, localSeat: s });
    const sim = new Arena();
    if (s === o.corruptSeat) sim.corruptFrom = o.corruptFrom!;
    const p: Peer = { session: new LockstepSession(sim, cfg), sim, checksums: new Map(), rolledBack: [], desyncs: [], problems: [], stalls: 0, lastInputFrame: -1 };
    sim.resimulating = () => p.session.isResimulating;
    const me = s, other = 1 - s;
    p.session.on("localInput", (frame: number, i: Pad) => {
      if (frame !== p.session.frame + 2) p.problems.push(`local input stamped ${frame} at frame ${p.session.frame}`);
      queue.push({ due: loop + latency, to: other, deliver: (ss) => ss.addRemoteInput(me, frame, i) });
    });
    p.session.on("checksum", (frame: number, sum: number) => {
      if (p.checksums.has(frame)) p.problems.push(`checksum for frame ${frame} twice`);
      p.checksums.set(frame, sum);
      queue.push({ due: loop + latency, to: other, deliver: (ss) => ss.addRemoteChecksum(me, frame, sum) });
    });
    p.session.on("rollback", (frame: number) => {
      p.rolledBack.push(frame);
      const depth = p.session.frame - frame;
      if (depth < 1 || depth > 8) p.problems.push(`rolled back to ${frame} at frame ${p.session.frame} (depth ${depth})`);
    });
    p.session.on("desync", (frame: number) => p.desyncs.push({ frame, at: p.session.frame }));
    peers.push(p);
  }
  const maxLoops = o.maxLoops ?? 20_000;
  for (; loop < maxLoops && peers.some((p) => p.session.frame < untilFrame) && !o.done?.(peers); loop++) {
    for (const m of queue.filter((m) => m.due <= loop)) {
      queue.splice(queue.indexOf(m), 1);
      m.deliver(peers[m.to].session);
    }
    peers.forEach((p, s) => {
      if (p.session.frame !== p.lastInputFrame) {
        p.lastInputFrame = p.session.frame;
        p.session.setLocalInput(input(s, p.session.frame + 2));
      }
      if (!p.session.tick()) p.stalls++;
    });
  }
  if (o.done?.(peers)) return peers;
  for (const p of peers) assert.ok(p.session.frame >= untilFrame, `stuck at frame ${p.session.frame} after ${loop} loops`);
  return peers;
}

function assertMatchesOracle(peers: Peer[], lastFrame: number) {
  const oracle = oracleChecksums(lastFrame + 1);
  for (const p of peers) {
    assert.deepEqual(p.problems, []);
    assert.deepEqual(p.sim.problems, []);
    assert.deepEqual(p.desyncs, []);
    const missing = [...oracle.keys()].filter((f) => !p.checksums.has(f));
    assert.deepEqual(missing.slice(0, 5), [], "no checksum for these frames");
    const wrong = [...oracle].filter(([f, v]) => p.checksums.get(f) !== v).map(([f]) => f);
    assert.deepEqual(wrong.slice(0, 5), [], "checksums differ from the oracle at these frames");
    for (const f of p.checksums.keys()) assert.equal(f % 30, 0);
  }
}

test("lockstep: LOCKSTEP_DEFAULTS: rollback, 60 fps, input delay 2, max rollback 8, checksum every 30", () => {
  assert.deepEqual({ ...LOCKSTEP_DEFAULTS }, { mode: "rollback", frameRate: 60, inputDelay: 2, maxRollback: 8, checksumEvery: 30, seats: 2, localSeat: 0 });
});

test("lockstep_sync (core): checksums equal over 3,000 frames at 100 ms RTT with forced rollbacks, and equal to the oracle", () => {
  const peers = play("rollback", 3060, 6);
  assertMatchesOracle(peers, 3000);
  for (const p of peers) {
    assert.ok(p.rolledBack.length >= 50, `only ${p.rolledBack.length} rollbacks were forced`);
    assert.ok(p.sim.resims > 0, "isResimulating was never true during a step");
    assert.ok(p.sim.steps - p.sim.resims >= 3000, "every frame is simulated once outside re-simulation");
  }
});

test("lockstep_sync (core): an injected sim difference raises desync within 60 frames, on both peers", () => {
  const peers = play("rollback", 1200, 6, { corruptSeat: 1, corruptFrom: 1000, done: (ps) => ps.every((p) => p.desyncs.length > 0) });
  for (const p of peers) {
    assert.ok(p.desyncs.length > 0);
    assert.ok(p.desyncs[0].frame >= 1000 && p.desyncs[0].frame <= 1060, `desync frame ${p.desyncs[0].frame}`);
    assert.ok(p.desyncs[0].at <= 1060, `raised at frame ${p.desyncs[0].at}`);
  }
});

test("lockstep: rollback never goes deeper than maxRollback; with 333 ms between peers the session stalls instead", () => {
  const peers = play("rollback", 660, 20);
  assertMatchesOracle(peers, 600);
  for (const p of peers) assert.ok(p.stalls > 0, "tick never waited for remote input");
});

test("lockstep: delay mode waits for every input, never predicts or rolls back, and stays in sync", () => {
  const peers = play("delay", 660, 6);
  assertMatchesOracle(peers, 600);
  for (const p of peers) {
    assert.deepEqual(p.rolledBack, []);
    assert.equal(p.sim.resims, 0);
    assert.equal(p.session.frame, p.sim.steps);
    assert.ok(p.stalls > 0, "tick never waited for remote input");
  }
});

test("lockstep: setLocalInput is stamped frame + inputDelay, once per frame; frames before the delay use the default input", () => {
  const sim = new Arena();
  const s = new LockstepSession(sim, baseCfg({ seats: 2, localSeat: 1 }));
  const sent: [number, Pad][] = [];
  s.on("localInput", (f: number, i: Pad) => sent.push([f, i]));
  assert.equal(s.frame, 0);
  assert.equal(s.isResimulating, false);
  const pad = { dx: 1, dy: -1, boost: true };
  s.setLocalInput(pad);
  s.setLocalInput({ dx: -1, dy: 0, boost: false });
  assert.deepEqual(sent, [[2, pad]]);
  assert.equal(s.tick(), true); // frame 0: every seat's input is the default
  assert.equal(s.frame, 1);
  s.setLocalInput(pad);
  assert.equal(sent.at(-1)![0], 3);
  assert.equal(s.tick(), true);
  assert.equal(s.frame, 2);
  assert.deepEqual(sim.problems, []);
});

test("lockstep: inputs compare by their encoding: a late input equal to the prediction never rolls back, a different one does", () => {
  const sim = new Arena();
  const s = new LockstepSession(sim, baseCfg({ seats: 2, localSeat: 0 }));
  let rollbacks = 0;
  s.on("rollback", () => rollbacks++);
  for (let f = 0; f < 40; f++) {
    s.setLocalInput({ ...DEFAULT });
    assert.equal(s.tick(), true);
    if (f >= 2) s.addRemoteInput(1, f, { dx: 0, dy: 0, boost: false }); // after its frame ran on the prediction; a new, equal object
  }
  assert.equal(rollbacks, 0);
  s.setLocalInput({ ...DEFAULT });
  assert.equal(s.tick(), true); // frame 40 on the predicted (default) input
  s.addRemoteInput(1, 40, { dx: 1, dy: 0, boost: false });
  s.setLocalInput({ ...DEFAULT });
  assert.equal(s.tick(), true);
  assert.equal(rollbacks, 1, "a late input that differs rolls back");
  assert.deepEqual(sim.problems, []);
});

test("lockstep: a seat that doesn't exist, or a frame 100,000 ahead, is dropped and counted, not thrown or stored", () => {
  const peers = play("rollback", 100, 4);
  const s = peers[0].session;
  s.addRemoteInput(-1, s.frame, DEFAULT);
  s.addRemoteInput(2, s.frame, DEFAULT);
  s.addRemoteChecksum(7, 30, 1);
  s.addRemoteChecksum(-3, 30, 1);
  assert.equal(s.rejectedCount, 4);
  s.addRemoteInput(1, s.frame + 20, input(1, s.frame + 20)); // plausible: kept
  assert.equal(s.rejectedCount, 4);
  const far = s.frame + 100_000;
  for (let k = 0; k < 5000; k++) {
    s.addRemoteInput(1, far + k, DEFAULT);
    s.addRemoteChecksum(1, (far + k) * 30, 1);
  }
  assert.equal(s.rejectedCount, 10_004);
});

// ---- the SDK's wiring to lockstep relay ---------------------------------------------------------------------

test("lockstep in the room: inputs go up as kind 1 frames [frame u32][input] on channel 1, remote ones come down by slot, checksums go up, both peers match the oracle", async () => {
  const clock = new FakeClock();
  const latency = () => 50; // 100 ms RTT through the relay: 6 frames between peers at 60 fps
  const players = [card(PID_A, 0), card(PID_B, 1)];
  const peers = [
    await joinedRoom(createNimble, { clock, latency, joined: { you: PID_A, players } }),
    await joinedRoom(createNimble, { clock, latency, you: { pid: PID_B, slot: 1, name: "Bo" }, joined: { you: PID_B, players } }),
  ];
  const sims = [new Arena(), new Arena()];
  const sessions = peers.map((p, i) => p.nimble.lockstep.start(sims[i], baseCfg()));
  sessions.forEach((s: any, i: number) => (sims[i].resimulating = () => s.isResimulating));
  assert.deepEqual([sessions[0].frame, sessions[1].frame], [0, 0]);
  // the relay: each peer's input frame goes to the other with `from` = the sender's slot
  peers.forEach((p, i) =>
    p.parent.onFrame((f) => {
      if (f.kind !== 1) return;
      assert.equal(f.channel, 1);
      assert.equal(f.reliable, false);
      peers[1 - i].parent.sendFrame(downFrame({ kind: 1, channel: 1, from: i, payload: f.payload }));
    }),
  );
  const last = [-1, -1];
  for (let frame = 0; frame < 700 && sessions.some((s: any) => s.frame < 400); frame++) {
    for (const p of peers) p.nimble.pump();
    sessions.forEach((s: any, i: number) => {
      if (s.frame !== last[i]) {
        last[i] = s.frame;
        s.setLocalInput(input(i, s.frame + 2));
      }
      s.tick();
    });
    await clock.advance(1000 / 60);
  }
  const oracle = oracleChecksums(361);
  for (const [i, p] of peers.entries()) {
    assert.deepEqual(p.parent.problems, []);
    const inputs = p.parent.frames.filter((f) => f.frame.kind === 1);
    assert.ok(inputs.length >= 380, `peer ${i} sent ${inputs.length} inputs`);
    const first = inputs[0].frame.payload;
    assert.equal(new DataView(first.buffer, first.byteOffset).getUint32(0, true), 2, "the first input is for frame inputDelay");
    assert.deepEqual([...first.slice(4)], [...encodeInput(input(i, 2))]);
    const sums = new Map(p.parent.messages("nf:room:checksum").map((m) => [m.frame, m.value]));
    for (const [f, v] of oracle) assert.equal(sums.get(f), v, `peer ${i} checksum for frame ${f}`);
  }
});

test("lockstep in the room: nf:room:desync {frame} raises desync on the session and on lockstep", async () => {
  const s = await joinedRoom(createNimble);
  const session = s.nimble.lockstep.start(new Arena(), baseCfg());
  const seen: string[] = [];
  session.on("desync", (f: number) => seen.push(`session ${f}`));
  s.nimble.lockstep.on("desync", (f: number) => seen.push(`lockstep ${f}`));
  s.parent.send({ type: "nf:room:desync", frame: 240 });
  await s.run(50);
  assert.deepEqual(seen.sort(), ["lockstep 240", "session 240"]);
  assert.deepEqual(s.parent.problems, []);
});
