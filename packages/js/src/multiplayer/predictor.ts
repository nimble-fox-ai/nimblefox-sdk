// Client-side prediction of the local player, as the C# SDK's NetPredictor: inputs step the
// movement model at once, and each server state at `ackSeq` is reconciled by replaying the inputs the server hasn't
// acknowledged yet. Small corrections blend out of `displayPosition`; large ones snap.
import { MOVEMENT_MODELS } from "../protocol/twins.ts";

export type Vec3 = { x: number; y: number; z: number };
export type Model<S, I> = { step(state: S, input: I, dt: number): S };

/** One of the four shipped twins with its parameters bound: the same steps as the server's. */
export function createMovementModel(name: string, params: Record<string, number>): Model<any, any> {
  const twin = Object.hasOwn(MOVEMENT_MODELS, name) ? MOVEMENT_MODELS[name] : undefined;
  if (!twin) throw new RangeError(`unknown movement model ${name}`);
  return { step: (state, input, dt) => twin.step(state, input, params, dt) };
}

export class NetPredictor<S, I> {
  readonly #model: Model<S, I>;
  readonly #position: (s: S) => Vec3;
  #pending: { seq: number; input: I; dt: number }[] = [];
  #lastSeq = 0;
  #lastAck = 0;
  // The visual error left from the last correction, and how much predicted time has passed since it.
  #correction: Vec3 = { x: 0, y: 0, z: 0 };
  #sinceCorrectionMs = 0;

  current: S;
  /** Errors shorter than this (in world units) blend; longer ones snap. */
  smoothThreshold = 0.5;
  /** How long a small correction takes to blend out, in predicted time. */
  correctionSmoothingMs = 100;

  constructor(model: Model<S, I>, initial: S, position: (s: S) => Vec3) {
    this.#model = model;
    this.#position = position;
    this.current = initial;
  }

  get pendingCount(): number {
    return this.#pending.length;
  }

  /** Where to draw the local player. */
  get displayPosition(): Vec3 {
    const p = this.#position(this.current);
    const left = this.correctionSmoothingMs > 0 ? 1 - this.#sinceCorrectionMs / this.correctionSmoothingMs : 0;
    if (left <= 0) return { x: p.x, y: p.y, z: p.z };
    const c = this.#correction;
    return { x: p.x + c.x * left, y: p.y + c.y * left, z: p.z + c.z * left };
  }

  /** Steps the prediction with this tick's input and returns the `seq` it is sent with. */
  predict(input: I, dt: number): number {
    const seq = ++this.#lastSeq;
    this.#pending.push({ seq, input, dt });
    this.current = this.#model.step(this.current, input, dt);
    this.#sinceCorrectionMs += dt * 1000;
    return seq;
  }

  /**
   * Takes the server's state after input `ackSeq` and replays the later inputs. A state older than one already
   * applied (a reordered snapshot) is ignored: the inputs it would need are gone.
   */
  reconcile(serverState: S, ackSeq: number): void {
    if (ackSeq < this.#lastAck) return;
    this.#lastAck = ackSeq;
    const shown = this.displayPosition;
    let acked = 0;
    while (acked < this.#pending.length && this.#pending[acked].seq <= ackSeq) acked++;
    this.#pending.splice(0, acked);
    let s = serverState;
    for (const p of this.#pending) s = this.#model.step(s, p.input, p.dt);
    this.current = s;
    const now = this.#position(this.current);
    const error = { x: shown.x - now.x, y: shown.y - now.y, z: shown.z - now.z };
    const length = Math.hypot(error.x, error.y, error.z);
    this.#correction = length < this.smoothThreshold ? error : { x: 0, y: 0, z: 0 };
    this.#sinceCorrectionMs = 0;
  }
}
