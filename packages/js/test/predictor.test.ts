// Tests: predictor.

import assert from "node:assert/strict";
import test from "node:test";
import { createMovementModel, NetPredictor } from "../src/multiplayer/nimble-multiplayer.ts";

type G = { x: number; y: number };
type GI = { vx: number; vy: number };
// A test-only movement model: the oracle is this file's own arithmetic, never the SDK's twins.
const glider = { step: (s: G, i: GI, dt: number): G => ({ x: s.x + i.vx * dt, y: s.y + i.vy * dt }) };
const pos = (s: G) => ({ x: s.x, y: s.y, z: 0 });
const DT = 1 / 60;
const input = (k: number): GI => ({ vx: (k % 3) - 1 + 0.5, vy: (k % 5) * 0.25 });
const run = (s: G, from: number, to: number) => {
  for (let k = from; k <= to; k++) s = glider.step(s, input(k), DT);
  return s;
};
const dist = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function predictTen() {
  const start = { x: 1, y: -2 };
  const p = new NetPredictor(glider, start, pos);
  for (let k = 1; k <= 10; k++) assert.equal(p.predict(input(k), DT), k);
  return { p, start };
}

test("NetPredictor: predict steps the model at once and stamps inputs with seq 1, 2, 3, ...; defaults 0.5 and 100 ms", () => {
  const { p, start } = predictTen();
  assert.deepEqual(p.current, run(start, 1, 10));
  assert.equal(p.pendingCount, 10);
  assert.equal(p.smoothThreshold, 0.5);
  assert.equal(p.correctionSmoothingMs, 100);
});

test("NetPredictor: reconcile with an agreeing server state keeps the prediction and drops acknowledged inputs", () => {
  const { p, start } = predictTen();
  const before = p.current;
  p.reconcile(run(start, 1, 6), 6);
  assert.deepEqual(p.current, before);
  assert.equal(p.pendingCount, 4);
  assert.ok(dist(pos(p.current), p.displayPosition) < 1e-6);
});

test("NetPredictor: reconcile sets the server state at ackSeq and replays the unacknowledged inputs", () => {
  const { p, start } = predictTen();
  const server = run(start, 1, 6);
  server.x += 0.3;
  p.reconcile(server, 6);
  assert.deepEqual(p.current, run(server, 7, 10));
  assert.equal(p.pendingCount, 4);
  p.reconcile(run(server, 7, 10), 10);
  assert.equal(p.pendingCount, 0);
  assert.deepEqual(p.current, run(server, 7, 10));
  assert.equal(p.predict(input(11), DT), 11);
});

test("NetPredictor: an error under smoothThreshold (0.5) blends out over correctionSmoothingMs (100 ms) of predicted time", () => {
  const { p, start } = predictTen();
  const shown = pos(p.current);
  const server = run(start, 1, 6);
  server.x += 0.3;
  p.reconcile(server, 6);
  assert.ok(dist(shown, p.displayPosition) < 1e-5, "the display doesn't jump at the correction");
  let last = dist(pos(p.current), p.displayPosition);
  assert.ok(last >= 0.29 && last <= 0.31, `error ${last}`);
  for (let k = 1; k <= 6; k++) {
    p.predict({ vx: 0, vy: 0 }, DT); // 6 x 1/60 s = 100 ms
    const d = dist(pos(p.current), p.displayPosition);
    assert.ok(d <= last + 1e-6, "the error only shrinks");
    if (k === 3) assert.ok(d >= 0.01 && d <= 0.29, `half way: ${d}`);
    last = d;
  }
  assert.ok(last < 1e-5, `blended out after 100 ms, left ${last}`);
});

test("NetPredictor: an error of smoothThreshold or more snaps", () => {
  const { p, start } = predictTen();
  const server = run(start, 1, 6);
  server.x += 2;
  p.reconcile(server, 6);
  assert.deepEqual(p.current, run(server, 7, 10));
  assert.ok(dist(pos(p.current), p.displayPosition) < 1e-6);
});

test("NetPredictor: reconcile ignores a snapshot older than one already applied", () => {
  const slider = { step: (s: { x: number }, i: { v: number }, dt: number) => ({ x: s.x + i.v * dt }) };
  const p = new NetPredictor(slider, { x: 0 }, (s: { x: number }) => ({ x: s.x, y: 0, z: 0 }));
  for (let k = 1; k <= 10; k++) p.predict({ v: 6 }, 0.1);
  let expected = { x: 3.1 };
  p.reconcile({ x: 3.1 }, 5);
  for (let k = 6; k <= 10; k++) expected = slider.step(expected, { v: 6 }, 0.1);
  assert.deepEqual(p.current, expected);
  p.reconcile({ x: 1.7 }, 3); // arrives late, out of order
  assert.deepEqual(p.current, expected);
  assert.equal(p.pendingCount, 5);
  p.reconcile(expected, 10);
  assert.equal(p.pendingCount, 0);
});

test("NetPredictor: the shipped twins plug in through createMovementModel", () => {
  const model = createMovementModel("TopDown2D", { maxSpeed: 6, accel: 40, decel: 30 });
  const start = { x: 0, y: 0, vx: 0, vy: 0 };
  const p = new NetPredictor(model, start, (s: any) => ({ x: s.x, y: s.y, z: 0 }));
  let expect: any = start;
  for (let k = 0; k < 30; k++) {
    const i = { moveX: 1, moveY: k < 15 ? 1 : 0 };
    p.predict(i, DT);
    expect = model.step(expect, i, DT);
  }
  assert.deepEqual(p.current, expect);
  assert.ok(p.current.x > 0);
});

// ---- the correction is gone within one tick ----------------------------------------------------------

for (const impulse of [0.4, 2.0]) {
  test(`after a server correction of ${impulse} units the local prediction error is below 0.1 within one tick`, () => {
    const params = { maxSpeed: 6, accel: 40, decel: 30 };
    const model = createMovementModel("TopDown2D", params);
    const dt = Math.fround(1 / 30);
    const latencyTicks = 3; // 100 ms each way at 30 Hz, so 6 ticks of unacknowledged inputs
    const p = new NetPredictor(model, { x: 0, y: 0, vx: 0, vy: 0 }, (s: any) => ({ x: s.x, y: s.y, z: 0 }));
    const inputFor = (k: number) => ({ moveX: Math.sin(k / 9) > 0 ? 1 : -1, moveY: k % 40 < 20 ? 1 : 0 });
    const impulseSeq = 60;
    // the server: applies each input when it arrives, in seq order, then the impulse after seq 60
    let server: any = { x: 0, y: 0, vx: 0, vy: 0 };
    const serverAt = new Map<number, any>();
    const toServer: { due: number; seq: number; i: any }[] = [];
    const toClient: { due: number; state: any; ack: number }[] = [];
    const predictedAt = new Map<number, { x: number; y: number }>();
    let correctedAtTick = -1;
    for (let tick = 1; tick <= 200; tick++) {
      // client tick: snapshots that arrived, then this tick's prediction
      for (const s of toClient.filter((m) => m.due === tick)) {
        p.reconcile(s.state, s.ack);
        if (correctedAtTick < 0 && s.ack >= impulseSeq) correctedAtTick = tick;
      }
      const i = inputFor(tick);
      const seq = p.predict(i, dt);
      assert.equal(seq, tick);
      predictedAt.set(seq, { x: p.current.x, y: p.current.y });
      toServer.push({ due: tick + latencyTicks, seq, i });
      // server tick
      let ack = 0;
      for (const m of toServer.filter((m) => m.due === tick)) {
        server = model.step(server, m.i, dt);
        if (m.seq === impulseSeq) server = { ...server, x: Math.fround(server.x + impulse) };
        serverAt.set(m.seq, server);
        ack = m.seq;
      }
      if (ack) toClient.push({ due: tick + latencyTicks, state: { ...server }, ack });
    }
    assert.ok(correctedAtTick > impulseSeq, "the correction reached the client");
    const err = (seq: number) => Math.hypot(predictedAt.get(seq)!.x - serverAt.get(seq).x, predictedAt.get(seq)!.y - serverAt.get(seq).y);
    assert.ok(err(correctedAtTick - 1) >= impulse * 0.9, "the prediction was wrong before the correction arrived");
    for (let seq = correctedAtTick; seq <= 190; seq++) assert.ok(err(seq) < 0.1, `seq ${seq}: prediction error ${err(seq)} after the correction at tick ${correctedAtTick}`);
  });
}
