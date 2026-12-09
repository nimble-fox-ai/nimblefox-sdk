// Snapshot interpolation for remote entities: draw at `time.renderTime`, linear between the two samples
// around it; before the oldest, the oldest; after the newest, extrapolate along the newest segment for at most
// `extrapolateMs`, then hold. A segment longer than `teleportDistance` isn't slid along: its start until its end's time.

export type Point = { x: number; y: number; z?: number };
type Sample = { t: number; x: number; y: number; z: number };

/** Samples kept; at 20–60 Hz this is seconds of history, far more than the 250 ms render delay needs. */
const KEEP = 64;

export class Interpolator {
  readonly extrapolateMs: number;
  readonly teleportDistance: number;
  #samples: Sample[] = [];

  constructor(options: { extrapolateMs?: number; teleportDistance?: number } = {}) {
    this.extrapolateMs = options.extrapolateMs ?? 100;
    this.teleportDistance = options.teleportDistance ?? Infinity;
  }

  /** A sample at a server time; one not newer than the newest is ignored (late or duplicate). */
  push(serverTimeMs: number, p: Point): void {
    const last = this.#samples[this.#samples.length - 1];
    if (last && !(serverTimeMs > last.t)) return;
    this.#samples.push({ t: serverTimeMs, x: p.x, y: p.y, z: p.z ?? 0 });
    if (this.#samples.length > KEEP) this.#samples.shift();
  }

  sample(renderTimeMs: number): { x: number; y: number; z: number } | undefined {
    const s = this.#samples;
    if (s.length === 0) return undefined;
    const first = s[0];
    if (s.length === 1 || renderTimeMs <= first.t) return point(first);
    const newest = s[s.length - 1];
    if (renderTimeMs >= newest.t) {
      const prev = s[s.length - 2];
      if (this.#teleport(prev, newest)) return point(newest);
      const ahead = Math.min(renderTimeMs - newest.t, this.extrapolateMs);
      return lerp(prev, newest, 1 + ahead / (newest.t - prev.t));
    }
    let hi = s.length - 1;
    while (s[hi - 1].t > renderTimeMs) hi--;
    const a = s[hi - 1];
    const b = s[hi];
    if (this.#teleport(a, b)) return point(renderTimeMs < b.t ? a : b);
    return lerp(a, b, (renderTimeMs - a.t) / (b.t - a.t));
  }

  #teleport(a: Sample, b: Sample): boolean {
    return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > this.teleportDistance;
  }
}

const point = (s: Sample) => ({ x: s.x, y: s.y, z: s.z });

function lerp(a: Sample, b: Sample, k: number) {
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k };
}
