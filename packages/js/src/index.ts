// @nimblefox/sdk: everything a game on Nimble Fox can use, from one import.
//
//   import { mp, room, player, saves, leaderboards, store, loaded } from "@nimblefox/sdk";
//
// Each part is also its own entry (@nimblefox/sdk/multiplayer, /player, /leaderboards, /store), and every part works
// outside Nimble Fox too: on a plain local page calls either run locally or say the service isn't available, so the
// game stays playable anywhere.

export {
  createMovementModel,
  createNimble,
  decodeAcks,
  decodeBatch,
  decodeFrame,
  decodeText,
  decodeValue,
  encodeAcks,
  encodeBatch,
  encodeFrame,
  encodeValue,
  chunkSocialPayload,
  closeReason,
  ERROR_CODES,
  Interpolator,
  LIMITS,
  LOCKSTEP_DEFAULTS,
  LockstepSession,
  lockstep,
  MOVEMENT_MODELS,
  mp,
  net,
  NetPredictor,
  NFixed,
  NimbleError,
  parseSchema,
  PROTOCOL_VERSION,
  pump,
  room,
  SDK_VERSION,
  social,
  SUPPORTED_PROTOCOLS,
  time,
  TimeSync,
  validateControl,
} from "./multiplayer/nimble-multiplayer.ts";
export type {
  ChatMessage,
  ConnectionState,
  KickOptions,
  LeftPlayer,
  LobbyStatus,
  MatchEvent,
  MatchResult,
  MpEvents,
  MpHost,
  MpLaunch,
  MpMode,
  MpPlayer,
  MpRoom,
  MpSession,
  MpUnavailableReason,
  Nimble,
  NimbleOptions,
  Player as RoomPlayer,
  PlayerStatus,
  Readiness,
  ReportReason,
  RoomAccess,
  RoomEvent,
  RoomEvents,
  RoomInfo,
  RoomMeta,
  RoomServer,
  RoomSummary,
  ServerMigration,
  ServerSummary,
  Snapshot,
  SoloEvent,
  Standing,
} from "./multiplayer/nimble-multiplayer.ts";
export { achievements, data, NimblePlayerError, player, saves } from "./player.js";
export type { Achievement, AchievementResult, DataWrite, Player, SaveStatus } from "./player.js";
export { LeaderboardError, leaderboards } from "./leaderboards.ts";
export type { Leaderboard, LeaderboardEntry, LeaderboardScope, SubmitResult } from "./leaderboards.ts";
export { store } from "./store.ts";
export type { Price, Product, ProductType, Purchase, Store, StoreError, StoreErrorCode } from "./store.ts";
export { isFramed, loaded } from "./loaded.ts";
