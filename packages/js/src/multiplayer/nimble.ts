// createNimble: one SDK instance (SDK 2.0). It talks to the parent page
// only over the MessagePort that the injected roomScript hands over as `__nfRoom.ready` (never on window), and in
// direct mode to the room over a WebSocket opened with a ticket the parent gives it. SDK 2.0's `mp` asks the page's
// host shell on the same port (`nf:mp:req`, one `nf:mp:res` each): the shell holds the session, tickets and socket. Every control message it sends passes
// validateControl; every one it receives goes through it and is dropped (and counted) unless accepted. Received
// messages wait in an inbox until `pump()`, which raises their events in arrival order.
import { ERROR_CODES, LIMITS, PROTOCOL_VERSION } from "../protocol/constants.ts";
import { parseMpRequest, validateControl, worldEndingNotice, type MpOp, type REPORT_REASONS } from "../protocol/control.ts";
import { closeReason, decodeBatch, decodeFrame, decodeText, encodeAcks, encodeBatch, encodeFrame, SERVER_SLOT, type Frame } from "../protocol/frames.ts";
import { decodeFramePayload, encodeInputPayload, type Baseline } from "../protocol/payload.ts";
import { parseSchema, type Schema } from "../protocol/schema.ts";
import { isPlainObject, PROTO_KEYS, utf8Length } from "../protocol/util.ts";
import { Emitter, type Listener } from "./emitter.ts";
import { NimbleError } from "./errors.ts";
import { LockstepSession, type LockstepConfig, type Simulation } from "./lockstep.ts";
import { TimeSync } from "./time.ts";

export const SDK_VERSION = "2.0.0";

export type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };

export type NimbleOptions = {
  /** Where `__nfRoom` is read; the SDK never adds a `message` listener to it. */
  global?: Record<string, any>;
  /** Every time and timer the SDK uses. */
  clock?: Clock;
  /** [0, 1), for backoff jitter. */
  random?: () => number;
  /** Direct mode's socket constructor. */
  WebSocket?: any;
  /** "manual": received messages wait until the game calls `pump()`. */
  pump?: "raf" | "timer" | "manual";
};

/** A player's status: "here" in `room.players`, "left" in `leave` (no away or reconnecting). */
export type PlayerStatus = "here" | "left";
/** A player in the room. `status` is "here" for everyone in `room.players`: SDK 2.0 reports no away or reconnecting
 *  players (a player who goes is `leave`, with status "left"). */
export type Player = { id: string; name: string; color: number; seat: number; isHost: boolean; isMe: boolean; isSpectator: boolean; guest: boolean; status: "here" };
/** room.on("leave")'s player: no longer in the room. */
export type LeftPlayer = Omit<Player, "status"> & { status: "left" };
/** `ready`'s info. On a persistent server: its id, and `mineVersion` when this player's saved state is of an
 *  older `stateVersion`, for the game to keep or reset as it decides for the world. */
export type RoomInfo = {
  roomId: string;
  modeId: string;
  region: string;
  rejoined: boolean;
  server?: string;
  mineVersion?: { from: number; to: number };
  /**: the room takes spectators' actions, at most `maxBytes` of JSON each, one per `intervalMs` per spectator. */
  spectatorActions?: { maxBytes: number; intervalMs: number };
};
/** room.endMatch's result: the winner's player id, and scores by player id. */
export type MatchResult = { winner?: string; scores?: Record<string, number> };
/** A player's place in a match the room ended (results). */
export type Standing = { pid: string; rank: number; score?: number };
/** room.on("match"): a match began (the first, or Play again's next), or the room ended it (standings only then). */
export type MatchEvent = { phase: "started" | "over"; standings?: Standing[] };
type Msg = Record<string, any> & { type: string };
/** What `net` raises for each snapshot it delivers. */
/** room.on("event"): another player's `room.send` (`from` is their id), or the room's own (`from` "server"). */
export type RoomEvent = { type: string; from: string; data: unknown };
/**: a spectator's action, as the room's host gets it: `from` is the spectator's tag in this room (never who). */
export type SpectatorAction = { from: string; type: string; data: unknown };
/** room.on("solo"): the game plays without a room; `kind` is how (the manifest's `solo`, or the lobby's choice). */
export type SoloEvent = { mode: string | null; kind: "solo" | "bots" | "practice" };
/** room.on("chat"): an emote, a quick phrase or a text line from a player. */
export type ChatMessage = { from: string; kind: "emote" | "phrase" | "text"; id?: string; text?: string };
/** room.on("status"): where the platform's lobby is for this player. */
export type LobbyStatus = { state: "idle" | "lobby" | "matching" | "waiting" | "connecting" | "joined" | "reconnecting" | "ended"; detail?: Record<string, unknown> };
/** room.on("connection"): the link to the room. */
export type ConnectionState = "connecting" | "connected" | "reconnecting" | "resumed" | "lost";
/** room.on("readiness"): a player's Ready changed; `allReady` is whether every player is ready now (advisory). */
export type Readiness = { pid: string; ready: boolean; allReady: boolean };

// ---- SDK 2.0: mp ----

/** Who is playing: `id` is the game's player id (the room's pid). */
export type MpPlayer = { id: string; name: string; guest: boolean; signedIn: boolean; isOwner: boolean };
/** What the page was opened for: a friend's room or a server link, or the seat a reload left (`resume`). */
export type MpLaunch = { room?: string; server?: string; invitedBy?: string; resume?: { room: string } | { server: string } };
/** The page around the game: the site, the game's own domain, or someone else's page. */
export type MpHost = { kind: "site" | "custom-domain" | "embed"; origin: string };
/** A mode of the game, as its multiplayer.json names it. */
export type MpMode = { id: string; label?: string; architecture?: string; minPlayers?: number; maxPlayers?: number; start?: "host" | "auto" };
/** Why online play isn't available: `off` (this game or player), `timeout` (the page didn't answer within 3 s),
 *  `unsupported-host` (no page that hosts games around this one), `service-down` (the page couldn't answer) or
 *  `not-online-version` (this version doesn't play online). */
export type MpUnavailableReason = "off" | "timeout" | "unsupported-host" | "service-down" | "not-online-version";
/**
 * mp.init()'s answer. With `available` false, every call rejects MULTIPLAYER_OFF and the rest is a stand-in: a guest
 * with an empty id, no launch and `host.kind` "embed".
 */
export type MpSession = {
  available: boolean;
  reason?: MpUnavailableReason;
  player: MpPlayer;
  launch: MpLaunch | null;
  host: MpHost;
  capabilities: string[];
  modes: MpMode[];
  sdk: string;
};
export type RoomAccess = "private" | "public";
/** A room's metadata: at most 8 keys, values strings (≤ 64), finite numbers or booleans, ≤ 1 KiB in all. */
export type RoomMeta = Record<string, string | number | boolean>;
/** A room this player was seated in by mp.createRoom, joinRoom, quickPlay or joinServer. `inviteUrl` is the link the
 *  page made for it on its own host. A server (`server`) has no `code`; `region` is absent where the page doesn't know
 *  it yet, which is when the call answers. */
export type MpRoom = {
  roomId: string;
  code?: string;
  mode: string;
  access: RoomAccess;
  maxPlayers: number;
  region?: string;
  isHost: boolean;
  start?: "host" | "auto";
  server?: string;
  inviteUrl: string;
};
/** mp.listRooms(): an open room to join by its code. */
export type RoomSummary = { code: string; mode: string; players: number; maxPlayers: number; meta: RoomMeta; region: string; phase: "waiting" | "playing"; full: boolean; start: "host" | "auto" };
/** mp.listServers(): one of the game's servers. */
export type ServerSummary = { id: string; name: string; players: number; maxPlayers: number; region: string; status: "awake" | "asleep" | "updating"; meta: RoomMeta };
/** room.on("migrate"): the server's saved world is of `stateVersion` `from`, the game's is `to`; the room opened
 *  empty. The host's game answers room.server.keep(shared?) or reset() within 10 s, else the server resets. */
export type ServerMigration = { from: number; to: number; shared: Record<string, unknown>; mine: Record<string, unknown> };
/** room.server: the persistent server this room is (null in any other room). keep and reset are the host's answer to
 *  `migrate`. */
export type RoomServer = { id: string; keep(shared?: Record<string, unknown>): Promise<void>; reset(): Promise<void> };
/** room.report's reasons: the site's own list. Reports take no note. */
export type ReportReason = (typeof REPORT_REASONS)[number];
/** room.kick's ban: this room, this server, or the whole game (the owner and moderators only), for `hours`. */
export type KickOptions = { ban?: "room" | "server" | "game"; hours?: number };
/** Every event mp raises, with its callback. */
export type MpEvents = {
  /** The player's identity changed (a sign-in, sign-out or account switch). A held seat keeps its old id until it ends. */
  player: (player: MpPlayer) => void;
  /** mp.init() answered after its 3 s, so online play is available after all. */
  available: (session: MpSession) => void;
};
/**
 * Every event the room raises, with its callback: `room.on(name, cb)` takes only these names.
 * `ready` comes once this player is seated, in the waiting room, before the match; play starts on `match` "started".
 */
export type RoomEvents = {
  ready: (info: RoomInfo) => void;
  solo: (solo: SoloEvent) => void;
  closed: (reason: string) => void;
  join: (player: Player) => void;
  leave: (player: LeftPlayer, reason: string) => void;
  host: (player: Player) => void;
  update: (player: Player) => void;
  event: (event: RoomEvent) => void;
  state: (player: Player) => void;
  shared: (key: string) => void;
  private: (value: unknown) => void;
  match: (match: MatchEvent) => void;
  readiness: (readiness: Readiness) => void;
  error: (error: NimbleError) => void;
  connection: (state: ConnectionState) => void;
  timer: (name: string) => void;
  chat: (message: ChatMessage) => void;
  paused: (paused: boolean) => void;
  overlay: (open: boolean) => void;
  status: (status: LobbyStatus) => void;
  spectators: (count: number) => void;
  /** The host's game gets each spectator's action. */
  action: (action: SpectatorAction) => void;
  /** A persistent server saved its world. */
  saved: (saved: { at: number }) => void;
  /** A new version was published: the server closes ("updated") in `inMs` unless everyone leaves sooner. */
  updating: (updating: { inMs: number }) => void;
  /** The host's game decides what of an older saved world to keep. */
  migrate: (migration: ServerMigration) => void;
  /** A world rests at `endsAt` (the server's time, ms) for its owner's world-hours: it saves, then the room closes
   *  "world_resting". `reason` is "world_hours". */
  world_ending: (ending: { endsAt: number; reason: string }) => void;
  /** The end at `endsAt` was called off (its owner's hours allow it after all): the world stays. */
  world_ending_cancelled: (cancelled: { endsAt: number }) => void;
};

export type Snapshot = { tick: number; serverTimeMs: number; ackSeq: number; state: unknown; private?: unknown };
type Limits = { maxMessageBytes: number; maxMessagesPerSecond: number; maxInputHz: number; tickHz: number; maxPlayers: number };
/**
 * What waits for `pump()`. What came on a socket carries that connection (`conn`) and its size for
 * the cap; a port message has no `conn`. `boundary` is a new socket in direct mode, which takes effect in inbox order.
 */
type Inbox =
  | { kind: "msg"; msg: Msg; conn?: number; size?: number }
  | { kind: "frame"; frame: Frame; conn: number; size: number }
  | { kind: "boundary" }
  | { kind: "event"; target: Emitter; name: string; args: unknown[] }
  | { kind: "rateLimited" }
  /** A socket closed for good, applied in pump order so a pending nf:room:left wins. */
  | { kind: "closed"; reason: string };

const SETMINE_INTERVAL_MS = 50;
/**
 * The SDK's send limit: a token bucket that starts full, 95% of the room's (which holds 1.5 ×
 * maxMessagesPerSecond and refills at maxMessagesPerSecond). The room's extra 5% absorbs some bunching
 * on the way; it is a margin, not a guarantee.
 */
const BUCKET_FACTOR = 1.5;
const BUCKET_SHARE = 0.95;
/** Frames that arrive before a connection's joined are held, at most this many, each at most this long. */
const HELD_FRAMES = 64;
const HELD_MS = 1000;
/**
 * What the inbox holds for the current socket while the pump doesn't run, both inclusive: its data
 * frames and queued control messages, and their bytes.
 */
const INBOX_FRAMES = 1024;
const INBOX_BYTES = 4 * 1024 * 1024;
/** The pump counts as stopped after this long without a `pump()` call. */
const PUMP_STOPPED_MS = 1000;
const COUNTER_BATCH_MS = 5000;
const SERVICE_MS = 25;
const PUMP_TIMER_MS = 16;
const LOCKSTEP_CHANNEL = 1;
/** Level 2: inputs go up on channel 1; snapshot acks at most every 100 ms; acked snapshots kept as baselines. */
const INPUT_CHANNEL = 1;
const ACK_INTERVAL_MS = 100;
const MAX_BASELINES = 64;
/** Messages that go on the room socket in direct mode; everything else stays on the port. */
const SOCKET_TYPES = new Set([
  "nf:room:state", "nf:room:send", "nf:room:ping", "nf:room:timer", "nf:room:checksum", "nf:room:leave", "nf:room:spectatorAction", "nf:room:spectatorModerate",
]);
const encoder = new TextEncoder();

const defaultClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * What the SDK posts is a JSON copy: a structured clone keeps shared references, which the bridge refuses as
 * not plain JSON (BAD_REQUEST), so a game's object used twice in one message would be refused there. The copy
 * also turns `undefined` fields into absent ones, as the wire has them.
 */
function jsonCopy<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

/** The JSON copy of a game's value, or undefined when it has none (a BigInt, a cycle): what sends. */
function tryJsonCopy(v: unknown): { value: unknown; bytes: number } | undefined {
  try {
    const text = JSON.stringify(v === undefined ? null : v);
    return { value: JSON.parse(text), bytes: encoder.encode(text).length };
  } catch {
    return undefined;
  }
}

/**
 * Freezes every object and array of a decoded value. A delta's result shares unchanged parts with its (already frozen)
 * base, so a frozen part's children are frozen too and aren't walked again: the cost is the new parts only.
 */
function deepFreeze<T>(v: T): T {
  if (v === null || typeof v !== "object" || ArrayBuffer.isView(v) || Object.isFrozen(v)) return v;
  for (const x of Object.values(v as object)) deepFreeze(x);
  return Object.freeze(v);
}

/** Per frozen decoded node: whether a typed array (a `bytes(n)` field) is in it. Frozen nodes never change. */
const holdsBytes = new WeakMap<object, boolean>();

function hasBytes(v: unknown): boolean {
  if (v === null || typeof v !== "object") return false;
  if (ArrayBuffer.isView(v)) return true;
  let known = holdsBytes.get(v);
  if (known === undefined) {
    known = Object.values(v).some(hasBytes);
    holdsBytes.set(v, known);
  }
  return known;
}

/**
 * The game's view of a frozen decoded value: typed arrays can't be frozen, so each delivery gets its own
 * copy of every `bytes` field, and new frozen containers on the paths down to them; everything else stays shared.
 */
function forGame<T>(v: T): T {
  if (!hasBytes(v)) return v;
  if (ArrayBuffer.isView(v)) return (v as unknown as Uint8Array).slice() as T;
  if (Array.isArray(v)) return Object.freeze(v.map(forGame)) as T;
  const out = Object.create(Object.getPrototypeOf(v));
  for (const [k, x] of Object.entries(v as object)) out[k] = forGame(x);
  return Object.freeze(out);
}

/** A superseded connection's message that answers this client's own request. */
const answersRequest = (msg: Msg) => msg.type === "nf:room:applied" || (msg.type === "nf:room:error" && typeof msg.requestId === "string");

/** Whether a close frame's reason is one of nf:room:left's (LEFT_REASONS), by that message's own rule. */
const isLeftReason = (reason: string, protocol: number) =>
  reason !== "" && validateControl({ type: "nf:room:left", protocol, reason }, { direction: "down", protocol }).action === "accept";

/** Whether a card changes what a game's Player shows (name, colour, seat, guest). */
function visiblyChanged(old: Player, next: Player): boolean {
  return old.name !== next.name || old.color !== next.color || old.seat !== next.seat || old.guest !== next.guest;
}

/** @internal The connection behind a Nimble; the pack's typings leave it out (build-types.ts). */
class Core {
  readonly g: Record<string, any>;
  readonly clock: Clock;
  readonly random: () => number;
  readonly WS: any;
  readonly pumpMode: "raf" | "timer" | "manual";
  readonly room: RoomApi;
  readonly time: TimeApi;
  readonly net: NetApi;
  readonly social: SocialApi;
  readonly lockstep: LockstepApi;
  readonly mp: MpApi;
  readonly debug = { dropped: 0, inboxOverflows: 0 };

  // ---- the port and the welcome ----
  portState: "idle" | "waiting" | "ready" | "none" = "idle";
  port: any;
  protocol = PROTOCOL_VERSION;
  welcomed = false;
  limits: Limits = { maxMessageBytes: LIMITS.maxMessageBytes, maxMessagesPerSecond: LIMITS.maxMessagesPerSecond, maxInputHz: LIMITS.maxInputHz, tickHz: 20, maxPlayers: 8 };
  transport: "bridge" | "direct" = "bridge";
  #afterWelcome: (() => void)[] = [];
  #ids = 0;
  readonly #idPrefix = Math.floor(Math.random() * 2 ** 32).toString(36);

  // ---- the room ----
  connectOpts: { mode?: string; world?: unknown; schema?: unknown } | undefined;
  inbox: Inbox[] = [];
  /** The current socket's entries in the inbox and their bytes. */
  #inboxFrames = 0;
  #inboxBytes = 0;
  /** The connection entries are tagged with: one more for each socket opened in direct mode. */
  #conn = 0;
  /** The connection whose entries are applied: -1 once its socket closed to reconnect (superseded). */
  #liveConn = 0;
  /** When `pump()` last ran, and the pumping time so far: gaps over 1 s don't count. */
  #pumpedAt: number;
  #pumpClock = 0;
  /** A drop while the pump was stopped: the reconnect starts at the next pump. */
  #attemptOnPump = false;
  #pumping: unknown;
  joinedOnce = false;
  /** True until a connection's joined: before the first, after the parent reports reconnecting, on a new socket. */
  awaitingJoined = true;
  #held: { frame: Frame; at: number }[] = [];
  inRoom = false;
  closed = false;
  reconnecting = false;
  soloed = false;
  /** The room's last nf:room:match phase (endMatch posts nothing once it is over), and whether that was said. */
  roomPhase: string | undefined;
  warnedOver = false;
  /** Whether endMatch's warning before the match was said in this not-started stretch (waiting, then countdown). */
  warnedNotStarted = false;
  /** The last phase room.on("match") raised: a repeat of it raises nothing. */
  #raisedPhase: string | undefined;
  info: RoomInfo | undefined;
  /** SDK 2.0: the room the last seating answer named (its code and invite link), and whether its joined is still to come. */
  mpRoom: MpRoom | undefined;
  freshSeat = false;
  /** Each player's Ready, from the room's player cards (readiness). */
  readyOf = new Map<string, boolean>();
  me: Player | undefined;
  hostPid: string | undefined;
  players = new Map<string, Player>();
  shared: Record<string, unknown> = {};
  revs: Record<string, number> = {};
  states: Record<string, Record<string, unknown>> = {};
  ownState: Record<string, unknown> | undefined;
  /** The persistent server this room is, from its joined, or undefined. */
  server: { id: string; stateVersion: number; mineVersion?: { from: number; to: number } } | undefined;
  privateValue: unknown;
  /** Pending setSharedIf answers, with the connection epoch each was sent in. */
  #applied = new Map<string, { done: (ok: boolean) => void; epoch: number }>();
  /**: the host's moderation calls waiting for the room's answer, with the connection epoch each went out on. */
  #moderations = new Map<string, { resolve: (done: boolean) => void; reject: (error: NimbleError) => void; epoch: number }>();
  /**: when this spectator last posted an action; the SDK keeps exactly 5 s from it. */
  lastActionAt = -Infinity;
  /**
   * One more each time the connection requests went out on is lost: a socket closing to reconnect (direct), or the
   * parent's first reconnecting of an outage (bridge, on receipt). A rejoin settles only older requests.
   */
  #epoch = 0;
  #bridgeOutage = false;
  /** The host the game was last told about (a joined's or a pumped nf:room:host), for a rejoin's diff. */
  #appliedHost: string | undefined;

  // ---- the wire: rate, setMine, service timer (pings, heartbeat) ----
  #tokens: number | undefined;
  #refilledAt = 0;
  #rateRaisedAt = -Infinity;
  #rateQueued = false;
  #mine: Record<string, unknown> | undefined;
  #mineSentAt = -Infinity;
  #mineTimer: unknown;
  #service: unknown;
  #pings: { t: number; sentAt: number }[] = [];

  // ---- direct mode ----
  socket: any;
  #tickets = new Map<string, { answer: (reply: Msg) => void; timer: unknown }>();
  /** `heldFrom`: the pumping time when the outage began; the seat is given up 120 s of pumping later. */
  #outage: { attempt: number; backoff: boolean; timer?: unknown; heldFrom: number } | undefined;

  // ---- level 2 ----
  schema: Schema | undefined;
  inputSeq = 0;
  latest: Snapshot | undefined;
  #baselines = new Map<number, Baseline>();
  /** What the next ack frame holds: per channel, the newest snapshot tick or event seq delivered. */
  #ackDue = new Map<number, number>();
  /** Per reliable channel, the newest event seq delivered, so a duplicate isn't raised again. */
  #eventSeq = new Map<number, number>();
  #ackTimer: unknown;
  #ackSentAt = -Infinity;

  // ---- level 3 ----
  session: LockstepSession<any> | undefined;
  sessionCfg: { encodeInput(i: unknown): Uint8Array; decodeInput(b: Uint8Array): unknown } | undefined;

  /** What the game took in: the room state applied, and the events raised to a listener of the game's. */
  readonly processed = { state: 0, events: 0 };

  constructor(options: NimbleOptions) {
    this.g = options.global ?? globalThis;
    this.clock = options.clock ?? defaultClock;
    this.random = options.random ?? Math.random;
    this.WS = options.WebSocket ?? (globalThis as any).WebSocket;
    this.pumpMode = options.pump ?? (typeof (globalThis as any).requestAnimationFrame === "function" ? "raf" : "timer");
    this.room = new RoomApi(this);
    this.time = new TimeApi(this);
    this.net = new NetApi(this);
    this.social = new SocialApi(this);
    this.lockstep = new LockstepApi(this);
    this.mp = new MpApi(this);
    this.#pumpedAt = this.now();
    // What the game took in, on the frame's global for a program that checks a player who sends nothing (the
    // nimblefox CLI's test): the room state applied, and the events raised to at least one of the game's listeners.
    // A string key, not enumerable: a symbol set inside a Node vm context never reaches its sandbox object.
    try {
      Object.defineProperty(this.g, "__nimbleMultiplayerProcessed", { value: this.processed, configurable: true });
    } catch {}
  }


  now(): number {
    return this.clock.now();
  }

  later(fn: () => void, ms: number): unknown {
    return this.clock.setTimeout(fn, Math.max(0, ms));
  }

  cancel(handle: unknown): void {
    if (handle !== undefined) this.clock.clearTimeout(handle);
  }

  newId(): string {
    return `${this.#idPrefix}-${(++this.#ids).toString(36)}`;
  }

  /** Raises an event at the next pump, in order with what was received. */
  raise(target: Emitter, name: string, ...args: unknown[]): void {
    this.inbox.push({ kind: "event", target, name, args });
  }

  // ---- the bridge ---------------------------------------------------------------------------------------------------

  /** Starts the bridge once: awaits `__nfRoom.ready`, then says `nf:room:init` and waits for `welcome`. */
  startBridge(): void {
    if (this.portState !== "idle") return;
    this.#startPump();
    const nf = this.g.__nfRoom;
    const ready = nf && nf.ready;
    if (!ready || typeof ready.then !== "function") return this.#noPort();
    this.portState = "waiting";
    Promise.resolve(ready).then(
      (r: any) => (r && r.port ? this.#attach(r.port, r.protocol, r.nonce) : this.#noPort()),
      () => this.#noPort(),
    );
  }

  #noPort(): void {
    this.portState = "none";
    this.mp.noPort();
    if (this.connectOpts && !this.soloed) {
      this.soloed = true;
      this.raise(this.room, "solo", { mode: this.connectOpts.mode ?? null, kind: "solo" });
    }
  }

  /** `nonce`: the one the roomScript verified the parent's port with, echoed in init. */
  #attach(port: any, protocol: unknown, nonce: unknown): void {
    this.port = port;
    if (typeof protocol === "number" && Number.isInteger(protocol) && protocol >= 1) this.protocol = protocol;
    this.portState = "ready";
    port.onmessage = (e: { data: unknown }) => this.receive(e.data);
    const init: Msg = { type: "nf:room:init", sdk: `js/${SDK_VERSION}` };
    if (typeof nonce === "string") init.nonce = nonce;
    this.postPort(init);
  }

  /** Runs `fn` once the parent's welcome has arrived (at once if it has). */
  afterWelcome(fn: () => void): void {
    if (this.welcomed) fn();
    else this.#afterWelcome.push(fn);
  }

  postPort(msg: Msg): void {
    this.port.postMessage(jsonCopy({ ...msg, protocol: this.protocol }));
  }

  // ---- receiving ------------------------------------------------------------------------------------------------------

  receive(data: unknown): void {
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      return this.#receiveFrame(bytes);
    }
    this.#receiveControl(data);
  }

  #receiveFrame(bytes: Uint8Array): void {
    const r = decodeFrame(bytes, { direction: "down" });
    if (!r.ok) {
      this.debug.dropped++;
      return;
    }
    if (!this.#fits(bytes.length)) return this.#inboxOverflow();
    this.inbox.push({ kind: "frame", frame: r.frame, conn: this.#conn, size: bytes.length });
  }

  /**
   * Whether one more entry of `size` bytes from the current socket fits the inbox cap, counting it if so. Only direct
   * mode is capped here; in bridge mode the parent owns the socket and the limit.
   */
  #fits(size: number): boolean {
    if (this.transport === "direct" && this.socket && (this.#inboxFrames + 1 > INBOX_FRAMES || this.#inboxBytes + size > INBOX_BYTES)) return false;
    this.#inboxFrames++;
    this.#inboxBytes += size;
    return true;
  }

  /**
   * The pump fell too far behind. The SDK drops the connection and every entry of it and of
   * older ones still waiting (none is applied), and reconnects as after an abnormal close, at the next pump if the pump
   * is stopped; the new joined brings the state back.
   */
  #inboxOverflow(): void {
    this.debug.inboxOverflows++;
    const conn = this.#conn;
    this.inbox = this.inbox.filter((it) => it.kind === "boundary" || it.kind === "event" || it.kind === "rateLimited" || it.kind === "closed" || it.conn === undefined || it.conn > conn);
    this.#inboxFrames = this.#inboxBytes = 0;
    this.#abandonSocket();
  }

  #receiveSocket(data: unknown): void {
    if (typeof data === "string") {
      const r = decodeText(data);
      if (!r.ok) {
        this.debug.dropped++;
        return;
      }
      // A world host's end notice (or its cancel) is the room's nf:room:server, as the parent bridge passes it on.
      return this.#receiveControl(worldEndingNotice(r.msg, this.protocol) ?? r.msg, utf8Length(data)); // its UTF-8 bytes
    }
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined;
    const batch = bytes && decodeBatch(bytes);
    if (!batch || !batch.ok) {
      this.debug.dropped++;
      return;
    }
    for (const f of batch.frames) this.#receiveFrame(f);
  }

  /** A control message from the port, or from the current socket with its text's length (`size`). */
  #receiveControl(data: unknown, size?: number): void {
    if (validateControl(data, { direction: "down", protocol: this.protocol }).action !== "accept") {
      this.debug.dropped++;
      return;
    }
    const msg = data as Msg;
    switch (msg.type) {
      case "nf:room:welcome":
        return this.#onWelcome(msg);
      case "nf:room:pong":
        // The receive time is now, not at the next pump.
        this.time.onPong(msg.t, msg.serverTime);
        this.#pings = this.#pings.filter((p) => p.t > msg.t);
        return;
      case "nf:room:ticket": {
        const pending = this.#tickets.get(msg.requestId);
        if (!pending) return;
        this.#tickets.delete(msg.requestId);
        this.cancel(pending.timer);
        pending.answer(msg);
        return;
      }
      case "nf:room:error":
        // An error answering a ticket request fails that attempt; it is the request's answer, not the game's.
        if (typeof msg.requestId === "string" && this.#tickets.has(msg.requestId)) return this.#ticketFailed(msg.requestId);
        break;
      case "nf:social:result":
        return this.social.onResult(msg);
      case "nf:mp:res":
        // The answer to an mp request settles at once, as a ticket's does; what it starts in the room comes in order.
        return this.mp.onAnswer(msg);
      case "nf:room:status":
        if (msg.state === "connecting" && this.transport === "direct" && !this.socket && !this.#outage && !this.closed && !this.soloed) this.#openWithTicket();
        break;
      case "nf:room:solo":
        this.soloed = true;
        break;
      case "nf:room:joined":
        this.#bridgeOutage = false;
        break;
    }
    if (msg.type === "nf:room:status" && msg.state === "reconnecting" && this.transport === "bridge" && !this.#bridgeOutage) {
      this.#bridgeOutage = true;
      this.#epoch++;
    }
    if (size === undefined) return void this.inbox.push({ kind: "msg", msg });
    if (!this.#fits(size)) return this.#inboxOverflow();
    this.inbox.push({ kind: "msg", msg, conn: this.#conn, size });
  }

  #onWelcome(msg: Msg): void {
    this.limits = msg.limits;
    this.transport = msg.transport;
    this.time.tickRate = msg.limits.tickHz;
    if (this.welcomed) return;
    this.welcomed = true;
    const waiting = this.#afterWelcome;
    this.#afterWelcome = [];
    for (const fn of waiting) {
      try {
        fn();
      } catch {
        // one call's failure never stops the ones after it
      }
    }
  }

  // ---- pump ---------------------------------------------------------------------------------------------------------

  #startPump(): void {
    if (this.#pumping !== undefined || this.pumpMode === "manual") return;
    if (this.pumpMode === "raf") {
      const raf = (globalThis as any).requestAnimationFrame;
      const loop = () => {
        this.pump();
        this.#pumping = raf(loop);
      };
      this.#pumping = raf(loop);
    } else {
      const loop = () => {
        this.pump();
        this.#pumping = this.later(loop, PUMP_TIMER_MS);
      };
      this.#pumping = this.later(loop, PUMP_TIMER_MS);
    }
  }

  /** Delivers what arrived since the last pump, in order; a latest-wins frame yields to a newer one of its channel. */
  pump(): void {
    const now = this.now();
    this.#pumpClock = this.#pumpTime(now);
    this.#pumpedAt = now;
    if (this.#outage && this.#pumpClock - this.#outage.heldFrom >= LIMITS.seatHeldMs) this.#lost("error");
    if (this.#attemptOnPump) {
      this.#attemptOnPump = false;
      if (this.#outage) this.#scheduleAttempt();
    }
    const items = this.inbox;
    if (items.length === 0) return;
    this.inbox = [];
    this.#inboxFrames = this.#inboxBytes = 0;
    const newest = new Map<number, number>();
    items.forEach((it, i) => {
      if (it.kind === "frame" && it.frame.latestWins) newest.set(it.frame.channel, i);
    });
    this.#expireHeld();
    items.forEach((it, i) => {
      if (it.kind === "event") it.target.emit(it.name, ...it.args);
      else if (it.kind === "rateLimited") this.#raiseRateLimited();
      // A superseded socket's entries are never applied: after the new joined they would pass for its own, and its
      // joined would end the outage with no socket.
      else if (it.kind === "closed") this.#lost(it.reason, true);
      // ... except its answers to this client's own requests, which change no room state.
      else if (it.kind !== "boundary" && it.conn !== undefined && it.conn !== this.#liveConn && !(it.kind === "msg" && answersRequest(it.msg))) this.debug.dropped++;
      else if (it.kind === "msg") this.#apply(it.msg);
      else if (it.kind === "boundary") this.#newConnection();
      else if (this.awaitingJoined) this.#hold(it.frame);
      else if (!it.frame.latestWins || newest.get(it.frame.channel) === i) this.#applyFrame(it.frame);
    });
  }

  /** The pumping time at `now`: the time since the last pump counts unless it is a stop. */
  #pumpTime(now = this.now()): number {
    const gap = now - this.#pumpedAt;
    return this.#pumpClock + (gap <= PUMP_STOPPED_MS ? gap : 0);
  }

  /** A new socket reached in inbox order: what follows waits for its joined; frames held for an older one go. */
  #newConnection(): void {
    this.awaitingJoined = true;
    this.debug.dropped += this.#held.length;
    this.#held = [];
  }

  /** A frame of a connection whose joined hasn't arrived: held (≤ 64, ≤ 1 s from now) and applied after it. */
  #hold(frame: Frame): void {
    if (this.#held.length >= HELD_FRAMES) {
      this.debug.dropped++;
      return;
    }
    this.#held.push({ frame, at: this.now() });
  }

  #expireHeld(): void {
    const now = this.now();
    const kept = this.#held.filter((h) => now - h.at <= HELD_MS);
    this.debug.dropped += this.#held.length - kept.length;
    this.#held = kept;
  }

  /** After a joined: the held frames, in arrival order, the newest of each latest-wins channel only. */
  #releaseHeld(): void {
    this.#expireHeld();
    const held = this.#held;
    this.#held = [];
    const newest = new Map<number, number>();
    held.forEach((h, i) => {
      if (h.frame.latestWins) newest.set(h.frame.channel, i);
    });
    held.forEach((h, i) => {
      if (!h.frame.latestWins || newest.get(h.frame.channel) === i) this.#applyFrame(h.frame);
    });
  }

  #applyFrame(frame: Frame): void {
    if (frame.from === SERVER_SLOT && (frame.kind === 2 || frame.kind === 3 || frame.kind === 4)) return this.#applyLevel2(frame);
    if (frame.kind === 1 && frame.from !== SERVER_SLOT && this.session && this.sessionCfg) {
      if (frame.payload.length < 4) {
        this.debug.dropped++;
        return;
      }
      const at = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength).getUint32(0, true);
      let input: unknown;
      try {
        input = this.sessionCfg.decodeInput(frame.payload.slice(4));
      } catch {
        this.debug.dropped++;
        return;
      }
      this.session.addRemoteInput(frame.from as number, at, input);
    }
  }

  /** A server event or snapshot: a delta needs the baseline it names; what doesn't decode is dropped and counted. */
  #applyLevel2(frame: Frame): void {
    if (frame.kind === 2 && frame.reliable && frame.seq <= (this.#eventSeq.get(frame.channel) ?? 0)) return; // a duplicate
    // A room without a schema gets JSON bodies: `null` decodes those and refuses binary ones.
    const r = decodeFramePayload(this.schema ?? null, frame, { direction: "down", base: (tick) => this.#baselines.get(tick) });
    if (!r.ok) {
      this.debug.dropped++;
      return;
    }
    if (frame.kind === 2) {
      if (frame.reliable && frame.seq <= (this.#eventSeq.get(frame.channel) ?? 0)) return; // already delivered
      if (frame.reliable) {
        this.#eventSeq.set(frame.channel, frame.seq);
        this.#ack(frame.channel, frame.seq);
      }
      this.net.emit("event", { event: r.event, data: r.data });
      return;
    }
    const snap = r as unknown as Snapshot & { baseTick: number };
    // Frozen all the way down, so a game's write can't reach the baseline later deltas decode against;
    // its bytes fields are its own copies, as typed arrays can't be frozen.
    deepFreeze(snap.state);
    deepFreeze(snap.private);
    const delivered: Snapshot = Object.freeze({
      tick: snap.tick,
      serverTimeMs: snap.serverTimeMs,
      ackSeq: snap.ackSeq,
      state: forGame(snap.state),
      ...(snap.private !== undefined ? { private: forGame(snap.private) } : {}),
    });
    this.latest = delivered;
    this.time.tick = snap.tick;
    this.#baselines.set(snap.tick, { tick: snap.tick, state: snap.state, ...(snap.private !== undefined ? { private: snap.private } : {}) });
    if (this.#baselines.size > MAX_BASELINES) this.#baselines.delete(this.#baselines.keys().next().value as number);
    this.#ack(frame.channel, snap.tick);
    this.net.emit("snapshot", delivered);
  }

  /**
   * Acks what was delivered (a snapshot's tick, an event's seq) within 100 ms, at most 10 times a second; one ack
   * frame holds every channel that has something new.
   */
  #ack(channel: number, upToSeq: number): void {
    this.#ackDue.set(channel, upToSeq);
    if (this.#ackTimer !== undefined) return;
    this.#ackTimer = this.later(() => {
      this.#ackTimer = undefined;
      const due = [...this.#ackDue].sort((a, b) => a[0] - b[0]).map(([c, u]) => ({ channel: c, upToSeq: u }));
      this.#ackDue.clear();
      if (!due.length) return;
      this.#ackSentAt = this.now();
      this.sendFrame({ kind: 5, reliable: false, latestWins: false, compressed: false, channel: 0, seq: 0, payload: encodeAcks(due) });
    }, this.#ackSentAt + ACK_INTERVAL_MS - this.now());
  }

  /** The server's current tick as this client estimates it, from the newest snapshot and the synced clock. */
  estimateTick(): number {
    const s = this.latest;
    if (!s) return 0;
    const tickMs = 1000 / (this.limits.tickHz || 20);
    const tick = s.tick + Math.round((this.time.serverNow() - s.serverTimeMs) / tickMs);
    return Math.min(0xffffffff, Math.max(0, tick));
  }

  sendInput(input: unknown): number {
    if (!this.schema) throw new Error("net.sendInput needs room.connect({schema})");
    const seq = ++this.inputSeq;
    const payload = encodeInputPayload(this.schema, { seq, tick: this.estimateTick(), input });
    if (this.inRoom) this.sendFrame({ kind: 1, reliable: false, latestWins: false, compressed: false, channel: INPUT_CHANNEL, seq: 0, payload });
    return seq;
  }

  #apply(msg: Msg): void {
    const room = this.room;
    switch (msg.type) {
      case "nf:room:joined":
        return this.#onJoined(msg);
      case "nf:room:player":
        return this.#onPlayer(msg);
      case "nf:room:host": {
        this.hostPid = this.#appliedHost = msg.pid;
        for (const p of this.players.values()) p.isHost = p.id === msg.pid;
        if (this.me) this.me.isHost = this.me.id === msg.pid;
        return room.emit("host", this.players.get(msg.pid) ?? this.#stranger(msg.pid));
      }
      case "nf:room:state":
        return this.#onState(msg);
      case "nf:room:applied": {
        const moderation = this.#moderations.get(msg.requestId);
        if (moderation) {
          this.#moderations.delete(msg.requestId);
          if (msg.ok === true) return moderation.resolve(true);
          if (msg.code === "unknown_spectator") return moderation.resolve(false);
          return moderation.reject(new NimbleError("BAD_REQUEST", { message: String(msg.code) }));
        }
        const pending = this.#applied.get(msg.requestId);
        this.#applied.delete(msg.requestId);
        return pending?.done(msg.ok);
      }
      case "nf:room:timer":
        return room.emit("timer", msg.name);
      case "nf:room:message": {
        const event = { type: msg.event, from: msg.from, data: msg.data };
        if (room.listens("event")) this.processed.events++;
        room.emit("event", event);
        if (msg.from === "server") this.net.emit("message", event);
        return;
      }
      case "nf:room:chat":
        return room.emit("chat", msg);
      case "nf:room:error": {
        // a refusal answering a moderation call rejects it, and is no error event.
        const moderation = typeof msg.requestId === "string" ? this.#moderations.get(msg.requestId) : undefined;
        if (moderation) {
          this.#moderations.delete(msg.requestId);
          return moderation.reject(new NimbleError(msg.code, { retryAfterMs: msg.retryAfterMs, message: msg.message }));
        }
        // An error answering a setSharedIf settles it.
        const pending = typeof msg.requestId === "string" ? this.#applied.get(msg.requestId) : undefined;
        if (pending) {
          this.#applied.delete(msg.requestId);
          pending.done(false);
        }
        return room.emit("error", new NimbleError(msg.code, { retryAfterMs: msg.retryAfterMs, message: msg.message }));
      }
      case "nf:room:visibility":
        return room.emit("paused", !msg.visible);
      case "nf:room:overlay":
        return room.emit("overlay", msg.open);
      case "nf:room:status":
        room.emit("status", msg);
        if (msg.state === "reconnecting" && this.joinedOnce && !this.closed && !this.reconnecting) {
          this.reconnecting = true;
          this.awaitingJoined = true;
          room.emit("connection", "reconnecting");
        }
        return;
      case "nf:room:left":
        return this.#close(msg.reason);
      case "nf:mp:player":
        return this.mp.onPlayer(msg.player);
      case "nf:room:solo":
        return room.emit("solo", { mode: msg.mode, kind: msg.kind });
      case "nf:room:desync":
        this.session?.emit("desync", msg.frame);
        return this.lockstep.emit("desync", msg.frame);
      case "nf:room:spectators":
        return room.emit("spectators", msg.count);
      case "nf:room:spectatorAction":
        return room.emit("action", { from: msg.from, type: msg.event, data: msg.data });
      case "nf:room:server":
        if (msg.event === "saved") return room.emit("saved", { at: msg.at });
        if (msg.event === "updating") return room.emit("updating", { inMs: msg.inMs });
        // /63: only migrate is a migrate; an event this SDK doesn't know is dropped.
        if (msg.event === "migrate") return room.emit("migrate", { from: msg.from, to: msg.to, shared: msg.shared, mine: msg.mine });
        if (msg.event === "world_ending") return room.emit("world_ending", { endsAt: msg.endsAt, reason: msg.reason });
        if (msg.event === "world_ending_cancelled") return room.emit("world_ending_cancelled", { endsAt: msg.endsAt });
        return;
      case "nf:room:match": {
        this.roomPhase = msg.phase;
        if (msg.phase !== "over") this.warnedOver = false;
        if (msg.phase === "started" || msg.phase === "over") this.warnedNotStarted = false;
        // Only the two a game acts on; the waiting room's phases stay the overlay's. Raised only when
        // it changes: the relay repeats the current match after every joined, which is no new start.
        if ((msg.phase !== "started" && msg.phase !== "over") || msg.phase === this.#raisedPhase) return;
        this.#raisedPhase = msg.phase;
        if (msg.phase === "started") return room.emit("match", { phase: "started" });
        const over: MatchEvent = { phase: "over" };
        if (Array.isArray(msg.results)) over.standings = msg.results.map((r: Msg): Standing => (r.score === undefined ? { pid: r.pid, rank: r.rank } : { pid: r.pid, rank: r.rank, score: r.score }));
        return room.emit("match", over);
      }
    }
  }

  #player(card: Msg): Player {
    return {
      id: card.pid,
      name: card.name,
      color: card.color,
      seat: card.slot,
      isHost: card.pid === this.hostPid,
      isMe: card.pid === this.me?.id || card.you === true,
      isSpectator: card.spectator === true,
      guest: card.guest,
      status: "here",
    };
  }

  #stranger(pid: string): Player {
    return { id: pid, name: "", color: 0, seat: -1, isHost: pid === this.hostPid, isMe: false, isSpectator: false, guest: true, status: "here" };
  }

  #onJoined(msg: Msg): void {
    const room = this.room;
    // SDK 2.0: one room per frame. Another room's joined while seated is a switch, which closes this one first;
    // after a close, the room an mp call seated this player in starts afresh. Neither reloads the game.
    const switched = this.joinedOnce && !this.closed && this.info !== undefined && msg.room.id !== this.info.roomId;
    if (switched || (this.closed && this.freshSeat)) {
      this.#resetRoom();
      if (switched) room.emit("closed", "switched");
    }
    this.freshSeat = false;
    const first = !this.joinedOnce;
    this.joinedOnce = true;
    this.inRoom = !this.closed;
    this.hostPid = msg.room.hostPid ?? msg.players.find((c: Msg) => c.host)?.pid;
    const myCard = msg.players.find((c: Msg) => c.pid === msg.you.pid);
    this.me = myCard
      ? { ...this.#player(myCard), isMe: true }
      : { id: msg.you.pid, name: "", color: 0, seat: msg.you.seat, isHost: msg.you.pid === this.hostPid, isMe: true, isSpectator: msg.room.spectator, guest: true, status: "here" };
    this.me.seat = msg.you.seat;
    const before = this.players;
    const hostBefore = this.#appliedHost;
    this.players = new Map();
    for (const card of [...msg.players].sort((a: Msg, b: Msg) => a.slot - b.slot)) {
      if (card.spectator === true) continue;
      this.players.set(card.pid, card.pid === this.me.id ? this.me : this.#player(card));
    }
    this.info = { roomId: msg.room.id, modeId: msg.room.mode, region: msg.room.region, rejoined: !first };
    const limits = msg.room.spectatorActions;
    if (limits) this.info.spectatorActions = { maxBytes: limits.maxBytes, intervalMs: limits.intervalMs };
    this.server = msg.server === undefined ? undefined : { ...msg.server };
    if (this.server) {
      this.info.server = this.server.id;
      if (this.server.mineVersion) this.info.mineVersion = { ...this.server.mineVersion };
    }
    // `me.state` is this player's own state (room.getState), not a field the roster compares.
    const me = this.me;
    Object.defineProperty(me, "state", { get: () => this.room.getState(me.id), enumerable: false, configurable: true });
    this.readyOf = new Map(msg.players.filter((c: Msg) => c.spectator !== true).map((c: Msg) => [c.pid, c.ready === true]));
    // The joined message's state replaces the SDK's copy; events for what changed.
    const shared = msg.shared ?? {};
    const changedKeys = [...new Set([...Object.keys(this.shared), ...Object.keys(shared)])].filter((k) => JSON.stringify(this.shared[k]) !== JSON.stringify(shared[k]));
    this.shared = { ...shared };
    this.revs = { ...(msg.revs ?? {}) };
    const states = msg.states ?? {};
    const changedPids = [...new Set([...Object.keys(this.states), ...Object.keys(states)])].filter((p) => JSON.stringify(this.states[p]) !== JSON.stringify(states[p]));
    this.states = { ...states };
    if ("private" in msg) this.privateValue = msg.private;
    this.time.start();
    this.#pings = [];
    // The host starts every (re)join with a full snapshot, so older baselines are no use.
    this.#baselines.clear();
    this.#eventSeq.clear();
    this.#startService();
    if (this.#outage) {
      this.cancel(this.#outage.timer);
      this.#outage = undefined;
    }
    for (const k of changedKeys) room.emit("shared", k);
    for (const p of changedPids) room.emit("state", this.players.get(p) ?? this.#stranger(p));
    this.#appliedHost = this.hostPid;
    if (!first) {
      this.#rosterChanges(before, hostBefore);
      // What went out on a lost connection and was never answered can't be answered now; the joined's revisions say
      // where things stand. What the game sent during the outage, queued for this connection, still waits.
      for (const [requestId, pending] of this.#applied) {
        if (pending.epoch >= this.#epoch) continue;
        this.#applied.delete(requestId);
        pending.done(false);
      }
      // SA- L2: a moderation call sent on the lost connection is never answered now: it rejects, it doesn't hang.
      for (const [requestId, pending] of this.#moderations) {
        if (pending.epoch >= this.#epoch) continue;
        this.#moderations.delete(requestId);
        pending.reject(new NimbleError("NETWORK", { message: "The connection was lost before the room answered." }));
      }
    }
    this.awaitingJoined = false;
    if (first) {
      room.emit("connection", "connected");
      room.emit("ready", this.info);
    } else {
      this.reconnecting = false;
      room.emit("connection", "resumed");
    }
    this.#releaseHeld();
  }

  /**
   * A rejoin's roster against the one last applied: what arrived on a superseded connection, or during
   * the outage, was never applied, so the game hears it now: leaves, joins, card updates, then a new host.
   */
  #rosterChanges(before: Map<string, Player>, hostBefore: string | undefined): void {
    const room = this.room;
    for (const [pid, p] of before) if (!this.players.has(pid)) room.emit("leave", Object.assign(p, { status: "left" }), "left");
    for (const [pid, p] of this.players) if (!before.has(pid)) room.emit("join", p);
    for (const [pid, p] of this.players) {
      const old = before.get(pid);
      if (old && visiblyChanged(old, p)) room.emit("update", p);
    }
    if (this.hostPid !== hostBefore && this.hostPid !== undefined) room.emit("host", this.players.get(this.hostPid) ?? this.#stranger(this.hostPid));
  }

  #onPlayer(msg: Msg): void {
    const room = this.room;
    const card = msg.player;
    if (msg.event === "leave") {
      const left = (this.players.get(card.pid) ?? this.#player(card)) as unknown as LeftPlayer;
      left.status = "left";
      this.players.delete(card.pid);
      this.readyOf.delete(card.pid);
      return room.emit("leave", left, msg.reason);
    }
    if (card.spectator === true) return;
    const wasReady = this.readyOf.get(card.pid) ?? false;
    if (typeof card.ready === "boolean") this.readyOf.set(card.pid, card.ready);
    const player = this.#player(card);
    const known = this.players.get(card.pid);
    // (1),: the waiting room (`ready`, `rttMs`) is the overlay's, so a card that changes nothing a game
    // sees raises nothing.
    const changed = !known || msg.event === "join" || visiblyChanged(known, player);
    if (known) Object.assign(known, player, { isMe: known.isMe });
    else this.players = new Map([...this.players, [card.pid, player] as [string, Player]].sort((a, b) => a[1].seat - b[1].seat));
    if (changed) room.emit(msg.event === "join" ? "join" : "update", known ?? player);
    // Ready is the room's waiting room. A room mp seated this player in has no site lobby around it, so the game
    // draws it and hears readiness (Match lifecycle); a 1.x room.connect room's stays the site's.
    if (this.mpRoom !== undefined && typeof card.ready === "boolean" && card.ready !== wasReady) {
      const allReady = this.players.size > 0 && [...this.players.keys()].every((pid) => this.readyOf.get(pid) === true);
      room.emit("readiness", { pid: card.pid, ready: card.ready, allReady });
    }
  }

  #onState(msg: Msg): void {
    const room = this.room;
    if (msg.scope === "shared" || msg.scope === "player" || msg.scope === "private") this.processed.state++;
    if (msg.scope === "shared") {
      for (const [k, r] of Object.entries(msg.revs as Record<string, number>)) this.revs[k] = r;
      for (const [k, v] of Object.entries(msg.patch as Record<string, unknown>)) {
        this.shared[k] = v;
        room.emit("shared", k);
      }
    } else if (msg.scope === "player") {
      this.states[msg.pid] = { ...(this.states[msg.pid] ?? {}), ...msg.patch };
      room.emit("state", this.players.get(msg.pid) ?? this.#stranger(msg.pid));
    } else if (msg.scope === "private") {
      this.privateValue = msg.value;
      room.emit("private", msg.value);
    }
  }

  #close(reason: string): void {
    this.inRoom = false;
    this.#stopService();
    if (this.closed) return;
    this.closed = true;
    this.mpRoom = undefined;
    this.server = undefined;
    this.#dropHost();
    for (const pending of this.#applied.values()) pending.done(false);
    this.#applied.clear();
    this.#dropModerations();
    this.room.emit("closed", reason);
  }

  /** A closed room has no host on this page: room.me and room.players say so, as room.isHost does. */
  #dropHost(): void {
    for (const p of this.players.values()) p.isHost = false;
    if (this.me) this.me.isHost = false;
  }

  /** Forgets the room this SDK was in, for the next one in the same frame (SDK 2.0). */
  #resetRoom(): void {
    this.#stopService();
    for (const pending of this.#applied.values()) pending.done(false);
    this.#applied.clear();
    this.#dropModerations();
    this.lastActionAt = -Infinity;
    if (this.#mineTimer !== undefined) {
      this.cancel(this.#mineTimer);
      this.#mineTimer = undefined;
    }
    this.#mine = undefined;
    this.ownState = undefined;
    this.closed = this.inRoom = this.joinedOnce = this.reconnecting = this.warnedOver = this.warnedNotStarted = false;
    this.awaitingJoined = true;
    this.roomPhase = this.#raisedPhase = undefined;
    this.info = this.me = this.hostPid = this.#appliedHost = this.server = undefined;
    this.players = new Map();
    this.readyOf = new Map();
    this.shared = {};
    this.revs = {};
    this.states = {};
    this.privateValue = undefined;
    this.#bridgeOutage = false;
  }

  // ---- sending to the room ------------------------------------------------------------------------------------------

  /**
   * Takes a token for a message (everything on the room's wire except pings, inputs and acks count). None left:
   * false, and one RATE_LIMITED error a second at most.
   */
  allow(): boolean {
    const now = this.now();
    const rate = BUCKET_SHARE * this.limits.maxMessagesPerSecond;
    const capacity = Math.floor(BUCKET_SHARE * BUCKET_FACTOR * this.limits.maxMessagesPerSecond);
    this.#tokens = Math.min(capacity, this.#tokens === undefined ? capacity : this.#tokens + ((now - this.#refilledAt) * rate) / 1000);
    this.#refilledAt = now;
    if (this.#tokens < 1) {
      if (!this.#rateQueued) {
        this.#rateQueued = true;
        this.inbox.push({ kind: "rateLimited" });
      }
      return false;
    }
    this.#tokens -= 1;
    return true;
  }

  #raiseRateLimited(): void {
    this.#rateQueued = false;
    const now = this.now();
    if (now - this.#rateRaisedAt < 1000) return;
    this.#rateRaisedAt = now;
    const missing = 1 - (this.#tokens ?? 1);
    const retryAfterMs = missing > 0 ? Math.ceil((missing * 1000) / (BUCKET_SHARE * this.limits.maxMessagesPerSecond)) : 0;
    this.room.emit("error", new NimbleError("RATE_LIMITED", { retryAfterMs }));
  }

  /** Sends a room message on its transport; false when there is none right now (direct mode between sockets). */
  sendRoom(msg: Msg): boolean {
    const full = jsonCopy({ ...msg, protocol: this.protocol });
    if (this.transport === "direct" && SOCKET_TYPES.has(msg.type)) {
      if (!this.socket || this.socket.readyState !== 1) return false;
      this.socket.send(JSON.stringify(full));
      return true;
    }
    if (this.portState !== "ready") return false;
    this.port.postMessage(full);
    return true;
  }

  sendFrame(frame: Omit<Frame, "from">): boolean {
    let bytes: Uint8Array;
    try {
      bytes = encodeFrame(frame as Frame, { direction: "up", maxMessageBytes: this.limits.maxMessageBytes });
    } catch {
      return false;
    }
    if (this.transport === "direct") {
      if (!this.socket || this.socket.readyState !== 1) return false;
      const batch = encodeBatch([bytes]);
      if (!batch.ok) return false;
      this.socket.send(batch.messages[0]);
      return true;
    }
    if (this.portState !== "ready") return false;
    const buffer = bytes.buffer as ArrayBuffer; // a fresh buffer of exactly the frame
    this.port.postMessage(buffer, [buffer]);
    return true;
  }

  /** An mp request's args as the shell will take them (parseMpRequest), or undefined: refused here. */
  mpArgs(op: MpOp, args: Record<string, unknown>): Record<string, unknown> | undefined {
    const copy = tryJsonCopy(args);
    if (!copy) return undefined;
    const parsed = parseMpRequest({ type: "nf:mp:req", protocol: this.protocol, id: "check", op, args: copy.value }, { protocol: this.protocol });
    return parsed && !("bad" in parsed) ? parsed.args : undefined;
  }

  /** A control message the SDK built, checked as the bridge will check it. */
  valid(msg: Msg): boolean {
    return validateControl({ ...msg, protocol: this.protocol }, { direction: "up", protocol: this.protocol, maxMessageBytes: this.limits.maxMessageBytes }).action === "accept";
  }

  setMine(value: Record<string, unknown>): void {
    const copy = tryJsonCopy(value);
    if (!copy) return; // no JSON: nothing is sent
    this.ownState = copy.value as Record<string, unknown>;
    this.#mine = copy.value as Record<string, unknown>;
    if (this.#mineTimer !== undefined) return;
    this.#mineTimer = this.later(() => this.#flushMine(), this.#mineSentAt + SETMINE_INTERVAL_MS - this.now());
  }

  #flushMine(): void {
    this.#mineTimer = undefined;
    const value = this.#mine;
    this.#mine = undefined;
    if (value === undefined || !this.inRoom) return;
    const msg = { type: "nf:room:state", scope: "mine", patch: value };
    if (!this.valid(msg) || !this.allow()) return;
    this.#mineSentAt = this.now();
    this.sendRoom(msg);
  }

  addApplied(requestId: string, done: (ok: boolean) => void): void {
    this.#applied.set(requestId, { done, epoch: this.#epoch });
  }

  /**: a moderation call waiting for the room's `applied` (or refusal) with its requestId. */
  addModeration(requestId: string, resolve: (done: boolean) => void, reject: (error: NimbleError) => void): void {
    this.#moderations.set(requestId, { resolve, reject, epoch: this.#epoch });
  }

  dropModeration(requestId: string): void {
    this.#moderations.delete(requestId);
  }

  #dropModerations(): void {
    for (const pending of this.#moderations.values()) pending.reject(new NimbleError("NOT_IN_ROOM", { message: "Not in a room." }));
    this.#moderations.clear();
  }

  // ---- service: time pings and the heartbeat ------------------------------------------------------------------------

  #startService(): void {
    if (this.#service !== undefined) return;
    const run = () => {
      this.#service = this.later(run, SERVICE_MS);
      this.#serviceTick();
    };
    this.#service = this.later(run, 0);
  }

  #stopService(): void {
    this.cancel(this.#service);
    this.#service = undefined;
  }

  #serviceTick(): void {
    if (!this.inRoom) return;
    const direct = this.transport === "direct";
    if (direct && (!this.socket || this.socket.readyState !== 1)) return;
    for (let t = this.time.takePing(); t !== undefined; t = this.time.takePing()) {
      if (this.sendRoom({ type: "nf:room:ping", t })) this.#pings.push({ t, sentAt: this.now() });
    }
    // Direct mode: a ping without a pong for 10 s is a dead socket. The parent watches its own in bridge mode.
    if (direct && this.#pings.length && this.now() - this.#pings[0].sentAt >= LIMITS.pongDeadlineMs) this.#abandonSocket();
  }

  // ---- direct mode: tickets, sockets and reconnecting ---------------------------------------------------------------

  #openWithTicket(): void {
    const requestId = this.newId();
    this.#tickets.set(requestId, {
      answer: (reply) => {
        if (!this.closed) this.#openSocket(reply.url, reply.protocols);
      },
      // No answer within 10 s fails the attempt like an abnormal close.
      timer: this.later(() => this.#ticketFailed(requestId), LIMITS.requestTimeoutMs),
    });
    this.postPort({ type: "nf:room:ticket", requestId });
  }

  #ticketFailed(requestId: string): void {
    const pending = this.#tickets.get(requestId);
    if (!pending) return;
    this.#tickets.delete(requestId);
    this.cancel(pending.timer);
    if (!this.closed && !this.socket) this.#socketClosed(1006);
  }

  #openSocket(url: string, protocols: string[]): void {
    let ws: any;
    try {
      ws = new this.WS(url, protocols);
    } catch {
      return this.#socketClosed(1006);
    }
    ws.binaryType = "arraybuffer";
    this.socket = ws;
    // The boundary takes effect when the pump reaches it, after what the old socket left in the inbox.
    this.#conn++;
    this.#liveConn = this.#conn;
    this.#inboxFrames = this.#inboxBytes = 0; // a superseded connection's leftovers never count
    this.inbox.push({ kind: "boundary" });
    ws.onmessage = (e: { data: unknown }) => {
      if (this.socket === ws) this.#receiveSocket(e.data);
    };
    ws.onclose = (e: { code?: number }) => {
      if (this.socket !== ws) return;
      this.socket = undefined;
      this.#socketClosed(e.code ?? 1006, typeof (e as { reason?: unknown }).reason === "string" ? (e as { reason: string }).reason : "");
    };
  }

  /** Closes a socket that stopped answering and reconnects (as an abnormal close). */
  #abandonSocket(): void {
    const ws = this.socket;
    this.socket = undefined;
    ws.onmessage = ws.onclose = null;
    try {
      ws.close();
    } catch {
      // already closing
    }
    this.#socketClosed(1006);
  }

  #socketClosed(code: number, closeReasonText = ""): void {
    this.#pings = [];
    if (this.closed) return;
    const how = closeReason(code);
    if (!how.reconnect) {
      // For good: the room's reason is its pending nf:room:left, else the close frame's when it is one of left's
      // reasons, else the code's. Queued so what the socket left in the inbox is applied first.
      const reason = isLeftReason(closeReasonText, this.protocol) ? closeReasonText : code === 4003 ? "kicked" : "error";
      return void this.inbox.push({ kind: "closed", reason });
    }
    // The closed socket is superseded at once: nothing of it still in the inbox is applied.
    this.#liveConn = -1;
    this.#epoch++;
    if (!this.#outage) {
      // One reconnecting for the whole outage, and the seat is held for 120 s of pumping time.
      this.#outage = { attempt: 0, backoff: false, heldFrom: this.#pumpTime() };
      this.reconnecting = true;
      this.raise(this.room, "connection", "reconnecting");
    }
    if (how.backoff) this.#outage.backoff = true;
    // With the pump stopped (a hidden tab), nothing is fetched or opened until it runs again.
    if (this.now() - this.#pumpedAt > PUMP_STOPPED_MS) this.#attemptOnPump = true;
    else this.#scheduleAttempt();
  }

  #scheduleAttempt(): void {
    const outage = this.#outage!;
    const k = ++outage.attempt;
    const [lo, hi] = outage.backoff ? [LIMITS.reconnectMaxMs / 2, LIMITS.reconnectMaxMs] : [LIMITS.reconnectMinMs, Math.min(LIMITS.reconnectMaxMs, LIMITS.reconnectMinMs * 2 ** k)];
    outage.timer = this.later(() => this.#openWithTicket(), lo + this.random() * (hi - lo));
  }

  /** `now`: raised at once, from pump(), instead of at the next pump. */
  #lost(reason: string, now = false): void {
    const tell = (target: Emitter, name: string, ...args: unknown[]) => (now ? target.emit(name, ...args) : this.raise(target, name, ...args));
    this.#attemptOnPump = false;
    if (this.#outage) {
      this.cancel(this.#outage.timer);
      this.#outage = undefined;
    }
    if (this.socket) {
      const ws = this.socket;
      this.socket = undefined;
      ws.onmessage = ws.onclose = null;
      try {
        ws.close();
      } catch {
        // already closing
      }
    }
    this.inRoom = false;
    this.#stopService();
    // The room is over once: lost at most once and never after closed, pending requests settled as #close does
    //.
    if (this.closed) return;
    this.closed = true;
    this.mpRoom = undefined;
    this.server = undefined;
    this.#dropHost();
    tell(this.room, "connection", "lost");
    for (const pending of this.#applied.values()) pending.done(false);
    this.#applied.clear();
    tell(this.room, "closed", reason);
  }

  // ---- connect ------------------------------------------------------------------------------------------------------

  connect(opts: { mode?: string; world?: unknown; schema?: unknown }): void {
    if (this.connectOpts) return;
    if (opts.schema !== undefined) {
      const parsed = parseSchema(opts.schema);
      if (!parsed.ok) throw new TypeError(`room.connect: the schema is invalid (${parsed.errors.map((e) => `${e.code} at ${e.path}`).join(", ")})`);
      this.schema = parsed.schema;
    }
    this.connectOpts = { ...opts };
    if (this.portState === "none") return this.#noPort();
    const nf = this.g.__nfRoom;
    if (nf && nf.ready) this.raise(this.room, "connection", "connecting");
    this.startBridge();
    this.afterWelcome(() => {
      const lobby: Msg = { type: "nf:room:lobby" };
      if (opts.mode !== undefined) lobby.mode = opts.mode;
      if (opts.world !== undefined) lobby.world = opts.world; // an extra field until adds it
      this.postPort(lobby);
    });
  }
}

// ---- the public objects -------------------------------------------------------------------------------------------

/** Level 1. */
class RoomApi extends Emitter {
  readonly #core: Core;

  /** @internal */
  constructor(core: Core) {
    super();
    this.#core = core;
  }

  get info(): RoomInfo | undefined {
    return this.#core.info;
  }

  get me(): Player | undefined {
    return this.#core.me;
  }

  /** The live players (no spectators) in seat order. */
  get players(): Player[] {
    return [...this.#core.players.values()];
  }

  get isHost(): boolean {
    const c = this.#core;
    // A closed room has no host here: the leaver's closed handler reads false, as a switched room's does.
    return !c.closed && c.me !== undefined && c.me.id === c.hostPid;
  }

  /** `on(name, cb)`: one of RoomEvents, with its callback's arguments; `match` is the room's started and over
   * . */
  on<K extends keyof RoomEvents>(name: K, cb: RoomEvents[K]): () => void {
    return super.on(name, cb as Listener);
  }

  off<K extends keyof RoomEvents>(name: K, cb: RoomEvents[K]): void {
    super.off(name, cb as Listener);
  }

  connect(opts: { mode?: string; world?: unknown; schema?: unknown } = {}): void {
    this.#core.connect(opts);
  }

  getShared(key: string): unknown {
    return Object.hasOwn(this.#core.shared, key) ? this.#core.shared[key] : undefined;
  }

  getRevision(key: string): number {
    return Object.hasOwn(this.#core.revs, key) ? this.#core.revs[key] : 0;
  }

  /** Writes one shared key; it changes for everyone (this player included) when the room's state arrives. */
  setShared(key: string, value: unknown, opts: { hostOnly?: boolean } = {}): void {
    this.#sendState(key, value, { hostOnly: opts.hostOnly ?? true });
  }

  /** Compare-and-set: resolves with whether the room applied it (the key was still at `rev`). */
  setSharedIf(key: string, value: unknown, rev: number): Promise<boolean> {
    const requestId = this.#core.newId();
    return new Promise<boolean>((resolve) => {
      if (!this.#sendState(key, value, { ifRev: { [key]: rev }, requestId })) return resolve(false);
      this.#core.addApplied(requestId, resolve);
    });
  }

  #sendState(key: string, value: unknown, extra: Record<string, unknown>): boolean {
    const c = this.#core;
    // The JSON copy comes first: a reused object goes as two copies, an undefined field is absent.
    const copy = tryJsonCopy(value);
    if (!copy || !c.inRoom || PROTO_KEYS.includes(key)) return false;
    const msg = { type: "nf:room:state", scope: "shared", patch: { [key]: copy.value }, ...extra };
    if (!c.valid(msg) || !c.allow()) return false;
    return c.sendRoom(msg);
  }

  setTimer(name: string, seconds: number): void {
    const c = this.#core;
    const msg = { type: "nf:room:timer", name, seconds };
    if (c.inRoom && c.valid(msg) && c.allow()) c.sendRoom(msg);
  }

  /** This player's own keys, merged into its state for everyone: at most one message per 50 ms. */
  setMine(value: Record<string, unknown>): void {
    if (!isPlainObject(value)) throw new TypeError("setMine takes an object");
    this.#core.setMine(value);
  }

  getState(pid: string): Record<string, unknown> | undefined {
    const c = this.#core;
    if (pid === c.me?.id && c.ownState !== undefined) return c.ownState;
    return Object.hasOwn(c.states, pid) ? c.states[pid] : undefined;
  }

  getPrivate(): unknown {
    return this.#core.privateValue;
  }

  send(type: string, data: unknown, opts: { to?: "others" | "player" | "host" | "all"; playerId?: string } = {}): { ok: true } | { ok: false; code: string } {
    const c = this.#core;
    if (!c.inRoom || !c.me) return { ok: false, code: "NOT_IN_ROOM" };
    const copy = tryJsonCopy(data);
    if (!copy) return { ok: false, code: "BAD_REQUEST" };
    if (copy.bytes > c.limits.maxMessageBytes) return { ok: false, code: "TOO_LARGE" };
    const to = opts.to ?? "others";
    const msg: Msg = { type: "nf:room:send", event: type, data: copy.value };
    if (to === "player") msg.to = [opts.playerId];
    else if (to === "host") msg.to = [c.hostPid];
    // Anything else the bridge refuses (a bad event name or player id, JSON nested over 32 deep) is BAD_REQUEST here.
    if (!c.valid(msg)) return { ok: false, code: "BAD_REQUEST" };
    if (!c.allow()) return { ok: false, code: "RATE_LIMITED" };
    if (!c.sendRoom(msg)) return { ok: false, code: "NETWORK" };
    if (to === "all") c.raise(this, "event", { type, from: c.me.id, data: msg.data });
    return { ok: true };
  }

  /**
   * a spectator's action for the room's host (a mode with `spectatorActions`): at most
   * `info.spectatorActions.maxBytes` of JSON, one per `intervalMs`. Checked here first, nothing posted on a refusal.
   */
  sendAction(type: string, data: unknown): { ok: true } | { ok: false; code: string; retryAfterMs?: number } {
    const c = this.#core;
    if (!c.inRoom || !c.me) return { ok: false, code: "NOT_IN_ROOM" };
    const limits = c.info?.spectatorActions;
    if (!limits || !c.me.isSpectator) return { ok: false, code: "NOT_ALLOWED" };
    const copy = tryJsonCopy(data);
    if (!copy) return { ok: false, code: "BAD_REQUEST" };
    const msg: Msg = { type: "nf:room:spectatorAction", event: type, data: copy.value };
    if (!c.valid(msg)) return { ok: false, code: "BAD_REQUEST" };
    if (copy.bytes > limits.maxBytes) return { ok: false, code: "TOO_LARGE" };
    const wait = c.lastActionAt + limits.intervalMs - c.now();
    if (wait > 0) return { ok: false, code: "RATE_LIMITED", retryAfterMs: Math.ceil(wait) };
    if (!c.allow()) return { ok: false, code: "RATE_LIMITED" };
    if (!c.sendRoom(msg)) return { ok: false, code: "NETWORK" };
    c.lastActionAt = c.now();
    return { ok: true };
  }

  /**: the host mutes a spectator by its tag (an action's `from`): true when the room did, false for a tag it
   *  has no spectator for. */
  muteSpectator(id: string): Promise<boolean> {
    return this.#moderate("mute", id);
  }

  /**: the host lets a muted spectator act again. */
  unmuteSpectator(id: string): Promise<boolean> {
    return this.#moderate("unmute", id);
  }

  /**: the host drops a spectator from the room for the room's life. */
  dropSpectator(id: string): Promise<boolean> {
    return this.#moderate("drop", id);
  }

  #moderate(op: "mute" | "unmute" | "drop", id: string): Promise<boolean> {
    const c = this.#core;
    if (!c.inRoom || !c.me) return Promise.reject(new NimbleError("NOT_IN_ROOM", { message: "Not in a room." }));
    if (!c.info?.spectatorActions) return Promise.reject(new NimbleError("NOT_ALLOWED", { message: "This room takes no spectator actions." }));
    if (c.me.id !== c.hostPid) return Promise.reject(new NimbleError("HOST_ONLY", { message: "Only the room's host moderates spectators." }));
    const requestId = c.newId();
    const msg: Msg = { type: "nf:room:spectatorModerate", sid: id, op, requestId };
    if (!c.valid(msg)) return Promise.reject(new NimbleError("BAD_REQUEST", { message: `${op}Spectator: not a spectator's id` }));
    return new Promise((resolve, reject) => {
      c.addModeration(requestId, resolve, reject);
      if (c.sendRoom(msg)) return;
      c.dropModeration(requestId);
      reject(new NimbleError("NETWORK"));
    });
  }

  emote(id: string): void {
    const c = this.#core;
    const msg = { type: "nf:room:emote", id };
    if (c.inRoom && c.valid(msg) && c.allow()) c.sendRoom(msg);
  }

  /**
   * Ends the match with its result: one nf:room:result {standings} for every player. Only the host's
   * call counts; a guest's is ignored with a warning, and any call outside a room. Every host call is posted: the room
   * refuses a second result or one it can't take, and the game gets its error, so a retry works.
   * Before the match has started (the room waiting or counting down) it posts nothing and warns once, until the next
   * match starts or ends; the next waiting room warns again.
   */
  endMatch(result: MatchResult = {}): void {
    if (!isPlainObject(result)) throw new TypeError("room.endMatch takes {winner?, scores?}");
    const { winner, scores } = result as { winner?: unknown; scores?: unknown };
    if (winner !== undefined && typeof winner !== "string") throw new TypeError("room.endMatch: winner is a player id");
    if (scores !== undefined && (!isPlainObject(scores) || !Object.values(scores).every((v) => typeof v === "number" && Number.isFinite(v))))
      throw new TypeError("room.endMatch: scores maps player ids to finite numbers");
    const c = this.#core;
    if (!c.inRoom || !c.me) return;
    if (!this.isHost) {
      console.warn("room.endMatch: only the host's call ends the match; this player isn't the host");
      return;
    }
    if (c.roomPhase === "over") {
      // The room's own state, not this SDK's post: a game calling it every frame sends nothing more.
      if (!c.warnedOver) console.warn("room.endMatch: the match is already over; call it again in the next match");
      c.warnedOver = true;
      return;
    }
    if (c.roomPhase === "waiting" || c.roomPhase === "countdown") {
      // Games call it from a frame loop, so once per not-started stretch, and nothing goes to the room (c). A
      // phase not heard yet keeps the post: the room decides then.
      if (!c.warnedNotStarted) console.warn("room.endMatch: the match hasn't started yet; the host's room.start() starts it (or, in an \"auto\" mode, minPlayers players do)");
      c.warnedNotStarted = true;
      return;
    }
    const players = this.players;
    let known = winner;
    if (winner !== undefined && !players.some((p) => p.id === winner)) {
      // A typo'd id would end the match without its winner and say nothing.
      console.warn(`room.endMatch: the winner ${JSON.stringify(winner)} isn't a player in this room; it is left out`);
      known = undefined;
    }
    const msg = { type: "nf:room:result", standings: standings(players, known, scores as Record<string, number> | undefined) };
    if (!c.valid(msg)) return;
    c.allow(); // counted, never refused
    c.sendRoom(msg);
  }

  leave(): void {
    const c = this.#core;
    if (!c.inRoom) return;
    c.allow(); // counted, never refused
    c.sendRoom({ type: "nf:room:leave" });
  }

  // ---- SDK 2.0: through the page's host shell; each rejects with a NimbleError ----

  /** The room's code, to type in mp.joinRoom: the room mp seated this player in. */
  get code(): string | undefined {
    return this.#core.mpRoom?.code;
  }

  /** The room's invite link, which the page made on its own host. */
  get inviteUrl(): string | undefined {
    return this.#core.mpRoom?.inviteUrl;
  }

  /**
   * Copies the invite link: with the game's clipboard if it may, else the page copies the link it made. Call it from a
   * click; `url` is the link, to show for copying by hand when `copied` is false.
   */
  async copyInvite(): Promise<{ copied: boolean; url: string }> {
    const c = this.#core;
    await c.mp.ready(true);
    const url = c.mpRoom?.inviteUrl;
    const clipboard = c.g.navigator?.clipboard;
    // A frame whose permissions policy refuses clipboard-write (the game page's) never tries: Chrome logs the refusal.
    const policy = c.g.document?.permissionsPolicy ?? c.g.document?.featurePolicy;
    const mayCopy = typeof policy?.allowsFeature !== "function" || policy.allowsFeature("clipboard-write");
    if (url !== undefined && mayCopy && typeof clipboard?.writeText === "function") {
      try {
        await clipboard.writeText(url);
        return { copied: true, url };
      } catch {
        // the frame may not copy: the page does
      }
    }
    return (await c.mp.ask("copyInvite", {})) as { copied: boolean; url: string };
  }

  /** Opens the device's share sheet with the invite link and the game's `text`, where there is one. */
  shareInvite(opts: { text?: string } = {}): Promise<{ shared: boolean }> {
    return this.#core.mp.call("shareInvite", { text: opts?.text }, true) as Promise<{ shared: boolean }>;
  }

  /** This player's Ready; every game hears `readiness`. */
  setReady(ready: boolean): Promise<void> {
    return this.#core.mp.call("setReady", { ready }, true) as Promise<void>;
  }

  /** The host starts the match (a mode whose `start` is "host"; HOST_ONLY for others, NOT_ALLOWED where it starts by itself). */
  start(): Promise<void> {
    return this.#core.mp.call("start", {}, true) as Promise<void>;
  }

  /** The host starts the next match in the same room, after Match over. */
  playAgain(): Promise<void> {
    return this.#core.mp.call("playAgain", {}, true) as Promise<void>;
  }

  /** Removes a player: the room's current host may; a ban beyond the room is for the owner and moderators. */
  kick(pid: string, opts: KickOptions = {}): Promise<void> {
    return this.#core.mp.call("kick", { pid, ban: opts?.ban, hours: opts?.hours }, true) as Promise<void>;
  }

  /** Reports a player in this room, for one of the site's reasons. */
  report(pid: string, opts: { reason: ReportReason }): Promise<void> {
    return this.#core.mp.call("report", { ...(isPlainObject(opts) ? opts : { reason: undefined }), pid }, true) as Promise<void>;
  }

  /** The persistent server this room is, or null in any other room. */
  get server(): RoomServer | null {
    const c = this.#core;
    const id = c.server?.id;
    if (id === undefined || !c.inRoom) return null;
    const decide = (args: Record<string, unknown>): Promise<void> => {
      if (c.server?.id !== id || !c.inRoom) return Promise.reject(new NimbleError("NOT_IN_ROOM", { message: `Not on server ${id}.` }));
      return c.mp.call("serverDecide", args, true) as Promise<void>;
    };
    return { id, keep: (shared?: Record<string, unknown>) => decide({ decision: "keep", shared }), reset: () => decide({ decision: "reset" }) };
  }

  /** The host sets the room's metadata, which open lists show.: the shell decides who may (HOST_ONLY, or
   *  NOT_IN_ROOM outside a room), so the request always goes up. */
  setMeta(meta: RoomMeta): Promise<void> {
    return this.#core.mp.call("setMeta", { meta }) as Promise<void>;
  }

  /** The host makes the room private (by code and link only) or public (listed, and quick play fills it); the shell
   *  decides who may, as setMeta. */
  setAccess(access: RoomAccess): Promise<void> {
    return this.#core.mp.call("setAccess", { access }) as Promise<void>;
  }
}

/** mp.init()'s stand-ins when online play isn't available (MpSession). */
const UNAVAILABLE: Omit<MpSession, "available" | "sdk"> = { player: { id: "", name: "", guest: true, signedIn: false, isOwner: false }, launch: null, host: { kind: "embed", origin: "" }, capabilities: [], modes: [] };
/** mp.init() settles within this, available or not. */
const INIT_TIMEOUT_MS = 3000;
/** An mp request the shell hasn't answered by then rejects TIMEOUT. */
const MP_REQUEST_TIMEOUT_MS = 30_000;
/** The ops that seat this player in a room: one at a time. */
const SEATING = new Set<MpOp>(["createRoom", "joinRoom", "watchRoom", "quickPlay", "joinServer"]);

/**
 * SDK 2.0: who is playing, and making, finding and joining rooms. Every call asks the page's host
 * shell one `nf:mp:req` on the port and settles with its `nf:mp:res`; a refusal rejects with a NimbleError. Arguments
 * that can't be right are refused here (BAD_REQUEST) without asking. Making it does nothing until a call needs it.
 */
class MpApi extends Emitter {
  readonly #core: Core;
  #session: Promise<MpSession> | undefined;
  #settled: MpSession | undefined;
  #noPort: (() => void) | undefined;
  #pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: unknown) => void; timer: unknown }>();
  #seating = false;
  #loaded = false;

  /** @internal */
  constructor(core: Core) {
    super();
    this.#core = core;
  }

  on<K extends keyof MpEvents>(name: K, cb: MpEvents[K]): () => void {
    return super.on(name, cb as Listener);
  }

  off<K extends keyof MpEvents>(name: K, cb: MpEvents[K]): void {
    super.off(name, cb as Listener);
  }

  /** Who is playing, what the page was opened for, and whether online play is available here. Asks once. */
  init(): Promise<MpSession> {
    this.#session ??= new Promise<MpSession>((resolve) => {
      const c = this.#core;
      let done = false;
      const settle = (session: MpSession) => {
        if (done) return;
        done = true;
        c.cancel(timer);
        this.#settled = session;
        this.loaded();
        resolve(session);
      };
      const unavailable = (reason: MpUnavailableReason): MpSession => ({ ...UNAVAILABLE, available: false, reason, sdk: SDK_VERSION });
      const timer = c.later(() => settle(unavailable("timeout")), INIT_TIMEOUT_MS);
      this.#noPort = () => settle(unavailable("unsupported-host"));
      c.startBridge();
      if (c.portState === "none") return this.#noPort();
      c.afterWelcome(() =>
        this.ask("init", {}, false).then(
          (value) => {
            const session = { ...UNAVAILABLE, ...(value as object), sdk: SDK_VERSION } as MpSession;
            if (!done) return settle(session);
            // Late: the game hears it, and init() gives it from now on.
            if (!session.available || this.#settled?.available) return;
            this.#settled = session;
            this.#session = Promise.resolve(session);
            c.raise(this, "available", session);
          },
          () => settle(unavailable("service-down")),
        ),
      );
    });
    return this.#session;
  }

  /**
   * Tells the page the game has shown its first screen, so the page lets the player press it. mp.init() does it when it
   * settles; call this earlier if the first screen is ready sooner. Once per load: never post nimble-loaded by hand.
   */
  loaded(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    const g = this.#core.g;
    // Shared with the SDK's loaded(), so the page hears it once per document however the game calls it.
    const mark = Symbol.for("nimblefox.loaded");
    if ((g as Record<symbol, unknown>)[mark] === true) return;
    (g as Record<symbol, unknown>)[mark] = true;
    const parent = g.parent;
    if (parent && parent !== g && typeof parent.postMessage === "function") parent.postMessage({ type: "nimble-loaded" }, "*");
  }

  /** Makes a room and seats this player in it as its host; `ready` follows. Private unless `access` is "public". */
  createRoom(opts: { mode: string; access?: RoomAccess; maxPlayers?: number; meta?: RoomMeta }): Promise<MpRoom> {
    const o: Partial<typeof opts> = isPlainObject(opts) ? opts : {};
    return this.#seat("createRoom", { mode: o.mode, access: o.access, maxPlayers: o.maxPlayers, meta: o.meta });
  }

  /** Joins the room of a code (4–6 letters and digits, either case); `ready` follows. */
  joinRoom(code: string): Promise<MpRoom> {
    return this.#seat("joinRoom", { code });
  }

  /**: watches the room of a code as a spectator (a stream's viewer); `ready` follows. A spectator sees what
   *  players see and, where the mode has `spectatorActions`, sends the host actions with room.sendAction. */
  watchRoom(code: string): Promise<MpRoom> {
    return this.#seat("watchRoom", { code });
  }

  /** Open rooms of the game to join by code, not full first, then the fullest. */
  listRooms(opts: { mode?: string; where?: RoomMeta; limit?: number } = {}): Promise<RoomSummary[]> {
    const o: Partial<typeof opts> = isPlainObject(opts) ? opts : {};
    return this.call("listRooms", { mode: o.mode, where: o.where, limit: o.limit }) as Promise<RoomSummary[]>;
  }

  /** Seats this player in an open room of the mode (matching `where`), or opens one; `ready` follows. */
  quickPlay(opts: { mode: string; where?: RoomMeta }): Promise<MpRoom> {
    const o: Partial<typeof opts> = isPlainObject(opts) ? opts : {};
    return this.#seat("quickPlay", { mode: o.mode, where: o.where });
  }

  /** The game's servers. */
  listServers(): Promise<ServerSummary[]> {
    return this.call("listServers", {}) as Promise<ServerSummary[]>;
  }

  /** Joins one of the game's servers by its id; `ready` follows. A server still waking is asked once more by itself. */
  joinServer(id: string): Promise<MpRoom> {
    return this.#seat("joinServer", { id });
  }

  /** This player no longer meets that player in rooms. */
  block(pid: string): Promise<void> {
    return this.call("block", { pid }) as Promise<void>;
  }

  unblock(pid: string): Promise<void> {
    return this.call("unblock", { pid }) as Promise<void>;
  }

  /** How many are playing the game (or a mode) now, and in how many rooms. */
  count(opts: { mode?: string } = {}): Promise<{ playing: number; rooms: number }> {
    return this.call("count", { mode: isPlainObject(opts) ? opts.mode : undefined }) as Promise<{ playing: number; rooms: number }>;
  }

  #seat(op: MpOp, args: Record<string, unknown>): Promise<MpRoom> {
    const c = this.#core;
    if (!c.mpArgs(op, args)) return Promise.reject(badArgs(op));
    if (this.#seating) return Promise.reject(new NimbleError("ALREADY_IN_ROOM", { message: `${op}: another room is already being joined` }));
    this.#seating = true;
    // a server that is waking answers SERVER_ASLEEP_RETRY "waking"; it is asked once more after retryAfterMs.
    const asked =
      op !== "joinServer"
        ? this.call(op, args)
        : this.call(op, args).catch((error) => {
            if (!(error instanceof NimbleError) || error.code !== "SERVER_ASLEEP_RETRY" || error.reason !== "waking") throw error;
            return new Promise((resolve) => c.later(() => resolve(undefined), error.retryAfterMs ?? 0)).then(() => this.call(op, args));
          });
    return asked.then(
      (value) => {
        this.#seating = false;
        const room = { ...(value as MpRoom) };
        // /63: who hosts a server is the relay's to say (the longest-connected player), which the shell can't
        // know at its ticket; so a server's isHost follows the room, as room.isHost does.
        if (op === "joinServer") {
          Object.defineProperty(room, "isHost", { enumerable: true, get: () => c.mpRoom === room && c.me !== undefined && c.me.id === c.hostPid });
        }
        c.mpRoom = room;
        c.freshSeat = true;
        return room;
      },
      (error) => {
        this.#seating = false;
        throw error;
      },
    );
  }

  /** @internal Online play available (and this player in a room, for the room's calls), else the reason as a rejection. */
  async ready(inRoom = false): Promise<void> {
    const session = await this.init();
    if (!session.available) throw new NimbleError("MULTIPLAYER_OFF", { message: "Online play isn't available here." });
    if (inRoom && !this.#core.inRoom) throw new NimbleError("NOT_IN_ROOM", { message: "Not in a room." });
  }

  /** @internal A checked call: BAD_REQUEST here, then MULTIPLAYER_OFF or NOT_IN_ROOM, then the shell's answer. */
  call(op: MpOp, args: Record<string, unknown>, inRoom = false): Promise<unknown> {
    if (!this.#core.mpArgs(op, args)) return Promise.reject(badArgs(op));
    return this.ready(inRoom).then(() => this.ask(op, args));
  }

  /** @internal Asks the shell, unchecked for availability. */
  ask(op: MpOp, args: Record<string, unknown>, timeout = true): Promise<unknown> {
    const c = this.#core;
    const checked = c.mpArgs(op, args);
    if (!checked) return Promise.reject(badArgs(op));
    const id = c.newId();
    return new Promise((resolve, reject) => {
      const timer = timeout
        ? c.later(() => {
            if (!this.#pending.delete(id)) return;
            reject(new NimbleError("TIMEOUT", { message: `${op}: the page didn't answer` }));
          }, MP_REQUEST_TIMEOUT_MS)
        : undefined;
      this.#pending.set(id, { resolve, reject, timer });
      c.postPort({ type: "nf:mp:req", id, op, args: checked });
    });
  }

  /** @internal An `nf:mp:res` the bridge accepted: settles its request, once. */
  onAnswer(msg: Msg): void {
    const pending = this.#pending.get(msg.id);
    if (!pending) return;
    this.#pending.delete(msg.id);
    this.#core.cancel(pending.timer);
    if (msg.ok) return pending.resolve(msg.value);
    const e = msg.error;
    pending.reject(new NimbleError(e.code, { message: e.message, retryAfterMs: e.retryAfterMs, allowed: e.allowed, field: e.field, reason: e.reason }));
  }

  /** @internal The shell's `nf:mp:player`: the identity changed. */
  onPlayer(player: MpPlayer): void {
    const copy = { ...player };
    if (this.#settled?.available) {
      this.#settled = { ...this.#settled, player: copy };
      this.#session = Promise.resolve(this.#settled);
    }
    this.emit("player", copy);
  }

  /** @internal The page has no bridge: online play isn't available. */
  noPort(): void {
    this.#noPort?.();
  }
}

const badArgs = (op: string) => new NimbleError("BAD_REQUEST", { message: `mp ${op}: an argument can't be right` });

/**
 * endMatch's standings: the winner first, then players with a score (higher first), then the rest; equal places share
 * a rank and the next rank skips (1, 1, 3); by rank, then seat. Nobody placed (no winner, no score) is no standings.
 */
function standings(players: Player[], winner: string | undefined, scores: Record<string, number> | undefined): { pid: string; rank: number; score?: number }[] {
  const scoreOf = (p: Player) => (scores && Object.hasOwn(scores, p.id) ? scores[p.id] : undefined);
  if (!players.some((p) => p.id === winner || scoreOf(p) !== undefined)) return [];
  const place = (p: Player): [number, number] => (p.id === winner ? [0, 0] : scoreOf(p) !== undefined ? [1, -scoreOf(p)!] : [2, 0]);
  const ahead = (a: Player, b: Player) => {
    const [x, y] = [place(a), place(b)];
    return x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]);
  };
  return players
    .map((p) => ({ p, rank: 1 + players.filter((o) => ahead(o, p)).length }))
    .sort((a, b) => a.rank - b.rank || a.p.seat - b.p.seat)
    .map(({ p, rank }) => (scoreOf(p) === undefined ? { pid: p.id, rank } : { pid: p.id, rank, score: scoreOf(p)! }));
}

/** NimbleTime fed by the connection: pings at each joined, pongs applied when they arrive. */
class TimeApi extends TimeSync {
  /** The newest snapshot's tick (level 2). */
  tick = 0;
  /** `welcome.limits.tickHz`. */
  tickRate = 20;

  /** @internal */
  constructor(core: Core) {
    super(() => core.now());
  }
}

/** Level 2 on payloads: inputs up, snapshots (full and delta) and events down, acks up. */
class NetApi extends Emitter {
  readonly #core: Core;

  /** @internal */
  constructor(core: Core) {
    super();
    this.#core = core;
  }

  send(type: string, data: unknown) {
    return this.#core.room.send(type, data);
  }

  /** Sends this tick's input; returns its seq (1, 2, … for the whole session, never reset by a reconnect). */
  sendInput(input: unknown): number {
    return this.#core.sendInput(input);
  }

  /** The newest delivered snapshot's state. */
  latest(): unknown {
    return this.#core.latest?.state;
  }

  /** The newest snapshot's private part. */
  private(): unknown {
    return this.#core.latest?.private;
  }
}

type SocialRequest = { msg: Msg; resolve: (data: unknown) => void; reject: (e: unknown) => void; sends: number; timer: unknown; settled: boolean };

/** Level 0 and its offline queue. */
class SocialApi {
  readonly #core: Core;
  readonly #pending = new Map<string, SocialRequest>();
  readonly #counters = new Map<string, { delta: number; waiting: { resolve: (d: unknown) => void; reject: (e: unknown) => void }[]; timer: unknown }>();

  /** @internal */
  constructor(core: Core) {
    this.#core = core;
  }

  submitScore(board: string, score: number, meta?: unknown): Promise<unknown> {
    const msg: Msg = { type: "nf:social:submit", board, score };
    if (meta !== undefined) msg.meta = meta;
    return this.#request(msg);
  }

  getLeaderboard(board: string, scope = "global", count = 10): Promise<unknown> {
    return this.#request({ type: "nf:social:leaderboard", board, scope, count });
  }

  getCounter(counter: string): Promise<unknown> {
    return this.#request({ type: "nf:social:counter", counter });
  }

  showLeaderboard(board: string): void {
    const c = this.#core;
    c.startBridge();
    c.afterWelcome(() => c.postPort({ type: "nf:social:show", board }));
  }

  /** Deltas are summed per counter and sent at most every 5 s; every call resolves with its batch's result. */
  addToCounter(counter: string, delta: number): Promise<unknown> {
    const c = this.#core;
    let batch = this.#counters.get(counter);
    if (!batch) {
      batch = { delta: 0, waiting: [], timer: undefined };
      this.#counters.set(counter, batch);
    }
    const b = batch;
    b.delta += delta;
    const settled = new Promise<unknown>((resolve, reject) => b.waiting.push({ resolve, reject }));
    if (b.timer === undefined) {
      b.timer = c.later(() => {
        b.timer = undefined;
        const waiting = b.waiting;
        const sum = b.delta;
        b.waiting = [];
        b.delta = 0;
        this.#request({ type: "nf:social:counter:add", counter, delta: sum }).then(
          (data) => waiting.forEach((w) => w.resolve(data)),
          (e) => waiting.forEach((w) => w.reject(e)),
        );
      }, COUNTER_BATCH_MS); // a batch collects for 5 s from its first delta, so batches are at least 5 s apart
    }
    return settled;
  }

  #request(body: Msg): Promise<unknown> {
    const c = this.#core;
    c.startBridge();
    return new Promise((resolve, reject) => {
      const requestId = c.newId();
      const copy = tryJsonCopy({ ...body, requestId });
      if (!copy) return reject(new NimbleError("BAD_REQUEST", { message: "a social call's values must be JSON" }));
      const req: SocialRequest = { msg: copy.value as Msg, resolve, reject, sends: 0, timer: undefined, settled: false };
      this.#pending.set(requestId, req);
      c.afterWelcome(() => this.#send(req));
    });
  }

  #send(req: SocialRequest): void {
    const c = this.#core;
    if (req.settled) return;
    req.sends++;
    c.postPort(req.msg);
    // No result within 10 s counts as TIMEOUT, which is retryable.
    req.timer = c.later(() => this.#retry(req, 0), LIMITS.requestTimeoutMs);
  }

  /** The call stays queued and goes again with the same requestId, after a backoff that grows with each send. */
  #retry(req: SocialRequest, notBefore: number): void {
    const c = this.#core;
    const hi = Math.min(LIMITS.reconnectMaxMs, LIMITS.reconnectMinMs * 2 ** (req.sends + 1));
    const wait = Math.max(notBefore, LIMITS.reconnectMinMs + c.random() * (hi - LIMITS.reconnectMinMs));
    req.timer = c.later(() => this.#send(req), wait);
  }

  /** @internal */
  onResult(msg: Msg): void {
    const req = this.#pending.get(msg.requestId);
    if (!req || req.settled) return;
    this.#core.cancel(req.timer);
    if (msg.ok) return this.#settle(req, () => req.resolve(msg.data));
    const code = typeof msg.code === "string" ? msg.code : "SERVER_ERROR";
    if (Object.hasOwn(ERROR_CODES, code) && ERROR_CODES[code].retryable) return this.#retry(req, typeof msg.retryAfterMs === "number" ? msg.retryAfterMs : 0);
    this.#settle(req, () => req.reject(new NimbleError(code, { retryAfterMs: msg.retryAfterMs })));
  }

  #settle(req: SocialRequest, how: () => void): void {
    req.settled = true;
    this.#pending.delete(req.msg.requestId);
    how();
  }
}

/** Level 3: a LockstepSession wired to relay. */
class LockstepApi extends Emitter {
  readonly #core: Core;

  /** @internal */
  constructor(core: Core) {
    super();
    this.#core = core;
  }

  start<I>(sim: Simulation<I>, cfg: Partial<LockstepConfig<I>> & Pick<LockstepConfig<I>, "encodeInput" | "decodeInput" | "defaultInput">): LockstepSession<I> {
    const c = this.#core;
    const players = [...c.players.values()];
    const seats = players.length ? Math.max(players.length, ...players.map((p) => p.seat + 1)) : cfg.seats;
    const session = new LockstepSession<I>(sim, { ...cfg, ...(seats ? { seats } : {}), ...(c.me ? { localSeat: c.me.seat } : {}) });
    session.on("localInput", (frame: number, input: I) => {
      const encoded = cfg.encodeInput(input);
      const payload = new Uint8Array(4 + encoded.length);
      new DataView(payload.buffer).setUint32(0, frame, true);
      payload.set(encoded, 4);
      c.sendFrame({ kind: 1, reliable: false, latestWins: false, compressed: false, channel: LOCKSTEP_CHANNEL, seq: 0, payload });
    });
    session.on("checksum", (frame: number, value: number) => {
      const msg = { type: "nf:room:checksum", frame, value };
      if (c.inRoom && c.allow()) c.sendRoom(msg);
    });
    c.session = session;
    c.sessionCfg = cfg as any;
    return session;
  }
}

export type Nimble = { room: RoomApi; mp: MpApi; time: TimeApi; net: NetApi; social: SocialApi; lockstep: LockstepApi; pump(): void; debug: { dropped: number } };

export function createNimble(options: NimbleOptions = {}): Nimble {
  const core = new Core(options);
  return { room: core.room, mp: core.mp, time: core.time, net: core.net, social: core.social, lockstep: core.lockstep, pump: () => core.pump(), debug: core.debug };
}
