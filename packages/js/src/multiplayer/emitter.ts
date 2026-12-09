// A minimal event emitter: `on(name, cb)` returns a function that unsubscribes. A throwing callback doesn't stop the
// others; its error is reported asynchronously, as a browser reports an error in an event listener.

export type Listener = (...args: any[]) => void;

export class Emitter {
  #listeners = new Map<string, Set<Listener>>();

  on(name: string, cb: Listener): () => void {
    let set = this.#listeners.get(name);
    if (!set) {
      set = new Set();
      this.#listeners.set(name, set);
    }
    set.add(cb);
    return () => set.delete(cb);
  }

  off(name: string, cb: Listener): void {
    this.#listeners.get(name)?.delete(cb);
  }

  /** Whether anything listens to `name`. */
  listens(name: string): boolean {
    return (this.#listeners.get(name)?.size ?? 0) > 0;
  }

  emit(name: string, ...args: unknown[]): void {
    const set = this.#listeners.get(name);
    if (!set) return;
    for (const cb of [...set]) {
      try {
        cb(...args);
      } catch (e) {
        queueMicrotask(() => {
          throw e;
        });
      }
    }
  }
}
