// Test support: clock.

type Timer = { at: number; order: number; fn: () => void };

export const settle = async (rounds = 3) => {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

export class FakeClock {
  t: number;
  #timers = new Map<number, Timer>();
  #next = 1;
  #order = 0;

  constructor(start = 1000) {
    this.t = start; // deliberately not 0
  }

  now = (): number => this.t;

  setTimeout = (fn: () => void, ms?: number): number => {
    const id = this.#next++;
    const delay = Number.isFinite(ms) && (ms as number) > 0 ? (ms as number) : 0;
    this.#timers.set(id, { at: this.t + delay, order: this.#order++, fn });
    return id;
  };

  clearTimeout = (id: unknown): void => {
    this.#timers.delete(id as number);
  };

  get pending(): number {
    return this.#timers.size;
  }

  /** Fires every timer due by `t + ms` in order, moving `now()` to each one's time, then sets `now()` to the end. */
  async advance(ms: number): Promise<void> {
    const end = this.t + Math.max(0, ms);
    await settle(1);
    for (;;) {
      let pick: [number, Timer] | undefined;
      for (const entry of this.#timers) {
        const [, timer] = entry;
        if (timer.at > end) continue;
        if (!pick || timer.at < pick[1].at || (timer.at === pick[1].at && timer.order < pick[1].order)) pick = entry;
      }
      if (!pick) break;
      this.#timers.delete(pick[0]);
      this.t = Math.max(this.t, pick[1].at);
      pick[1].fn();
      await settle(1);
    }
    this.t = end;
    await settle(1);
  }
}
