// Tests: interp.

import assert from "node:assert/strict";
import test from "node:test";
import { Interpolator, TimeSync } from "../src/multiplayer/nimble-multiplayer.ts";
import { rng } from "./support/rng.ts";

const dist = (a: { x: number; y: number; z?: number }, b: { x: number; y: number; z?: number }) => Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));

test("Interpolator: nothing before the first push; the oldest before it; z defaults to 0", () => {
  const it = new Interpolator();
  assert.equal(it.sample(1000), undefined);
  it.push(1000, { x: 1, y: 2 });
  assert.deepEqual(it.sample(500), { x: 1, y: 2, z: 0 });
  it.push(1100, { x: 3, y: 6, z: 1 });
  assert.deepEqual(it.sample(900), { x: 1, y: 2, z: 0 });
});

test("Interpolator: linear between the samples around the render time", () => {
  const it = new Interpolator();
  it.push(1000, { x: 0, y: 0, z: 0 });
  it.push(1050, { x: 10, y: -5, z: 2 });
  it.push(1100, { x: 10, y: 5, z: 2 });
  const a = it.sample(1025)!, b = it.sample(1090)!;
  assert.ok(dist(a, { x: 5, y: -2.5, z: 1 }) < 1e-9, JSON.stringify(a));
  assert.ok(dist(b, { x: 10, y: 3, z: 2 }) < 1e-9, JSON.stringify(b));
  assert.ok(dist(it.sample(1050)!, { x: 10, y: -5, z: 2 }) < 1e-9);
});

test("Interpolator: after the newest sample it extrapolates for at most extrapolateMs (default 100), then holds", () => {
  const it = new Interpolator();
  it.push(1000, { x: 0, y: 0 });
  it.push(1050, { x: 5, y: 0 }); // 0.1 units per ms
  assert.ok(dist(it.sample(1080)!, { x: 8, y: 0 }) < 1e-9);
  assert.ok(dist(it.sample(1150)!, { x: 15, y: 0 }) < 1e-9);
  assert.ok(dist(it.sample(1400)!, { x: 15, y: 0 }) < 1e-9, "held after 100 ms");
  const short = new Interpolator({ extrapolateMs: 20 });
  short.push(1000, { x: 0, y: 0 });
  short.push(1050, { x: 5, y: 0 });
  assert.ok(dist(short.sample(1200)!, { x: 7, y: 0 }) < 1e-9);
});

test("Interpolator: a sample not newer than the newest is ignored", () => {
  const it = new Interpolator();
  it.push(1000, { x: 0, y: 0 });
  it.push(1100, { x: 10, y: 0 });
  it.push(1050, { x: 99, y: 99 }); // late and out of order
  it.push(1100, { x: -7, y: 0 }); // a duplicate time
  assert.ok(dist(it.sample(1050)!, { x: 5, y: 0 }) < 1e-9);
  assert.ok(dist(it.sample(1100)!, { x: 10, y: 0 }) < 1e-9);
});

test("Interpolator: a segment longer than teleportDistance snaps instead of sliding", () => {
  const it = new Interpolator({ teleportDistance: 3 });
  it.push(1000, { x: 0, y: 0 });
  it.push(1050, { x: 2, y: 0 }); // 2 units: interpolated
  it.push(1100, { x: 50, y: 0 }); // 48 units: a teleport
  assert.ok(dist(it.sample(1025)!, { x: 1, y: 0 }) < 1e-9);
  assert.ok(dist(it.sample(1099)!, { x: 2, y: 0 }) < 1e-9, "stays at the start until the end's time");
  assert.ok(dist(it.sample(1100)!, { x: 50, y: 0 }) < 1e-9);
});

// ---- under `4g` ------------------------------------------------------------------------------------------

type Pos = { x: number; y: number };

/**
 * A server ticking at `tickHz` sends a snapshot of an entity on `path` every tick through a `4g`-like link; the client
 * syncs its clock with pings over the same link, pushes each snapshot that arrives into an Interpolator and draws at
 * `time.renderTime` 60 times a second. Returns the drawn positions with the true position at each frame's renderTime.
 */
function simulate(opts: { path: (serverMs: number) => Pos; seconds: number; seed: number; jitter: number; loss: number; baseOneWay: number; tickHz?: number }) {
  const r = rng(opts.seed);
  const tickMs = 1000 / (opts.tickHz ?? 20);
  const offset = 7_654_321.125;
  const oneWay = () => opts.baseOneWay + (r() * 2 - 1) * (opts.jitter / 2);
  let now = 1000;
  const time = new TimeSync(() => now);
  time.snapshotInterval = tickMs;
  const interp = new Interpolator();
  const pongs: { at: number; t: number; server: number }[] = [];
  const snaps: { at: number; serverMs: number; pos: Pos }[] = [];
  const sent: Pos[] = [];
  const frames: { renderTime: number; drawn: Pos | undefined; truth: Pos }[] = [];
  let nextTickServer = Math.ceil((now + offset) / tickMs) * tickMs;
  let nextFrame = now;
  time.start();
  for (const end = now + opts.seconds * 1000; now < end; now += 1) {
    const serverNow = now + offset;
    while (nextTickServer <= serverNow) {
      const pos = opts.path(nextTickServer);
      sent.push(pos);
      if (r() >= opts.loss) snaps.push({ at: now + oneWay(), serverMs: nextTickServer, pos });
      nextTickServer += tickMs;
    }
    snaps.sort((a, b) => a.at - b.at);
    while (snaps.length && snaps[0].at <= now) {
      const s = snaps.shift()!;
      interp.push(s.serverMs, s.pos);
    }
    for (let k = pongs.length - 1; k >= 0; k--)
      if (pongs[k].at <= now) {
        time.onPong(pongs[k].t, pongs[k].server);
        pongs.splice(k, 1);
      }
    for (let t = time.takePing(); t !== undefined; t = time.takePing()) {
      const up = oneWay(), down = oneWay();
      pongs.push({ at: t + up + down, t, server: t + up + offset });
    }
    if (now >= nextFrame) {
      nextFrame += 1000 / 60;
      const rt = time.renderTime;
      frames.push({ renderTime: rt, drawn: time.isSynced ? interp.sample(rt) : undefined, truth: opts.path(rt) });
    }
  }
  let largestTick = 0;
  for (let i = 1; i < sent.length; i++) largestTick = Math.max(largestTick, dist(sent[i], sent[i - 1]));
  return { frames, largestTick };
}

test("under 4g, in >= 99% of rendered frames a remote entity moves no more than its largest one-tick displacement", () => {
  const path = (ms: number) => {
    const t = ms / 1000;
    return { x: 6 * Math.sin(t * 0.9) + 0.4 * t, y: 4 * Math.cos(t * 1.3) };
  };
  for (const seed of [4, 40, 400]) {
    const { frames, largestTick } = simulate({ path, seconds: 30, seed, baseOneWay: 30, jitter: 20, loss: 0.005 });
    const drawn = frames.slice(120).filter((f) => f.drawn); // after 2 s of warm-up
    assert.ok(drawn.length > 1500, `${drawn.length} frames drawn`);
    let jumps = 0;
    for (let i = 1; i < drawn.length; i++) if (dist(drawn[i].drawn!, drawn[i - 1].drawn!) > largestTick + 1e-9) jumps++;
    assert.ok(jumps / drawn.length <= 0.01, `seed ${seed}: ${jumps} of ${drawn.length} frames moved more than one tick (${largestTick.toFixed(3)})`);
    // and the entity is drawn where it was at renderTime, give or take a tick of movement
    const far = drawn.filter((f) => dist(f.drawn!, f.truth) > largestTick).length;
    assert.ok(far / drawn.length <= 0.01, `seed ${seed}: ${far} frames drawn over a tick away from the true path`);
  }
});

test("with 20 ms jitter and no loss, a constant-velocity entity is drawn on its true path within 2% of a tick's movement", () => {
  const path = (ms: number) => ({ x: (ms / 1000) * 3 - 20_000, y: (ms / 1000) * -4 + 30_000 }); // 5 units/s
  const { frames, largestTick } = simulate({ path, seconds: 20, seed: 63, baseOneWay: 30, jitter: 20, loss: 0 });
  const drawn = frames.slice(120).filter((f) => f.drawn);
  const worst = Math.max(...drawn.map((f) => dist(f.drawn!, f.truth)));
  assert.ok(worst <= 0.02 * largestTick, `worst deviation ${worst} vs a tick of ${largestTick}`);
});
