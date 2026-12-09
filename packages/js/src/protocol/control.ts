// Bridge control messages: the handshake, structural validation of `nf:room:*`, `nf:social:*` and
// SDK 2.0's `nf:mp:*` messages in both directions, the shell's request check (parseMpRequest), the error message, and
// social payload chunking. Codes that depend on parent or host state (NOT_IN_ROOM, RATE_LIMITED, HOST_ONLY,
// ROOM_*, …) are not produced here.
import { ERROR_CODES, LIMITS, PROTOCOL_VERSION, SPECTATOR_ACTIONS, SUPPORTED_PROTOCOLS } from "./constants.ts";
import type { Direction, Refusal } from "./frames.ts";
import { charLength, isArrayBuffer, isFiniteNumber, isId, isInt, isObject, isPid, isPlainObject, PROTO_KEYS } from "./util.ts";

const NONCE_RE = /^[0-9a-f]{32}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const EVENT_RE = /^[A-Za-z0-9_:-]{1,32}$/;
const SDK_RE = /^[A-Za-z0-9_.-]{1,32}\/[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/;

/** A hello offers at most this many protocols. */
const MAX_HELLO_PROTOCOLS = 16;

export function acceptHello(
  msg: unknown,
  options?: { supported?: number[] },
): { ok: true; protocol: number } | Refusal<"BAD_REQUEST" | "UNSUPPORTED_PROTOCOL"> {
  const supported = options?.supported ?? SUPPORTED_PROTOCOLS;
  if (
    !isObject(msg) ||
    msg.type !== "nf:room:hello" ||
    !Array.isArray(msg.protocols) ||
    msg.protocols.length === 0 ||
    msg.protocols.length > MAX_HELLO_PROTOCOLS ||
    !msg.protocols.every((p) => isInt(p, 1)) ||
    typeof msg.path !== "string" ||
    typeof msg.nonce !== "string" ||
    !NONCE_RE.test(msg.nonce) ||
    // the hello's public id, which the parent echoes in nf:room:port; never the nonce, which never travels back.
    typeof msg.id !== "string" ||
    !NONCE_RE.test(msg.id) ||
    msg.id === msg.nonce
  )
    return { ok: false, code: "BAD_REQUEST", detail: "malformed hello" };
  const common = (msg.protocols as number[]).filter((p) => supported.includes(p));
  if (common.length === 0) return { ok: false, code: "UNSUPPORTED_PROTOCOL" };
  return { ok: true, protocol: Math.max(...common) };
}

type Check = (v: unknown) => boolean;
/** A field rule: the check, and whether the field may be absent. */
type Rule = [Check, boolean?];
type Fields = Record<string, Rule>;

const req = (check: Check): Rule => [check];
const opt = (check: Check): Rule => [check, true];
const oneOf =
  (...values: unknown[]): Check =>
  (v) =>
    values.includes(v);
const bool: Check = (v) => typeof v === "boolean";
const finite: Check = isFiniteNumber;
const int =
  (min = -Infinity, max = Infinity): Check =>
  (v) =>
    isInt(v, min, max);
const id: Check = isId;
const pid: Check = isPid;
const string: Check = (v) => typeof v === "string";
const any: Check = (v) => v !== undefined;
const plainObject: Check = isObject;
const arrayOf =
  (check: Check): Check =>
  (v) =>
    Array.isArray(v) && v.every(check);
const shape =
  (fields: Fields): Check =>
  (v) =>
    isObject(v) && fieldsOk(v, fields);

function fieldsOk(msg: Record<string, unknown>, fields: Fields): boolean {
  for (const [name, [check, optional]] of Object.entries(fields)) {
    const v = msg[name];
    if (v === undefined) {
      if (!optional) return false;
    } else if (!check(v)) return false;
  }
  return true;
}

const scope = oneOf("global", "friends", "week", "around", "today");
const count = int(1, 100);

const playerCard = shape({
  pid: req(pid),
  slot: req(int(0, 0xfffe)),
  name: req((v) => typeof v === "string" && charLength(v) >= 1 && charLength(v) <= 32),
  color: req(int(0, LIMITS.paletteSize - 1)),
  you: req(bool),
  guest: req(bool),
  host: opt(bool),
  spectator: opt(bool),
  avatar: opt(string),
  // The waiting room: optional, so an older host's cards pass; the host rounds and clamps rttMs.
  ready: opt(bool),
  rttMs: opt(int(0, 10000)),
});

const positive = int(1);
const u32 = int(0, 0xffffffff);
/** Integer milliseconds on the room clock (`joined.serverTime`), 0 to 2^53 − 1. */
const roomTime = int(0, Number.MAX_SAFE_INTEGER);
/** A mode's player bounds (the manifest's rule). */
const players = int(1, 10000);
const timerName = (v: unknown) => typeof v === "string" && EVENT_RE.test(v);
/** A room's live spectators (the cap; an action mode's is higher). */
const spectatorCount = int(0, SPECTATOR_ACTIONS.maxSpectators);
/** A spectator's room-scoped tag, what the host sees instead of its pid. */
const SPECTATOR_TAG_RE = /^[a-z2-7]{16}$/;
const spectatorTag = (v: unknown) => typeof v === "string" && SPECTATOR_TAG_RE.test(v);
/** A match's results hold at most a player each of 64 (the manifest's teams bound). */
const MAX_RESULTS = 64;
/** One player's place in a match's results; an entry's unknown fields are ignored, as in other nested shapes. */
const matchResult = shape({ pid: req(pid), rank: req(players), score: opt(finite), team: opt((v) => isInt(v, 0, 63) || isId(v)) });
/** An object none of whose own keys is a prototype key: state patches, revisions, joined's state. */
const safeKeys = (v: unknown): v is Record<string, unknown> => isPlainObject(v) && !Object.keys(v).some((k) => PROTO_KEYS.includes(k));
/** A key's revision for relay compare-and-set; an absent key is revision 0. */
const revs: Check = (v) => safeKeys(v) && Object.values(v).every((r) => isInt(r, 0, Number.MAX_SAFE_INTEGER));

const SERVER_ID_RE = /^[a-z0-9-]{1,32}$/;
const isServerId = (v: unknown) => typeof v === "string" && SERVER_ID_RE.test(v);
const stateVersion = int(0, Number.MAX_SAFE_INTEGER);
/** `joined.server`. */
const serverInfo = shape({ id: req(isServerId), stateVersion: req(stateVersion), mineVersion: opt(shape({ from: req(stateVersion), to: req(stateVersion) })) });
/** Down `nf:room:server` by event. */
const DOWN_SERVER: Record<string, Fields> = {
  saved: { at: req(roomTime) },
  updating: { inMs: req(int(0)) },
  migrate: { from: req(stateVersion), to: req(stateVersion), shared: req(safeKeys), mine: req(safeKeys) },
  // The world rests at endsAt (the server's ms) for its owner's world-hours; it saves first.
  world_ending: { endsAt: req(roomTime), reason: req(id) },
  // The end of endsAt was called off (the owner paid): the world stays.
  world_ending_cancelled: { endsAt: req(roomTime) },
};

/** A world host's `{type: "world_ending", endsAt, reason}` notice or its
 *  `{type: "world_ending_cancelled", endsAt}` (host/world-rooms.ts) as the down `nf:room:server` its players are given,
 *  or undefined for anything else. */
export function worldEndingNotice(msg: unknown, protocol: number): Record<string, unknown> | undefined {
  if (!isPlainObject(msg)) return undefined;
  if (msg.type === "world_ending") return { type: "nf:room:server", protocol, event: "world_ending", endsAt: msg.endsAt, reason: msg.reason };
  if (msg.type === "world_ending_cancelled") return { type: "nf:room:server", protocol, event: "world_ending_cancelled", endsAt: msg.endsAt };
  return undefined;
}
/** A migrate decision carries a whole world, the relay's 30 KiB shared cap plus room for its keys; past the
 *  room's caps it is the room's STATE_FULL, not TOO_LARGE. Every other message keeps maxMessageBytes. */
export const SERVER_DECIDE_MAX_BYTES = 32 * 1024;

/** Up: game → parent → server. `requestId` is checked for every type before these rules. */
const UP: Record<string, Fields> = {
  // `nonce` echoes the one the roomScript verified the port with; the parent uses no port until it matches.
  "nf:room:init": {
    sdk: req((v) => typeof v === "string" && SDK_RE.test(v)),
    nonce: opt((v) => typeof v === "string" && NONCE_RE.test(v)),
    wants: opt(shape({ chatBubbles: opt(bool), results: opt(bool) })),
  },
  "nf:room:lobby": { mode: opt(id), view: opt(oneOf("home", "quick", "create", "join")) },
  "nf:room:quickplay": { mode: req(id) },
  "nf:room:ready": { ready: req(bool) },
  // The waiting room: host only, which the room host enforces (HOST_ONLY), not this table.
  "nf:room:start": { cancel: opt(bool) },
  "nf:room:readyCheck": {},
  "nf:room:leave": {},
  // The overflow resync: the game lost control messages and asks for the room as it is now. Answered with
  // ordinary down messages carrying its requestId (status, then joined or left); nothing else is read.
  "nf:room:resync": {},
  // hostOnly and ifRev go only with scope shared (checked in checkControl).
  "nf:room:state": { scope: req(oneOf("shared", "mine")), patch: req(safeKeys), hostOnly: opt(bool), ifRev: opt(revs) },
  "nf:room:timer": { name: req(timerName), seconds: req((v) => isFiniteNumber(v) && v > 0 && v <= 86400) },
  "nf:room:checksum": { frame: req(u32), value: req(u32) },
  "nf:room:send": { event: req((v) => typeof v === "string" && EVENT_RE.test(v)), data: req(any), to: opt(arrayOf(pid)) },
  // a spectator's action for the host, and the host's say over a spectator (by its tag).
  "nf:room:spectatorAction": { event: req((v) => typeof v === "string" && EVENT_RE.test(v)), data: req(any) },
  "nf:room:spectatorModerate": { sid: req(spectatorTag), op: req(oneOf("mute", "unmute", "drop")) },
  "nf:room:emote": { id: req(id) },
  "nf:room:result": { standings: req(arrayOf(shape({ pid: req(pid), rank: req(int(1)), score: opt(finite) }))) },
  "nf:room:ticket": {},
  "nf:room:ping": { t: req(finite) },
  // the host's answer to a server's migrate; `shared` (keep only) may be a whole world (SERVER_DECIDE_MAX_BYTES).
  "nf:room:server": { decision: req(oneOf("keep", "reset")), shared: opt(safeKeys) },
  "nf:room:log": { level: req(oneOf("debug", "info", "warn", "error")), text: req((v) => typeof v === "string" && v.length <= 2048 && charLength(v) <= 1024) },
  "nf:social:submit": { board: req(id), score: req(finite), meta: opt(any) },
  "nf:social:leaderboard": { board: req(id), scope: req(scope), count: req(count) },
  "nf:social:show": { board: req(id) },
  "nf:social:ghost:save": { track: req(id), score: req(finite), size: req(positive) },
  "nf:social:ghosts": { track: req(id), scope: req(scope), count: req(count) },
  "nf:social:counter:add": { counter: req(id), delta: req(int()) },
  "nf:social:counter": { counter: req(id) },
  "nf:social:gift:send": { to: req(pid), kind: req(id), amount: req(positive) },
  "nf:social:gifts": {},
  "nf:social:gift:claim": { id: req(id) },
  "nf:social:snapshot:publish": { slot: req(id), size: req(positive) },
  "nf:social:snapshot": { pid: req(pid), slot: req(id) },
  "nf:social:friends": {},
  "nf:social:chunk": { index: req(int(0)), last: req(bool), bytes: req(isArrayBuffer) },
};

// world_resting: a world's end at its owner's world-hours cap, the host's close 4000 `world_resting`.
const LEFT_REASONS = ["left", "kicked", "room-closed", "host-left", "banned", "disabled", "budget", "maintenance", "version-mismatch", "error", "updated", "world_resting"];

/** Down: server → parent → game. */
const DOWN: Record<string, Fields> = {
  "nf:room:welcome": {
    you: req(playerCard),
    limits: req(shape({ maxMessageBytes: req(positive), maxMessagesPerSecond: req(positive), maxInputHz: req(positive), tickHz: req(positive), maxPlayers: req(positive) })),
    features: req(shape({ chatBubbles: req(bool), emotes: req(arrayOf(string)), spectating: req(bool) })),
    transport: req(oneOf("bridge", "direct")),
  },
  "nf:room:status": { state: req(oneOf("idle", "lobby", "matching", "waiting", "connecting", "joined", "reconnecting", "ended")), detail: opt(plainObject) },
  "nf:room:joined": {
    room: req(shape({
      id: req(id), mode: req(id), region: req(id), spectator: req(bool), tier: opt(int(0)), hostPid: opt(pid),
      spectatorActions: opt(shape({ maxBytes: req(positive), intervalMs: req(positive) })),
    })),
    you: req(shape({ pid: req(pid), seat: req(int(0)), team: opt((v) => isInt(v, 0) || isId(v)) })),
    players: req(arrayOf(playerCard)),
    serverTime: req(finite),
    // A relay room's state at join.
    shared: opt(safeKeys),
    revs: opt(revs),
    states: opt((v) => isPlainObject(v) && Object.entries(v).every(([k, s]) => isPid(k) && safeKeys(s))),
    private: opt(any),
    // a persistent server's room names its server, and an absent pid's old `mine` its version.
    server: opt(serverInfo),
  },
  // what a persistent server tells its players; the event's fields are checked in checkControl.
  "nf:room:server": { event: req(oneOf("saved", "updating", "migrate", "world_ending", "world_ending_cancelled")) },
  // relay vocabulary; state's fields depend on its scope (DOWN_STATE).
  "nf:room:state": { scope: req(oneOf("shared", "player", "private")) },
  "nf:room:applied": { ok: req(bool), code: opt(id), revs: opt(revs) },
  "nf:room:timer": { name: req(timerName) },
  "nf:room:desync": { frame: req(u32) },
  "nf:room:spectators": { count: req(spectatorCount) },
  "nf:room:player": { event: req(oneOf("join", "leave", "update")), player: req(playerCard), reason: opt(oneOf("left", "disconnected", "kicked", "timeout")) },
  "nf:room:host": { pid: req(pid) },
  // The waiting room: from is the host, never "server"; startsAt goes with countdown only (checkControl).
  "nf:room:readyCheck": { from: req(pid), endsAt: req(roomTime) },
  // over carries the game's results when the room's host reported them; watching is the live spectators,
  // a count only. Both are checked first, so a refusal's detail names them (checkMatch).
  "nf:room:match": {
    phase: req(oneOf("waiting", "countdown", "started", "over")),
    startsAt: opt(roomTime),
    minPlayers: req(players),
    maxPlayers: req(players),
    results: opt(arrayOf(matchResult)),
    watching: opt(spectatorCount),
  },
  "nf:room:message": { from: req((v) => v === "server" || isPid(v)), event: req((v) => typeof v === "string" && EVENT_RE.test(v)), data: req(any) },
  "nf:room:spectatorAction": { from: req(spectatorTag), event: req((v) => typeof v === "string" && EVENT_RE.test(v)), data: req(any) },
  "nf:room:chat": { from: req(pid), kind: req(oneOf("emote", "phrase", "text")), id: opt(id), text: opt(string) },
  "nf:room:visibility": { visible: req(bool) },
  "nf:room:overlay": { open: req(bool) },
  "nf:room:solo": { mode: req(id), kind: req(oneOf("bots", "practice", "solo")) },
  "nf:room:left": { reason: req(oneOf(...LEFT_REASONS)) },
  "nf:room:error": { code: req((v) => typeof v === "string" && Object.hasOwn(ERROR_CODES, v)), retryable: req(bool), retryAfterMs: opt(int(0)), message: opt(string) },
  "nf:room:pong": { t: req(finite), serverTime: req(finite), rttMs: req((v) => isFiniteNumber(v) && v >= 0) },
  "nf:room:ticket": {
    url: req((v) => typeof v === "string" && v.startsWith("wss://")),
    protocols: req((v) => Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && /^nf-mp-v[1-9][0-9]*$/.test(v[0]) && typeof v[1] === "string" && v[1] !== "" && !v[1].startsWith("nf-mp-v")),
    expiresAt: req(finite),
  },
  "nf:social:result": { ok: req(bool), data: opt(any), code: opt(string), retryAfterMs: opt(int(0)) },
  "nf:social:counter:changed": { counter: req(id), value: req(int()) },
};

/** Down `nf:room:state` by scope. */
const DOWN_STATE: Record<string, Fields> = {
  shared: { from: req((v) => v === "server" || isPid(v)), patch: req(safeKeys), revs: req(revs) },
  player: { pid: req(pid), patch: req(safeKeys) },
  private: { value: req(any) },
};

// ---------- SDK 2.0's request channel ----------
// On the same port, the game asks `nf:mp:req {id, op, args}` and the host shell answers each request once with
// `nf:mp:res {id, ok, value | error}`; `nf:mp:player {player}` is the shell's push when the player's identity changes.
// The shell checks requests with parseMpRequest, as the IAP store checks its frame's messages: exactly the op's keys
// (a key sent as undefined is absent), no answer without a usable id, BAD_REQUEST for anything else wrong. What a value
// may hold beyond its shape (meta's caps and screening, who may kick) is the server's check.

/** The ops of the request channel. */
export const MP_OPS = [
  "init", "createRoom", "joinRoom", "listRooms", "quickPlay", "listServers", "joinServer", "setMeta", "setAccess",
  "copyInvite", "shareInvite", "setReady", "start", "playAgain", "kick", "report", "block", "unblock", "count",
  "serverDecide", "watchRoom",
] as const;
export type MpOp = (typeof MP_OPS)[number];

/** A room code as the site reads it: 4–6 of these, either case (upper case on the wire). */
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_CODE_RE = new RegExp(`^[${ROOM_CODE_ALPHABET}]{4,6}$`, "i");
/** A typed room code as joinRoom asks for it: spaces (around and inside) and dashes dropped, upper case. The C# SDK's
 *  MpArgs does the same (mp.jsonl M..0157). Whether it is then a code is ROOM_CODE_RE's check. */
export const normalizeRoomCode = (code: string): string => code.replace(/[\s-]+/g, "").toUpperCase();
/** A report's reasons: exactly the web's. Reports take no note. */
export const REPORT_REASONS = ["harassment", "hateful", "sexual", "violent", "cheating", "inappropriate-name", "underage", "spam", "other"] as const;
/** Kick's bans: who may ban, and for how long, is the server's check. */
export const KICK_BANS = ["room", "server", "game"] as const;
/** A ban's hours: up to a year. */
const MAX_BAN_HOURS = 24 * 365;
/** Text the game offers with a share (the shell adds its own link). */
const MAX_SHARE_TEXT = 200;
/** listRooms' page. */
const MAX_LIST = 50;
/** A room's maxPlayers, as a mode's (the manifest's bound). */
const MAX_PLAYERS = 10000;

/** Meta and `where`: a plain object of string, finite number or boolean values, no prototype key. */
const flatMeta: Check = (v) => safeKeys(v) && Object.values(v).every((x) => typeof x === "string" || typeof x === "boolean" || isFiniteNumber(x));
const access = oneOf("private", "public");

/** Each op's args, exactly. */
const MP_ARGS: Record<MpOp, Fields> = {
  init: {},
  createRoom: { mode: req(id), access: opt(access), maxPlayers: opt(int(1, MAX_PLAYERS)), meta: opt(flatMeta) },
  joinRoom: { code: req((v) => typeof v === "string" && ROOM_CODE_RE.test(normalizeRoomCode(v))) },
  // a viewer's code is taken as a player's.
  watchRoom: { code: req((v) => typeof v === "string" && ROOM_CODE_RE.test(normalizeRoomCode(v))) },
  listRooms: { mode: opt(id), where: opt(flatMeta), limit: opt(int(1, MAX_LIST)) },
  quickPlay: { mode: req(id), where: opt(flatMeta) },
  listServers: {},
  joinServer: { id: req((v) => typeof v === "string" && SERVER_ID_RE.test(v)) },
  setMeta: { meta: req(flatMeta) },
  setAccess: { access: req(access) },
  copyInvite: {},
  shareInvite: { text: opt((v) => typeof v === "string" && charLength(v) <= MAX_SHARE_TEXT) },
  setReady: { ready: req(bool) },
  start: {},
  playAgain: {},
  kick: { pid: req(pid), ban: opt(oneOf(...KICK_BANS)), hours: opt(int(1, MAX_BAN_HOURS)) },
  report: { pid: req(pid), reason: req(oneOf(...REPORT_REASONS)) },
  block: { pid: req(pid) },
  unblock: { pid: req(pid) },
  count: { mode: opt(id) },
  serverDecide: { decision: req(oneOf("keep", "reset")), shared: opt(safeKeys) },
};
const REQ_KEYS = ["type", "protocol", "id", "op", "args"];

/** An object's own keys whose value isn't undefined (a key sent as undefined is absent). */
const presentKeys = (v: Record<string, unknown>) => Object.keys(v).filter((k) => v[k] !== undefined);
const onlyKeys = (v: Record<string, unknown>, allowed: readonly string[]) => presentKeys(v).every((k) => allowed.includes(k));

export type MpRequest = { id: string; op: MpOp; args: Record<string, unknown> };

/**
 * The shell's check of what the game posted on the port: `{id, op, args}` for a request to serve (args
 * without undefined keys, {} when left out; joinRoom's code in upper case), `{id, bad: true}` for one with a usable id but anything else
 * wrong (answer BAD_REQUEST), and undefined for anything that isn't a request or has no usable id (no answer).
 * It never throws.
 */
export function parseMpRequest(data: unknown, options: { protocol?: number } = {}): MpRequest | { id: string; bad: true } | undefined {
  try {
    if (!isPlainObject(data) || data.type !== "nf:mp:req") return undefined;
    const reqId = data.id;
    if (typeof reqId !== "string" || !REQUEST_ID_RE.test(reqId)) return undefined;
    const bad = { id: reqId, bad: true as const };
    if (data.protocol !== (options.protocol ?? PROTOCOL_VERSION) || !onlyKeys(data, REQ_KEYS)) return bad;
    const op = data.op;
    if (typeof op !== "string" || !(MP_OPS as readonly string[]).includes(op)) return bad;
    // Args left out are {}: an op that needs one is refused below.
    const raw = data.args === undefined ? {} : data.args;
    if (!isPlainObject(raw)) return bad;
    const fields = MP_ARGS[op as MpOp];
    if (!onlyKeys(raw, Object.keys(fields)) || !fieldsOk(raw, fields)) return bad;
    if (op === "kick" && raw.hours !== undefined && raw.ban === undefined) return bad;
    if (op === "serverDecide" && raw.shared !== undefined && raw.decision !== "keep") return bad;
    const args: Record<string, unknown> = {};
    for (const k of presentKeys(raw)) args[k] = raw[k];
    if (op === "joinRoom" || op === "watchRoom") args.code = normalizeRoomCode(args.code as string);
    return { id: reqId, op: op as MpOp, args };
  } catch {
    return undefined;
  }
}

/** A refusal in `nf:mp:res`: a code of the table with its retryable, and the details NimbleError carries. */
const mpError = shape({
  code: req((v) => typeof v === "string" && Object.hasOwn(ERROR_CODES, v)),
  retryable: req(bool),
  message: opt(string),
  retryAfterMs: opt(int(0)),
  allowed: opt(arrayOf(string)),
  field: opt(string),
  reason: opt(id),
});
/** The player as init and `nf:mp:player` give them (Identity). */
const mpPlayer = shape({
  id: req(pid),
  name: req((v) => typeof v === "string" && charLength(v) >= 1 && charLength(v) <= 32),
  guest: req(bool),
  signedIn: req(bool),
  isOwner: req(bool),
});

function checkMp(msg: Record<string, unknown>, type: string, direction: Direction, protocol: number, maxBytes: number): ControlVerdict {
  if (msg.protocol !== protocol) return badRequest("protocol is not the negotiated one");
  if (type === "nf:mp:req") {
    if (direction !== "up") return badRequest("nf:mp:req goes up only");
    const parsed = parseMpRequest(msg, { protocol });
    if (!parsed || "bad" in parsed) return badRequest(parsed ? `bad request for ${String(msg.op)}` : "no usable id");
    const cap = parsed.op === "serverDecide" ? Math.max(maxBytes, SERVER_DECIDE_MAX_BYTES) : maxBytes;
    if ((plainJsonBytes(parsed.args, cap) ?? Infinity) > cap) return { action: "error", code: "TOO_LARGE", detail: `args over ${cap} bytes` };
    return { action: "accept" };
  }
  if (type === "nf:mp:res") {
    if (direction !== "down") return badRequest("nf:mp:res comes down only");
    if (typeof msg.id !== "string" || !REQUEST_ID_RE.test(msg.id)) return badRequest("bad id");
    if (typeof msg.ok !== "boolean") return badRequest("ok is not a boolean");
    if (msg.ok) return msg.error === undefined ? { action: "accept" } : badRequest("an answer with ok carries no error");
    if (msg.value !== undefined) return badRequest("a refusal carries no value");
    if (!mpError(msg.error)) return badRequest("bad error");
    const error = msg.error as Record<string, unknown>;
    if (error.retryable !== ERROR_CODES[error.code as string].retryable) return badRequest("retryable differs from the error table");
    return { action: "accept" };
  }
  if (type === "nf:mp:player") {
    if (direction !== "down") return badRequest("nf:mp:player comes down only");
    return mpPlayer(msg.player) ? { action: "accept" } : badRequest("bad player");
  }
  return { action: "ignore" };
}

/** Types that belong on `window`, never on the port. */
const WINDOW_ONLY = new Set(["nf:room:hello", "nf:room:port"]);
/** Social requests that need a requestId (every one but `show`), and down messages that answer one. */
const NEEDS_REQUEST_ID = new Set([...Object.keys(UP).filter((t) => t.startsWith("nf:social:") && t !== "nf:social:show"), "nf:social:result", "nf:room:applied", "nf:room:resync"]);

export type ControlVerdict = { action: "accept" } | { action: "ignore" } | { action: "error"; code: "BAD_REQUEST" | "TOO_LARGE"; detail?: string };

function badRequest(detail: string): ControlVerdict {
  return { action: "error", code: "BAD_REQUEST", detail };
}

/** Containers a plain-JSON value may nest, the value itself being the first. */
const MAX_JSON_DEPTH = 32;
/** `nf:social:submit.meta` reaches other players in leaderboard entries, so its cap doesn't follow maxMessageBytes; it
 * is the web's and control's 1 KiB. */
const META_MAX_BYTES = 1024;
/** The codes that always say when to come back. */
const NEEDS_RETRY_AFTER = new Set(["RATE_LIMITED", "ACCOUNT_EGRESS"]);

/** The UTF-8 bytes JSON.stringify writes for a string, counting no further than `budget`. */
function jsonStringBytes(s: string, budget: number): number {
  // Every code unit takes at least one byte, so a long string is over budget without a scan.
  if (s.length + 2 > budget) return budget + 1;
  let n = 2;
  for (let i = 0; i < s.length && n <= budget; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22 || c === 0x5c) n += 2;
    else if (c < 0x20) n += c === 0x08 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d ? 2 : 6;
    else if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else if (c >= 0xd800 && c <= 0xdfff) n += 6;
    else n += 3;
  }
  return n;
}

/**
 * The UTF-8 bytes of `JSON.stringify(v)` for plain JSON (plain objects, arrays, strings, finite numbers, booleans,
 * null, at most 32 containers deep), or undefined for anything else. Counting stops past `cap` (the result is then
 * cap + 1), but the whole value is still checked, so a non-JSON value is refused whatever its size.
 * A container reached a second time (a structured clone keeps aliasing) is not JSON either, which keeps the walk
 * linear in the clone's real size: a few dozen shared containers would otherwise be a tree of 2^27 leaves.
 */
function plainJsonBytes(v: unknown, cap: number, depth = 1, seen = new Set<object>()): number | undefined {
  if (v === null) return 4;
  switch (typeof v) {
    case "boolean":
      return v ? 4 : 5;
    case "number":
      return Number.isFinite(v) ? String(v).length : undefined;
    case "string":
      return jsonStringBytes(v, cap);
    case "object":
      break;
    default:
      return undefined;
  }
  if (depth > MAX_JSON_DEPTH || seen.has(v as object)) return undefined;
  seen.add(v as object);
  let n = 2;
  const add = (x: unknown) => {
    const b = plainJsonBytes(x, n > cap ? 0 : cap - n, depth + 1, seen);
    if (b === undefined) return false;
    n = Math.min(n + b, cap + 1);
    return true;
  };
  if (Array.isArray(v)) {
    if (Object.getPrototypeOf(v) !== Array.prototype) return undefined;
    for (let i = 0; i < v.length; i++) {
      if (i > 0) n = Math.min(n + 1, cap + 1);
      if (!add(v[i])) return undefined;
    }
    return n;
  }
  if (!isPlainObject(v)) return undefined;
  let first = true;
  for (const key of Object.keys(v)) {
    n = Math.min(n + (first ? 0 : 1) + jsonStringBytes(key, n > cap ? 0 : cap - n) + 1, cap + 1);
    first = false;
    if (!add(v[key])) return undefined;
  }
  return n;
}

/**
 * A copy of an accepted control message with only the fields its type's rule names (plus `type`, `protocol` and
 * `requestId`): what a bridge forwards, so a field the rules don't know never crosses it. A down state message
 * keeps its scope's fields. An unknown type gives undefined. Only the top level is picked: nested shapes (a joined's
 * `room`, player cards, `wants`) keep what they hold, which down comes from our own host.
 */
export function pickKnownFields(msg: Record<string, unknown>, direction: Direction): Record<string, unknown> | undefined {
  const table = direction === "up" ? UP : DOWN;
  const type = msg.type;
  if (typeof type !== "string" || !Object.hasOwn(table, type)) return undefined;
  const names = Object.keys(table[type]);
  if (direction === "down" && type === "nf:room:state" && typeof msg.scope === "string" && Object.hasOwn(DOWN_STATE, msg.scope)) names.push(...Object.keys(DOWN_STATE[msg.scope]));
  if (direction === "down" && type === "nf:room:server" && typeof msg.event === "string" && Object.hasOwn(DOWN_SERVER, msg.event)) names.push(...Object.keys(DOWN_SERVER[msg.event]));
  const out: Record<string, unknown> = { type, protocol: msg.protocol };
  if (msg.requestId !== undefined) out.requestId = msg.requestId;
  for (const name of names) if (msg[name] !== undefined) out[name] = msg[name];
  return out;
}

/**
 * Validates a control message on the port: structure first (BAD_REQUEST), then an unknown type is ignored (forward
 * compatibility), then the type's fields (BAD_REQUEST), then sizes (TOO_LARGE). Unknown extra fields are ignored. It
 * never throws, whatever the game put in the message.
 */
export function validateControl(msg: unknown, options: { direction: Direction; protocol?: number; maxMessageBytes?: number }): ControlVerdict {
  try {
    return checkControl(msg, options);
  } catch {
    // Every check above is total for structured-clone values; this guards getters and proxies a caller might pass.
    return badRequest("unreadable message");
  }
}

function checkControl(msg: unknown, options: { direction: Direction; protocol?: number; maxMessageBytes?: number }): ControlVerdict {
  const protocol = options.protocol ?? PROTOCOL_VERSION;
  if (!isObject(msg)) return badRequest("not an object");
  const type = msg.type;
  if (typeof type !== "string") return badRequest("no type");
  if (type.startsWith("nf:mp:")) return checkMp(msg, type, options.direction, protocol, options.maxMessageBytes ?? LIMITS.maxMessageBytes);
  if (!type.startsWith("nf:room:") && !type.startsWith("nf:social:")) return badRequest("not an nf:room:, nf:social: or nf:mp: type");
  if (msg.protocol !== protocol) return badRequest("protocol is not the negotiated one");
  if (msg.requestId !== undefined && (typeof msg.requestId !== "string" || !REQUEST_ID_RE.test(msg.requestId))) return badRequest("bad requestId");
  if (WINDOW_ONLY.has(type)) return badRequest(`${type} belongs on window`);
  const table = options.direction === "up" ? UP : DOWN;
  if (!Object.hasOwn(table, type)) return { action: "ignore" };
  const rules = table[type];
  if (NEEDS_REQUEST_ID.has(type) && msg.requestId === undefined) return badRequest("requestId required");
  if (options.direction === "down" && type === "nf:room:match") {
    const problem = matchProblem(msg);
    if (problem) return badRequest(problem);
  }
  if (!fieldsOk(msg, rules)) return badRequest(`bad fields for ${type}`);
  if (type === "nf:room:server") {
    if (options.direction === "down" && !fieldsOk(msg, DOWN_SERVER[msg.event as string])) return badRequest(`bad fields for ${type} ${msg.event}`);
    if (options.direction === "up" && msg.shared !== undefined && msg.decision !== "keep") return badRequest("shared goes with keep only");
  }
  if (type === "nf:room:state") {
    if (options.direction === "down" && !fieldsOk(msg, DOWN_STATE[msg.scope as string])) return badRequest(`bad fields for ${type} ${msg.scope}`);
    if (options.direction === "up" && msg.scope === "mine" && (msg.hostOnly !== undefined || msg.ifRev !== undefined))
      return badRequest("hostOnly and ifRev go only with scope shared");
  }
  if (options.direction === "down" && type === "nf:room:match") {
    if ((msg.phase === "countdown") !== (msg.startsAt !== undefined)) return badRequest("startsAt goes with countdown and only there");
    if ((msg.minPlayers as number) > (msg.maxPlayers as number)) return badRequest("minPlayers over maxPlayers");
  }
  // Game JSON (send.data, state.patch, submit.meta): plain JSON is a field rule, its size comes after.
  const max = options.maxMessageBytes ?? LIMITS.maxMessageBytes;
  const json =
    options.direction !== "up"
      ? undefined
      : type === "nf:room:send" || type === "nf:room:spectatorAction"
        ? { value: msg.data, cap: max, what: "data" }
        : type === "nf:room:state"
          ? { value: msg.patch, cap: max, what: "patch" }
          : type === "nf:room:server" && msg.shared !== undefined
            ? { value: msg.shared, cap: Math.max(max, SERVER_DECIDE_MAX_BYTES), what: "shared" }
          : type === "nf:social:submit" && msg.meta !== undefined
            ? { value: msg.meta, cap: META_MAX_BYTES, what: "meta" }
            : undefined;
  const jsonSize = json && plainJsonBytes(json.value, json.cap);
  if (json && jsonSize === undefined) return badRequest(`${json.what} is not plain JSON`);
  if (type === "nf:room:error") {
    const code = msg.code as string;
    if (msg.retryable !== ERROR_CODES[code].retryable) return badRequest("retryable differs from the error table");
    if (NEEDS_RETRY_AFTER.has(code) && msg.retryAfterMs === undefined) return badRequest(`${code} needs retryAfterMs`);
  }
  if (options.direction === "up") {
    if (json && (jsonSize as number) > json.cap) return { action: "error", code: "TOO_LARGE", detail: `${json.what} over ${json.cap} bytes` };
    if (type === "nf:social:ghost:save" && (msg.size as number) > LIMITS.ghostMaxBytes) return { action: "error", code: "TOO_LARGE", detail: "ghost over 64 KiB" };
    if (type === "nf:social:snapshot:publish" && (msg.size as number) > LIMITS.snapshotMaxBytes) return { action: "error", code: "TOO_LARGE", detail: "snapshot over 256 KiB" };
    if (type === "nf:social:chunk" && (msg.bytes as ArrayBuffer).byteLength > LIMITS.socialChunkBytes) return { action: "error", code: "TOO_LARGE", detail: "chunk over 16 KiB" };
  }
  return { action: "accept" };
}

/** What is wrong with a down match's `watching` or `results`, naming the field, or undefined. */
function matchProblem(msg: Record<string, unknown>): string | undefined {
  if (msg.watching !== undefined && !spectatorCount(msg.watching)) return `watching is not 0 to ${SPECTATOR_ACTIONS.maxSpectators}`;
  const results = msg.results;
  if (results === undefined) return undefined;
  if (msg.phase !== "over") return "results go with over and only there";
  if (!Array.isArray(results) || results.length === 0 || results.length > MAX_RESULTS) return `results is not 1 to ${MAX_RESULTS} entries`;
  if (!results.every(matchResult)) return "bad results entry";
  const pids = new Set<unknown>();
  const teamRanks = new Map<unknown, unknown>();
  for (const r of results as Record<string, unknown>[]) {
    if (pids.has(r.pid)) return "results name a pid twice";
    pids.add(r.pid);
    if ((r.team === undefined) !== ((results[0] as Record<string, unknown>).team === undefined)) return "results have team on some entries only";
    if (r.team === undefined) continue;
    if (teamRanks.has(r.team) && teamRanks.get(r.team) !== r.rank) return "results give teammates different ranks";
    teamRanks.set(r.team, r.rank);
  }
  return undefined;
}

export type ErrorMessage = {
  type: "nf:room:error";
  protocol: number;
  code: string;
  retryable: boolean;
  retryAfterMs?: number;
  requestId?: string;
  message?: string;
};

export function errorMessage(code: string, options: { requestId?: string; retryAfterMs?: number; message?: string } = {}): ErrorMessage {
  if (!Object.hasOwn(ERROR_CODES, code)) throw new RangeError(`unknown error code ${code}`);
  if (NEEDS_RETRY_AFTER.has(code) && options.retryAfterMs === undefined) throw new RangeError(`a ${code} error message must carry retryAfterMs`);
  const msg: ErrorMessage = { type: "nf:room:error", protocol: PROTOCOL_VERSION, code, retryable: ERROR_CODES[code].retryable };
  if (options.retryAfterMs !== undefined) msg.retryAfterMs = options.retryAfterMs;
  if (options.requestId !== undefined) msg.requestId = options.requestId;
  if (options.message !== undefined) msg.message = options.message;
  return msg;
}

/** Splits a ghost (≤ 64 KiB) or snapshot (≤ 256 KiB) into ≤ 16 KiB chunks for `nf:social:chunk`. */
export function chunkSocialPayload(kind: "ghost" | "snapshot", bytes: Uint8Array): { ok: true; chunks: Uint8Array[] } | Refusal<"BAD_REQUEST" | "TOO_LARGE"> {
  const cap = kind === "ghost" ? LIMITS.ghostMaxBytes : kind === "snapshot" ? LIMITS.snapshotMaxBytes : 0;
  if (cap === 0 || bytes.length === 0) return { ok: false, code: "BAD_REQUEST", detail: cap === 0 ? "unknown kind" : "empty payload" };
  if (bytes.length > cap) return { ok: false, code: "TOO_LARGE", detail: `${kind} over its cap` };
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += LIMITS.socialChunkBytes) chunks.push(bytes.slice(at, at + LIMITS.socialChunkBytes));
  return { ok: true, chunks };
}
