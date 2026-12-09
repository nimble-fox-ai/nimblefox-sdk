// Typings of player.js: who is playing, saves, per-game data and achievements.

/** A refusal: `code` says what went wrong, and `retryable` whether asking again may help. */
export declare class NimblePlayerError extends Error {
  constructor(code: string, retryable?: boolean, message?: string);
  readonly code: string;
  readonly retryable: boolean;
  /** Extra fields of some refusals, such as CONFLICT's `value` and `revision`, or LIMIT_RATE's `retryAfter`. */
  [field: string]: unknown;
}

/**
 * The player, as this game sees them. `id` is their ID in this game (null for a visitor with no account yet), the same
 * one its leaderboards show; `name` a generated name of two words, never their username. `local` marks the stand-in
 * given where no Nimble Fox page answers: never keep anything keyed on a `local-` ID.
 */
export type Player = { id: string | null; name: string; guest: boolean; canSignIn: boolean; local?: true };

export declare const player: {
  /** Who is playing. Resolves a local stand-in where no Nimble Fox page answers, so the game works anywhere. */
  get(): Promise<Player>;
  /**
   * Opens Nimble Fox's sign-in. Call it straight from the player's tap or key press, and only while `canSignIn`. If
   * the player signs in, the page restarts the game signed in, with its save kept, and this promise never settles.
   */
  signIn(): Promise<{ signedIn: false; reason: "cancelled" | "unavailable" | string }>;
};

/** Where the save is: synced to the account, kept on this device, waiting to be sent, or blocked (see `code`). */
export type SaveStatus = "synced" | "local" | "waiting" | "blocked";

export declare const saves: {
  /** The parsed save, or null when there is none yet. Rejects (`code` LOAD_FAILED) only when the save can't be read. */
  load<T = unknown>(): Promise<T | null>;
  /**
   * Saves a JSON value (at most 512 KiB as JSON) in the background, about once a second at most. Returns true when
   * queued, false when ignored (before load() has settled). Never throws: problems show in `status` and `code`.
   * `progress`, a number where higher is further, lets Nimble Fox keep the furthest save when two meet.
   */
  save(value: unknown, options?: { progress?: number }): boolean;
  /** Hears status changes; returns a function that stops listening. */
  on(event: "status", listener: (change: { status: SaveStatus; code: string | null }) => void): () => void;
  readonly status: SaveStatus;
  readonly code: string | null;
  /** True when saves run in memory for this page only, because no Nimble Fox page answers. */
  readonly local: boolean;
};

/** A write's answer: its revision, or `pending` (held until the player's first tap), or `local` (this page only). */
export type DataWrite = { revision?: string; pending?: true; local?: true };

export declare const data: {
  /** Keeps a JSON value (at most 16 KiB) under a key (1 to 64 of a-z, 0-9, _, . and -). `ifRevision` sets it only over that revision, else CONFLICT. */
  set(key: string, value: unknown, options?: { ifRevision?: string | null }): Promise<DataWrite>;
  /** The value under a key, or null. */
  get<T = unknown>(key: string): Promise<T | null>;
  /** Every value and its revision. */
  all(): Promise<{ values: Record<string, unknown>; revisions: Record<string, string>; local?: true }>;
  /** Hears a held write refused later; returns a function that stops listening. */
  onRefused(listener: (refusal: { key: string; code: string; retryable: false; message: string }) => void): () => void;
};

/** An achievement as declared in nimblefox.json, with this player's value. */
export type Achievement = { id: string; title?: string; description?: string; hidden?: boolean; goal?: number; value: number; unlocked: boolean; local?: true };

/** An achievement's state after a call: `new` is true only on the call that unlocked it. */
export type AchievementResult = { value: number; unlocked: boolean; new: boolean; local?: true };

export declare const achievements: {
  /** Unlocks an achievement that nimblefox.json declares; an undeclared ID is refused with UNKNOWN_ACHIEVEMENT. */
  unlock(id: string): Promise<AchievementResult>;
  /** Records progress: the highest value counts, and it unlocks at its `goal`. */
  progress(id: string, value: number): Promise<AchievementResult>;
  /** Every achievement; a hidden one's title and description stay out until it is unlocked. */
  list(): Promise<Achievement[]>;
  /** Hears a held write refused later; returns a function that stops listening. */
  onRefused(listener: (refusal: { id: string; code: string; retryable: false; message: string }) => void): () => void;
};
