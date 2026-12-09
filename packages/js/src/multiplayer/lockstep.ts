// The lockstep and rollback core, the same session as the C# SDK's LockstepSession. It never
// touches the network: the room wiring sends what `localInput` and `checksum` raise to the relay and feeds back what
// the relay delivers through `addRemoteInput` and `addRemoteChecksum`.
import { Emitter } from "./emitter.ts";

export type Simulation<I> = {
  step(inputsBySeat: I[], frame: number): void;
  /** The complete state. */
  save(): Uint8Array;
  load(bytes: Uint8Array): void;
  /** A u32, e.g. FNV-1a over the save bytes. */
  checksum(): number;
};

export type LockstepConfig<I> = {
  mode: "rollback" | "delay";
  frameRate: number;
  inputDelay: number;
  maxRollback: number;
  checksumEvery: number;
  seats: number;
  localSeat: number;
  encodeInput(input: I): Uint8Array;
  decodeInput(bytes: Uint8Array): I;
  defaultInput: I;
};

export const LOCKSTEP_DEFAULTS = Object.freeze({ mode: "rollback", frameRate: 60, inputDelay: 2, maxRollback: 8, checksumEvery: 30, seats: 2, localSeat: 0 } as const);

const NEVER = Number.MAX_SAFE_INTEGER;

/** Two inputs are the same iff their encodings are byte-equal. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Events: `localInput` (frame, input) for the relay; `checksum` (frame, value) after a confirmed frame; `rollback`
 * (frame) after re-simulating from it; `desync` (frame) when a peer's checksum differs from ours.
 */
export class LockstepSession<I> extends Emitter {
  readonly #sim: Simulation<I>;
  readonly #cfg: LockstepConfig<I>;
  readonly #rollback: boolean;
  readonly #ring: number;
  readonly #inputWindow: number;
  // Confirmed inputs per seat by frame, and per seat the last frame up to which every input is confirmed.
  readonly #confirmed: Map<number, I>[] = [];
  readonly #contiguous: number[] = [];
  #lastLocal: I;
  // Rollback: the state at the start of each recent frame and the encodings it was simulated with, by frame % ring.
  readonly #saved: Uint8Array[] = [];
  readonly #used: Uint8Array[][] = [];
  #rollbackTo = NEVER;
  // Checksums: after the latest step of each checksum frame not yet reported; reported ones; peers' early ones.
  readonly #stepSums = new Map<number, number>();
  readonly #ownSums = new Map<number, number>();
  readonly #remoteSums = new Map<string, number>();
  readonly #desynced = new Set<number>();
  #nextChecksum = 0;

  /** The next frame to simulate (= frames simulated so far). */
  frame = 0;
  /** True while re-simulating after a rollback: skip sounds and particles. */
  isResimulating = false;
  /** Remote inputs and checksums dropped because their seat doesn't exist or their frame is implausibly far ahead. */
  rejectedCount = 0;

  constructor(sim: Simulation<I>, cfg: Partial<LockstepConfig<I>> & Pick<LockstepConfig<I>, "encodeInput" | "decodeInput" | "defaultInput">) {
    super();
    const c = { ...LOCKSTEP_DEFAULTS, ...cfg } as LockstepConfig<I>;
    const int = (v: number, min: number) => Number.isInteger(v) && v >= min;
    if (!int(c.seats, 1) || !int(c.localSeat, 0) || c.localSeat >= c.seats || !int(c.inputDelay, 0) || !int(c.maxRollback, 0) || !int(c.checksumEvery, 1) || !int(c.frameRate, 1))
      throw new RangeError("invalid lockstep config");
    if (c.mode !== "rollback" && c.mode !== "delay") throw new RangeError("lockstep mode is rollback or delay");
    this.#sim = sim;
    this.#cfg = c;
    this.#rollback = c.mode === "rollback";
    this.#ring = c.maxRollback + 2;
    // No honest peer runs this far ahead: it would be waiting for our inputs (10 s of frames is ample).
    this.#inputWindow = c.inputDelay + c.maxRollback + 10 * c.frameRate;
    for (let s = 0; s < c.seats; s++) {
      this.#confirmed.push(new Map());
      this.#contiguous.push(c.inputDelay - 1); // frames before the delay are the default input for everyone
    }
    this.#lastLocal = c.defaultInput;
  }

  /** The local input for frame `frame + inputDelay`; later calls before `frame` changes are ignored. */
  setLocalInput(input: I): void {
    const frame = this.frame + this.#cfg.inputDelay;
    if (this.#confirmed[this.#cfg.localSeat].has(frame)) return;
    this.#confirm(this.#cfg.localSeat, frame, input);
    this.#lastLocal = input;
    this.emit("localInput", frame, input);
  }

  /** A peer's input, relayed by the server (which stamps the seat). */
  addRemoteInput(seat: number, frame: number, input: I): void {
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.#cfg.seats || !Number.isInteger(frame) || frame > this.frame + this.#inputWindow) {
      this.rejectedCount++;
      return;
    }
    if (seat === this.#cfg.localSeat || frame <= this.#contiguous[seat] || this.#confirmed[seat].has(frame)) return;
    this.#confirm(seat, frame, input);
    // A frame already simulated with a different (predicted) input is re-simulated on the next tick. Such a frame is
    // never older than maxRollback: tick doesn't run ahead of that.
    if (this.#rollback && frame < this.frame && !sameBytes(this.#used[frame % this.#ring][seat], this.#cfg.encodeInput(input)))
      this.#rollbackTo = Math.min(this.#rollbackTo, frame);
  }

  /** A peer's checksum, relayed by the server; raises `desync` when it differs from ours. */
  addRemoteChecksum(seat: number, frame: number, value: number): void {
    const every = this.#cfg.checksumEvery;
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.#cfg.seats || !Number.isInteger(frame) || frame > this.#nextChecksum + 64 * every) {
      this.rejectedCount++;
      return;
    }
    if (seat === this.#cfg.localSeat || frame % every !== 0) return;
    const own = this.#ownSums.get(frame);
    if (own !== undefined) {
      if (own !== value >>> 0) this.#desync(frame);
    } else if (frame >= this.#nextChecksum) this.#remoteSums.set(`${seat}:${frame}`, value >>> 0);
  }

  /** Simulates frame `frame` and returns true, or returns false while it has to wait for input. */
  tick(): boolean {
    if (this.#rollbackTo < this.frame) this.#rollBack();
    this.#rollbackTo = NEVER;
    const ready = this.#rollback ? this.#rollbackDepthAfterStep() <= this.#cfg.maxRollback : this.#allRemoteConfirmed(this.frame);
    if (ready) {
      if (!this.#confirmed[this.#cfg.localSeat].has(this.frame + this.#cfg.inputDelay)) this.setLocalInput(this.#lastLocal); // the game skipped a frame
      this.#simulate(this.frame);
      this.frame++;
      if (this.frame % 64 === 0) this.#prune();
    }
    this.#reportChecksums();
    return ready;
  }

  #rollBack(): void {
    const from = this.#rollbackTo;
    this.#sim.load(this.#saved[from % this.#ring]);
    this.isResimulating = true;
    try {
      for (let f = from; f < this.frame; f++) this.#simulate(f);
    } finally {
      this.isResimulating = false;
    }
    this.emit("rollback", from);
  }

  /** How deep a rollback could go after simulating this frame: to the earliest predicted input. */
  #rollbackDepthAfterStep(): number {
    let earliestPredicted = NEVER;
    for (let s = 0; s < this.#cfg.seats; s++) if (s !== this.#cfg.localSeat) earliestPredicted = Math.min(earliestPredicted, this.#contiguous[s] + 1);
    return earliestPredicted > this.frame ? 0 : this.frame + 1 - earliestPredicted;
  }

  #allRemoteConfirmed(frame: number): boolean {
    for (let s = 0; s < this.#cfg.seats; s++) if (s !== this.#cfg.localSeat && this.#contiguous[s] < frame && !this.#confirmed[s].has(frame)) return false;
    return true;
  }

  #simulate(frame: number): void {
    const slot = frame % this.#ring;
    if (this.#rollback) this.#saved[slot] = Uint8Array.from(this.#sim.save());
    const inputs: I[] = [];
    for (let s = 0; s < this.#cfg.seats; s++) inputs.push(this.#inputFor(s, frame));
    if (this.#rollback) this.#used[slot] = inputs.map((i) => Uint8Array.from(this.#cfg.encodeInput(i)));
    this.#sim.step(inputs, frame);
    if (frame % this.#cfg.checksumEvery === 0) this.#stepSums.set(frame, this.#sim.checksum() >>> 0);
  }

  /** The confirmed input, or the prediction: the seat's latest confirmed input. */
  #inputFor(seat: number, frame: number): I {
    const c = this.#cfg;
    if (frame < c.inputDelay) return c.defaultInput;
    const input = this.#confirmed[seat].get(frame);
    if (input !== undefined) return input;
    const latest = this.#contiguous[seat];
    return latest < c.inputDelay ? c.defaultInput : (this.#confirmed[seat].get(latest) as I);
  }

  #confirm(seat: number, frame: number, input: I): void {
    const c = this.#confirmed[seat];
    c.set(frame, input);
    while (c.has(this.#contiguous[seat] + 1)) this.#contiguous[seat]++;
  }

  /** Reports checksum frames once every input up to them is confirmed, in frame order. */
  #reportChecksums(): void {
    const allConfirmed = Math.min(...this.#contiguous);
    while (this.#nextChecksum < this.frame && this.#nextChecksum <= allConfirmed && this.#nextChecksum < this.#rollbackTo) {
      const frame = this.#nextChecksum;
      this.#nextChecksum += this.#cfg.checksumEvery;
      const sum = this.#stepSums.get(frame) as number;
      this.#stepSums.delete(frame);
      this.#ownSums.set(frame, sum);
      this.emit("checksum", frame, sum);
      for (let s = 0; s < this.#cfg.seats; s++) {
        const key = `${s}:${frame}`;
        const theirs = this.#remoteSums.get(key);
        if (theirs === undefined) continue;
        this.#remoteSums.delete(key);
        if (theirs !== sum) this.#desync(frame);
      }
    }
  }

  #desync(frame: number): void {
    if (this.#desynced.has(frame)) return;
    this.#desynced.add(frame);
    this.emit("desync", frame);
  }

  /** Drops inputs no rollback or prediction can need, and old checksums and desync frames. */
  #prune(): void {
    const oldestFrame = this.frame - this.#ring;
    for (let s = 0; s < this.#cfg.seats; s++) {
      const keepFrom = Math.min(this.#contiguous[s], oldestFrame);
      for (const f of this.#confirmed[s].keys()) if (f < keepFrom) this.#confirmed[s].delete(f);
    }
    const oldestSum = this.#nextChecksum - 64 * this.#cfg.checksumEvery;
    for (const f of this.#ownSums.keys()) if (f < oldestSum) this.#ownSums.delete(f);
    for (const f of this.#desynced) if (f < oldestSum) this.#desynced.delete(f);
  }
}
