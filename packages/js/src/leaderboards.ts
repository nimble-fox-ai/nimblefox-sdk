// Hosted leaderboards for a game on Nimble Fox: no server code. The boards are declared in the build's
// nimblefox.json (`social.leaderboards`), and the game sends scores and reads boards through the page that frames it.
//
//   import { leaderboards } from "@nimblefox/sdk";
//   const { rank, best, isBest } = await leaderboards.submit("best", 4200);
//   const { entries, me } = await leaderboards.get("best", { scope: "global", count: 10 });
//
// Where no Nimble Fox page answers (a plain local page, your own server), calls reject with a LeaderboardError whose
// code is UNAVAILABLE (outside a frame, at once) or NO_ANSWER (in a frame, after 5 s), so the game can play on without
// the board. `npx nimblefox dev` answers them locally from the project's nimblefox.json.

/** Which part of a board to read. */
export type LeaderboardScope = "global" | "around" | "friends" | "week" | "today";

/** One row of a board. `pid` is the player's ID in this game; `you` marks this player. */
export type LeaderboardEntry = {
  rank: number;
  pid: string;
  name: string;
  score: number;
  meta: Record<string, unknown> | null;
  you: boolean;
};

/** A board's rows, and this player's own row, or null when they have no score on it. */
export type Leaderboard = { entries: LeaderboardEntry[]; me: LeaderboardEntry | null };

/** The answer to a score: the player's rank, their best score and whether this score is their new best. */
export type SubmitResult = { rank: number; best: number; isBest: boolean };

/**
 * A refused or unanswered call. `code` is the page's (`BAD_REQUEST`, `RATE_LIMITED`, `TOO_LARGE`, `NETWORK`,
 * `SERVER_ERROR`, …) or the SDK's own (`UNAVAILABLE`, `NO_ANSWER`). Retry only when `retryable` is true, after
 * `retryAfterMs` when given.
 */
export class LeaderboardError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  constructor(code: string, message?: string, retryAfterMs?: number) {
    super(message ?? `Nimble Fox leaderboards: ${code}`);
    this.name = "LeaderboardError";
    this.code = code;
    this.retryable = RETRYABLE.has(code);
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

const RETRYABLE = new Set(["RATE_LIMITED", "NETWORK", "SERVER_ERROR", "NO_ANSWER", "TIMEOUT"]);
const BOARD_ID = /^[A-Za-z0-9_:-]{1,64}$/;
const SCOPES: readonly string[] = ["global", "around", "friends", "week", "today"];
const ANSWER_MS = 5000;
const META_MAX_BYTES = 1024;

type Frame = { postMessage(message: unknown, targetOrigin: string): void };
type Listener = (event: { source: unknown; data: unknown }) => void;
type Host = {
  parent?: unknown;
  window?: unknown;
  self?: unknown;
  addEventListener?(type: "message", listener: Listener): void;
  removeEventListener?(type: "message", listener: Listener): void;
  crypto?: { getRandomValues?(bytes: Uint8Array): Uint8Array };
};

function framer(g: Host): Frame | undefined {
  const parent = g.parent as Frame | undefined;
  if (!parent || parent === (g as unknown) || parent === g.window || parent === g.self) return undefined;
  return typeof parent.postMessage === "function" ? parent : undefined;
}

function requestId(g: Host): string {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(20);
  if (g.crypto?.getRandomValues) g.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return "lb-" + Array.from(bytes, (byte) => letters[byte % letters.length]).join("");
}

function ask(message: Record<string, unknown>): Promise<unknown> {
  const g = globalThis as unknown as Host;
  const parent = framer(g);
  if (!parent || typeof g.addEventListener !== "function") {
    return Promise.reject(new LeaderboardError("UNAVAILABLE", "No Nimble Fox page frames this game, so its leaderboards aren't available here."));
  }
  const id = requestId(g);
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      g.removeEventListener?.("message", listener);
      settle();
    };
    const listener: Listener = (event) => {
      const reply = event.data as Record<string, unknown> | null;
      if (event.source !== parent || !reply || typeof reply !== "object") return;
      if (reply.type !== "nf:social:result" || reply.requestId !== id) return;
      if (reply.ok === true) return finish(() => resolve(reply.data));
      const code = typeof reply.code === "string" ? reply.code : "SERVER_ERROR";
      const wait = Number.isInteger(reply.retryAfterMs) ? (reply.retryAfterMs as number) : undefined;
      finish(() => reject(new LeaderboardError(code, undefined, wait)));
    };
    g.addEventListener!("message", listener);
    timer = setTimeout(() => finish(() => reject(new LeaderboardError("NO_ANSWER", "Nothing answered the leaderboard call within 5 s."))), ANSWER_MS);
    try {
      parent.postMessage({ ...message, protocol: 1, requestId: id }, "*");
    } catch {
      finish(() => reject(new LeaderboardError("UNAVAILABLE")));
    }
  });
}

function checkBoard(board: unknown): asserts board is string {
  if (typeof board !== "string" || !BOARD_ID.test(board)) throw new TypeError("A board ID is 1 to 64 letters, digits, _, : or -.");
}

export const leaderboards = Object.freeze({
  /**
   * Sends a score to a board declared in nimblefox.json. `meta`, a JSON object of at most 1,024 bytes, is kept with
   * the player's best score and shown to others: never put the player's ID or name in it. One score per board every
   * 10 seconds; more is refused with RATE_LIMITED.
   */
  submit(board: string, score: number, options: { meta?: Record<string, unknown> } = {}): Promise<SubmitResult> {
    try {
      checkBoard(board);
      if (typeof score !== "number" || !Number.isFinite(score)) throw new TypeError("A score is a finite number.");
      if (options.meta !== undefined) {
        const meta = options.meta;
        if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new TypeError("meta is a plain object.");
        if (new TextEncoder().encode(JSON.stringify(meta)).byteLength > META_MAX_BYTES) throw new LeaderboardError("TOO_LARGE", "meta is over 1,024 bytes as JSON.");
      }
    } catch (error) {
      return Promise.reject(error);
    }
    return ask({ type: "nf:social:submit", board, score, ...(options.meta !== undefined ? { meta: options.meta } : {}) }) as Promise<SubmitResult>;
  },

  /** Reads a board: `scope` defaults to "global" and `count` (1 to 100) to 10. */
  get(board: string, options: { scope?: LeaderboardScope; count?: number } = {}): Promise<Leaderboard> {
    const scope = options.scope ?? "global";
    const count = options.count ?? 10;
    try {
      checkBoard(board);
      if (!SCOPES.includes(scope)) throw new TypeError(`scope is one of ${SCOPES.join(", ")}.`);
      if (!Number.isInteger(count) || count < 1 || count > 100) throw new TypeError("count is a whole number from 1 to 100.");
    } catch (error) {
      return Promise.reject(error);
    }
    return ask({ type: "nf:social:leaderboard", board, scope, count }) as Promise<Leaderboard>;
  },
});
