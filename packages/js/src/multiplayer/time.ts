// NimbleTime: the server clock as a client sees it, with the same fixed algorithm as the C# SDK's
// NimbleTimeSync: a burst of 5 pings at connect, then one every 2 s; the offset of the minimum-RTT sample of the
// last 10; corrections slew at ≤ 5 ms per second of local time, and a change over 250 ms applies at once with `jump`.
import { Emitter } from "./emitter.ts";

const BURST_PINGS = 5;
const BURST_SPACING_MS = 100;
const PING_INTERVAL_MS = 2000;
const SAMPLE_WINDOW = 10;
const MAX_SLEW_MS_PER_S = 5;
const JUMP_THRESHOLD_MS = 250;

export class TimeSync extends Emitter {
  readonly #clock: () => number;
  #samples: { rtt: number; offset: number }[] = [];
  #nextSample = 0;
  #started = false;
  #burstLeft = 0;
  #startedAt = 0;
  #nextPingAt = 0;
  #offset = 0;
  #targetOffset = 0;
  #slewedAt = 0;

  isSynced = false;
  rtt = 0;
  jitter = 0;
  /** The interval between the server's snapshots (default 50 ms, 20 Hz). */
  snapshotInterval = 50;

  /** `localClockMs`: a monotonic local clock, read whenever a value is asked for. */
  constructor(localClockMs: () => number) {
    super();
    this.#clock = localClockMs;
  }

  /** 2 snapshot intervals + 2 × jitter, clamped to 50–250 ms. */
  get interpolationDelay(): number {
    return Math.min(250, Math.max(50, 2 * this.snapshotInterval + 2 * this.jitter));
  }

  serverNow(): number {
    return this.toServer(this.#clock());
  }

  /** The time remote objects are drawn at. */
  get renderTime(): number {
    return this.serverNow() - this.interpolationDelay;
  }

  toServer(localMs: number): number {
    return localMs + this.#currentOffset();
  }

  toLocal(serverMs: number): number {
    return serverMs - this.#currentOffset();
  }

  /**
   * Called on every connect: starts the ping schedule. A reconnect (maybe to another host) forgets the previous
   * connection's samples and RTT, but keeps the offset, so the first new sample slews or jumps from it.
   */
  start(): void {
    this.#samples = [];
    this.#nextSample = 0;
    this.rtt = 0;
    this.jitter = 0;
    this.#started = true;
    this.#startedAt = this.#nextPingAt = this.#clock();
    this.#burstLeft = BURST_PINGS;
  }

  /** The local send time of a ping that is due (sent as `nf:room:ping.t`), or undefined. */
  takePing(): number | undefined {
    if (!this.#started) return undefined;
    const now = this.#clock();
    if (now < this.#nextPingAt) return undefined;
    if (this.#burstLeft > 0) {
      this.#burstLeft--;
      this.#nextPingAt = this.#burstLeft > 0 ? this.#startedAt + (BURST_PINGS - this.#burstLeft) * BURST_SPACING_MS : now + PING_INTERVAL_MS;
    } else {
      this.#nextPingAt += PING_INTERVAL_MS;
      if (this.#nextPingAt <= now) this.#nextPingAt = now + PING_INTERVAL_MS; // after a pause, no catch-up run of pings
    }
    return now;
  }

  /** A pong: the ping's echoed local time `t` and the server's time when it answered. */
  onPong(t: number, serverTime: number): void {
    const now = this.#clock();
    const rtt = now - t;
    if (!(rtt >= 0) || !Number.isFinite(serverTime)) return;
    if (this.#samples.length === 0) {
      this.rtt = rtt;
      this.jitter = 0;
    } else {
      // RFC 6298's smoothing (α = 1/8, β = 1/4), started at zero jitter.
      this.jitter += (Math.abs(this.rtt - rtt) - this.jitter) / 4;
      this.rtt += (rtt - this.rtt) / 8;
    }
    this.#samples[this.#nextSample] = { rtt, offset: serverTime + rtt / 2 - now };
    this.#nextSample = (this.#nextSample + 1) % SAMPLE_WINDOW;
    let best = this.#samples[0];
    for (const s of this.#samples) if (s.rtt < best.rtt) best = s;

    this.#slew(now);
    this.#targetOffset = best.offset;
    if (!this.isSynced) {
      this.#offset = this.#targetOffset;
      this.isSynced = true;
    } else if (Math.abs(this.#targetOffset - this.#offset) > JUMP_THRESHOLD_MS) {
      const change = this.#targetOffset - this.#offset;
      this.#offset = this.#targetOffset;
      this.emit("jump", change);
    }
  }

  #currentOffset(): number {
    this.#slew(this.#clock());
    return this.#offset;
  }

  /** Moves the applied offset towards the target by at most 5 ms per second elapsed. */
  #slew(now: number): void {
    const elapsed = now - this.#slewedAt;
    this.#slewedAt = now;
    if (elapsed <= 0 || this.#offset === this.#targetOffset) return;
    const step = (MAX_SLEW_MS_PER_S * elapsed) / 1000;
    const gap = this.#targetOffset - this.#offset;
    this.#offset = Math.abs(gap) <= step ? this.#targetOffset : this.#offset + Math.sign(gap) * step;
  }
}
