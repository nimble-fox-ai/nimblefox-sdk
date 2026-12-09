// Tests: time.

import assert from "node:assert/strict";
import test from "node:test";
import { createNimble, TimeSync } from "../src/multiplayer/nimble-multiplayer.ts";
import { joinedRoom } from "./support/parent.ts";
import { rng } from "./support/rng.ts";

/** A virtual local clock, a server clock at local + offset, and a ping/pong path with set one-way delays. */
class Net {
  now = 1000; // local ms; deliberately not 0
  offset = 123_456_789.25; // true server time = local + offset
  up = () => 50;
  down = () => 50;
  readonly sync: any;
  readonly jumps: number[] = [];
  pingsSent = 0;
  #inFlight: { at: number; t: number; server: number }[] = [];

  constructor() {
    this.sync = new TimeSync(() => this.now);
    this.sync.on("jump", (j: number) => this.jumps.push(j));
  }

  get trueServer() {
    return this.now + this.offset;
  }

  get error() {
    return this.sync.serverNow() - this.trueServer;
  }

  /** Advances the clock in 1 ms steps; delivers due pongs; every 16 ms takes due pings and calls `eachFrame`. */
  run(ms: number, eachFrame?: (n: Net) => void) {
    for (const end = this.now + ms; this.now < end; ) {
      this.now += 1;
      for (const p of this.#inFlight.filter((p) => p.at <= this.now)) {
        this.#inFlight.splice(this.#inFlight.indexOf(p), 1);
        this.sync.onPong(p.t, p.server);
      }
      if (this.now % 16 !== 0) continue;
      for (let t = this.sync.takePing(); t !== undefined; t = this.sync.takePing()) {
        this.pingsSent++;
        const up = this.up(), down = this.down();
        this.#inFlight.push({ at: t + up + down, t, server: t + up + this.offset }); // the server stamps its time when it answers
      }
      eachFrame?.(this);
    }
  }
}

function synced(rtt = 100) {
  const n = new Net();
  n.up = () => rtt / 2;
  n.down = () => rtt / 2;
  n.sync.start();
  n.run(5000);
  return n;
}

const near = (got: number, want: number, tol: number, what: string) => assert.ok(Math.abs(got - want) <= tol, `${what}: ${got} vs ${want} ± ${tol}`);

test("NimbleTime: a burst of 5 pings at connect, then one every 2 s", () => {
  const n = new Net();
  assert.equal(n.sync.isSynced, false);
  n.sync.start();
  n.run(500);
  assert.equal(n.pingsSent, 5);
  n.run(10_000);
  assert.ok(n.pingsSent - 5 >= 4 && n.pingsSent - 5 <= 6, `${n.pingsSent - 5} pings in 10 s`);
});

test("NimbleTime: with a steady 100 ms RTT, serverNow, rtt and jitter are right and conversions agree", () => {
  const n = synced();
  assert.equal(n.sync.isSynced, true);
  near(n.error, 0, 1, "error");
  near(n.sync.rtt, 100, 1, "rtt");
  assert.ok(n.sync.jitter >= 0 && n.sync.jitter <= 1, `jitter ${n.sync.jitter}`);
  near(n.sync.toServer(n.now) - n.sync.serverNow(), 0, 1e-6, "toServer(now)");
  near(n.sync.toLocal(n.sync.toServer(4321.5)), 4321.5, 1e-6, "toLocal(toServer(x))");
  near(n.sync.toServer(n.now + 250) - n.sync.serverNow(), 250, 1e-6, "toServer(now + 250)");
});

test("100 ms RTT and 20 ms jitter: |serverNow - true| <= 15 ms after 10 s; monotonic; slews <= 5 ms/s without a jump", () => {
  const r = rng(859);
  const n = new Net();
  n.up = () => 40 + r() * 20;
  n.down = () => 40 + r() * 20;
  n.sync.start();
  let lastNow: number | undefined, lastServer: number | undefined, jumpsSeen = 0;
  const problems: string[] = [];
  n.run(10_000, (net) => {
    const server = net.sync.serverNow();
    if (lastServer !== undefined && server < lastServer) problems.push(`went back at ${net.now}: ${lastServer} -> ${server}`);
    if (net.sync.isSynced && lastNow !== undefined && net.jumps.length === jumpsSeen) {
      const step = Math.abs(server - net.now - (lastServer! - lastNow));
      if (step > (5 * (net.now - lastNow)) / 1000 + 1e-6) problems.push(`stepped ${step.toFixed(3)} ms in ${net.now - lastNow} ms at ${net.now} without a jump`);
    }
    if (net.sync.isSynced) {
      lastNow = net.now;
      lastServer = server;
      jumpsSeen = net.jumps.length;
    } else {
      lastNow = undefined;
      lastServer = server;
    }
  });
  assert.deepEqual(problems.slice(0, 5), []);
  near(n.error, 0, 15, "error after 10 s");
  near(n.sync.rtt, 100, 20, "rtt");
  assert.ok(n.sync.jitter >= 1 && n.sync.jitter <= 40, `jitter ${n.sync.jitter}`);
});

test("NimbleTime: a server clock jump over 250 ms is applied at once and raises jump", () => {
  const n = synced();
  const before = n.jumps.length;
  n.offset += 1000;
  n.up = () => 30;
  n.down = () => 30; // the new samples have the lowest RTT, so they win the min-RTT choice
  n.run(2500);
  assert.equal(n.jumps.length, before + 1);
  near(n.jumps.at(-1)!, 1000, 10, "jump");
  near(n.error, 0, 1, "error");
});

for (const shift of [40, -40]) {
  test(`NimbleTime: a correction of ${shift} ms (<= 250) slews at no more than 5 ms per second, stays monotonic and converges`, () => {
    const n = synced();
    const before = n.jumps.length;
    n.offset += shift;
    n.up = () => 40;
    n.down = () => 40;
    let lastNow = n.now, lastServer = n.sync.serverNow();
    const problems: string[] = [];
    n.run(30_000, (net) => {
      const server = net.sync.serverNow();
      if (server < lastServer) problems.push(`went back at ${net.now}`);
      const step = Math.abs(server - net.now - (lastServer - lastNow));
      if (step > (5 * (net.now - lastNow)) / 1000 + 1e-6) problems.push(`stepped ${step.toFixed(3)} ms at ${net.now}`);
      lastNow = net.now;
      lastServer = server;
    });
    assert.deepEqual(problems.slice(0, 5), []);
    assert.equal(n.jumps.length, before);
    near(n.error, 0, 1, "error");
  });
}

test("NimbleTime: a small correction can't be done in 2 s (<= 5 ms/s)", () => {
  const n = synced();
  n.offset += 40;
  n.up = () => 40;
  n.down = () => 40;
  n.run(4100); // at most 4.1 s of slewing at 5 ms/s = 20.5 ms of the 40
  assert.ok(n.error <= -19, `corrected faster than 5 ms/s: error ${n.error}`);
});

for (const [interval, expected] of [[50, 100], [1000 / 60, 50], [200, 250], [100, 200]]) {
  test(`NimbleTime: interpolationDelay = 2 snapshot intervals + 2 x jitter, clamped to 50-250 (interval ${interval.toFixed(1)} -> ${expected}); renderTime = serverNow - delay`, () => {
    const n = synced();
    n.sync.snapshotInterval = interval;
    near(n.sync.interpolationDelay, expected, 2, "interpolationDelay");
    near(n.sync.renderTime - (n.sync.serverNow() - n.sync.interpolationDelay), 0, 1e-6, "renderTime");
  });
}

test("NimbleTime: the interpolation delay grows with jitter", () => {
  const r = rng(18);
  const n = new Net();
  n.up = () => 40 + r() * 20;
  n.down = () => 40 + r() * 20;
  n.sync.start();
  n.run(10_000);
  n.sync.snapshotInterval = 50;
  assert.ok(n.sync.jitter > 1);
  near(n.sync.interpolationDelay, Math.min(250, Math.max(50, 100 + 2 * n.sync.jitter)), 0.5, "interpolationDelay");
});

test("NimbleTime: defaults: snapshotInterval 50 (20 Hz)", () => {
  assert.equal(new TimeSync(() => 0).snapshotInterval, 50);
});

test("NimbleTime: start() on a reconnect forgets the old samples, so the new host's clock applies at once", () => {
  let now = 1000;
  const sync = new TimeSync(() => now);
  let jump = 0;
  sync.on("jump", (j: number) => (jump = j));
  let rtt = 20, offset = 1000;
  const run = (ms: number) => {
    const pending: { at: number; t: number }[] = [];
    for (const end = now + ms; now < end; now += 1) {
      for (let t = sync.takePing(); t !== undefined; t = sync.takePing()) pending.push({ at: t + rtt, t });
      for (let k = pending.length - 1; k >= 0; k--)
        if (pending[k].at <= now) {
          sync.onPong(pending[k].t, pending[k].t + rtt / 2 + offset);
          pending.splice(k, 1);
        }
    }
  };
  sync.start();
  run(5000);
  near(sync.serverNow() - (now + 1000), 0, 1, "host A");
  rtt = 60;
  offset = 5000;
  sync.start();
  run(1000);
  near(jump, 4000, 10, "jump to host B");
  near(sync.serverNow() - (now + 5000), 0, 1, "host B");
  near(sync.rtt, 60, 1, "rtt");
  assert.equal(sync.isSynced, true);
});

// ---- through the room (bridge mode): the SDK's own time object ----------------------------------------------------

test("NimbleTime in the room: 5 nf:room:ping within 500 ms of joined, then one every 2 s, through the port", async () => {
  const s = await joinedRoom(createNimble);
  const joinedAt = s.clock.now() - 50;
  await s.run(500);
  const pings = () => s.parent.received.filter((r) => r.msg.type === "nf:room:ping");
  assert.equal(pings().length, 5, "the connect burst");
  assert.ok(pings().every((p) => p.at - joinedAt <= 560 && typeof p.msg.t === "number" && Number.isFinite(p.msg.t)));
  await s.run(10_000);
  const later = pings().length - 5;
  assert.ok(later >= 4 && later <= 6, `${later} pings in 10 s`);
  assert.deepEqual(s.parent.problems, []);
});

test("in the room: 100 ms RTT, 20 ms jitter on the bridge: time.serverNow() within 15 ms after 10 s, no step over 5 ms/s without a jump", async () => {
  const r = rng(1117);
  const offset = 987_654_321.5;
  const s = await joinedRoom(createNimble, { latency: () => 40 + r() * 20, serverOffset: offset });
  const time = s.nimble.time;
  const jumps: number[] = [];
  time.on("jump", (j: number) => jumps.push(j));
  let lastNow: number | undefined, lastServer: number | undefined, jumpsSeen = 0;
  const problems: string[] = [];
  await s.run(10_000, {
    each: () => {
      if (!time.isSynced) return;
      const now = s.clock.now(), server = time.serverNow();
      if (lastServer !== undefined && server < lastServer) problems.push(`went back at ${now}`);
      if (lastNow !== undefined && jumps.length === jumpsSeen) {
        const step = Math.abs(server - now - (lastServer! - lastNow));
        if (step > (5 * (now - lastNow)) / 1000 + 1e-6) problems.push(`stepped ${step.toFixed(3)} ms at ${now} without a jump`);
      }
      lastNow = now;
      lastServer = server;
      jumpsSeen = jumps.length;
    },
  });
  assert.equal(time.isSynced, true);
  assert.deepEqual(problems.slice(0, 5), []);
  near(time.serverNow(), s.clock.now() + offset, 15, "serverNow after 10 s");
  near(time.rtt, 100, 25, "rtt");
  assert.equal(time.tickRate, 20, "welcome.limits.tickHz");
  assert.deepEqual(s.parent.problems, []);
});
