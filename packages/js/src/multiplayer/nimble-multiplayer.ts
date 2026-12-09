// The JS SDK for HTML5 games (SDK 2.0): `import { mp, room, … } from
// "./nimble-multiplayer.js"`.
// The game ships the built bundle in its own files (`build.ts --out`), never from a CDN.
import { createNimble, type Nimble } from "./nimble.ts";

// The protocol pieces a game may use, re-exported as they are; nothing of tickets, seats or manifests.
export { ERROR_CODES, LIMITS, PROTOCOL_VERSION, SPECTATOR_ACTIONS, SUPPORTED_PROTOCOLS } from "../protocol/constants.ts";
export { chunkSocialPayload, validateControl } from "../protocol/control.ts";
export { closeReason, decodeAcks, decodeBatch, decodeFrame, decodeText, encodeAcks, encodeBatch, encodeFrame } from "../protocol/frames.ts";
export { NFixed } from "../protocol/nfixed.ts";
export { decodeValue, encodeValue, parseSchema } from "../protocol/schema.ts";
export { MOVEMENT_MODELS } from "../protocol/twins.ts";

export { NimbleError } from "./errors.ts";
export { Interpolator } from "./interp.ts";
export { LOCKSTEP_DEFAULTS, LockstepSession } from "./lockstep.ts";
export { createNimble, SDK_VERSION } from "./nimble.ts";
export type {
  ChatMessage, ConnectionState, KickOptions, LeftPlayer, LobbyStatus, MatchEvent, MatchResult, MpEvents, MpHost, MpLaunch, MpMode, MpPlayer, MpRoom, MpSession,
  MpUnavailableReason, Nimble, NimbleOptions, Player, PlayerStatus, Readiness, ReportReason, RoomAccess, RoomEvent, RoomEvents, RoomInfo, RoomMeta, RoomSummary,
  RoomServer, ServerMigration, ServerSummary, Snapshot, SoloEvent, SpectatorAction, Standing,
} from "./nimble.ts";
export { createMovementModel, NetPredictor } from "./predictor.ts";
export { TimeSync } from "./time.ts";

// One default instance over globalThis, performance.now() and the global timers. Creating it does nothing until a
// call needs it: no listener, timer, message or socket.
// Typed by Nimble's names, so the pack's typings (build-types.ts) can name them.
const nimble = createNimble();
export const room: Nimble["room"] = nimble.room;
export const mp: Nimble["mp"] = nimble.mp;
export const time: Nimble["time"] = nimble.time;
export const net: Nimble["net"] = nimble.net;
export const social: Nimble["social"] = nimble.social;
export const lockstep: Nimble["lockstep"] = nimble.lockstep;
export const pump: Nimble["pump"] = nimble.pump;
