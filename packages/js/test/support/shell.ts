// Test support: shell.

import { card, joinedMessage, PID_A, PID_B, type Msg, type Setup } from "./parent.ts";

export const HOLD = Symbol("hold");
export type Answer = { ok: true; value?: unknown } | { ok: false; error: { code: string; retryable: boolean; message?: string; retryAfterMs?: number; allowed?: string[]; field?: string } };
type Handler = (args: Record<string, any>, msg: Msg) => Answer | typeof HOLD | undefined;

export const ORIGIN = "https://play.example.test";
export const ok = (value?: unknown): Answer => (value === undefined ? { ok: true } : { ok: true, value });
export const fail = (code: string, retryable = false, extra: Record<string, unknown> = {}): Answer => ({ ok: false, error: { code, retryable, ...extra } });

export const PLAYER_A = { id: PID_A, name: "Ada", guest: false, signedIn: true, isOwner: false };
/** mp.init's answer on a custom domain: nothing in it names nimblefox.ai. Its modes
 *  are the manifest's mode objects. */
export const INIT = {
  available: true, player: PLAYER_A, launch: null, host: { kind: "custom-domain", origin: ORIGIN }, capabilities: ["mp-rooms"],
  modes: [{ id: "duel", label: "Duel", architecture: "sync", minPlayers: 2, maxPlayers: 2, start: "host" }],
};
/** A room's answer as the shell gives it: RoomInfo with the invite link the shell minted from its inviteBase. */
export const roomInfo = (code: string, extra: Record<string, unknown> = {}) => ({
  roomId: `room-${code.toLowerCase()}`, code, mode: "duel", access: "private", maxPlayers: 2, region: "ams", isHost: true,
  inviteUrl: `${ORIGIN}/?room=${code}`, ...extra,
});

export class FakeShell {
  readonly s: Setup;
  readonly requests: { at: number; msg: Msg }[] = [];
  readonly handlers: Record<string, Handler> = {
    init: () => ok(INIT),
  };

  constructor(s: Setup) {
    this.s = s;
    s.parent.onMessage((msg) => {
      if (msg.type !== "nf:mp:req") return;
      this.requests.push({ at: s.clock.now(), msg });
      const handler = this.handlers[msg.op];
      const answer = handler ? handler(msg.args ?? {}, msg) : undefined;
      if (answer && answer !== HOLD) this.answer(msg.id, answer);
    });
  }

  answer(id: string, answer: Answer) {
    this.s.parent.send({ type: "nf:mp:res", id, ...answer });
  }

  /** Requests of one op (or all). */
  ops(op?: string): Msg[] {
    return this.requests.map((r) => r.msg).filter((m) => op === undefined || m.op === op);
  }

  /** The room's joined on the port, as the shell forwards it once it holds the seat. */
  joined(roomId: string, opts: Parameters<typeof joinedMessage>[0] = {}) {
    const msg = joinedMessage({ serverTime: this.s.clock.now() + 50_000, ...opts });
    this.s.parent.port.postMessage({ ...msg, room: { ...msg.room, id: roomId } });
  }

  /** createRoom and joinRoom answered with RoomInfo, then the room's joined: A hosts a room it made; joining, B hosts. */
  servesRooms() {
    this.handlers.createRoom = (args) => {
      const info = roomInfo("K7QF", { mode: args.mode, access: args.access ?? "private" });
      this.s.clock.setTimeout(() => this.joined(info.roomId, { mode: args.mode, hostPid: PID_A, players: [card(PID_A, 0, { you: true })] }), 5);
      return ok(info);
    };
    this.handlers.joinRoom = (args) => {
      const info = roomInfo(String(args.code).toUpperCase(), { isHost: false });
      this.s.clock.setTimeout(() => this.joined(info.roomId, { hostPid: PID_B, players: [card(PID_B, 0), card(PID_A, 1, { you: true })] }), 5);
      return ok(info);
    };
  }
}

/** A promise's outcome, readable synchronously after the clock has run. */
export function track<T>(p: Promise<T>) {
  const t: { state: "pending" | "resolved" | "rejected"; value?: T; error?: any } = { state: "pending" };
  p.then(
    (value) => Object.assign(t, { state: "resolved", value }),
    (error) => Object.assign(t, { state: "rejected", error }),
  );
  return t;
}
