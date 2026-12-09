// Protocol constants: versions, limits (TEST 0.3), error codes and architecture ids.

export const PROTOCOL_VERSION = 1;
/** Protocols N and N−1; there is no protocol 0. */
export const SUPPORTED_PROTOCOLS: number[] = [PROTOCOL_VERSION];

/** "KB" in (ghosts 64 KB, snapshots 256 KB) is KiB. */
export const LIMITS = {
  roomFrameCapBytes: 65536,
  maxMessageBytes: 16384,
  socialChunkBytes: 16384,
  ghostMaxBytes: 65536,
  snapshotMaxBytes: 262144,
  maxMessagesPerSecond: 60,
  maxInputHz: 60,
  backpressureUnreliableBytes: 65536,
  backpressureReliableBytes: 262144,
  outboundQueueBytes: 262144,
  heartbeatIntervalMs: 20000,
  pongDeadlineMs: 10000,
  reconnectMinMs: 250,
  reconnectMaxMs: 10000,
  seatHeldMs: 120000,
  ticketLifetimeS: 60,
  clockSkewS: 5,
  reservationGraceS: 5,
  maxReservationsPerPrincipal: 3,
  paletteSize: 12,
  requestTimeoutMs: 10000,
} as const;

/** spectator actions: what one action's data may hold (bytes of its JSON), how often one spectator may act,
 *  and the most spectators an action mode may have. */
export const SPECTATOR_ACTIONS = { maxBytes: 256, intervalMs: 5000, maxSpectators: 120 } as const;

/** The wire codes, also NimbleError.Code in both SDKs, plus ACCOUNT_EGRESS (the site's 429) and SDK 2.0's codes for
 * the request channel. */
export const ERROR_CODES: Record<string, { retryable: boolean }> = {
  UNSUPPORTED_PROTOCOL: { retryable: false },
  BAD_REQUEST: { retryable: false },
  NOT_IN_ROOM: { retryable: false },
  TOO_LARGE: { retryable: false },
  RATE_LIMITED: { retryable: true },
  BACKPRESSURE: { retryable: true },
  HOST_ONLY: { retryable: false },
  ROOM_NOT_FOUND: { retryable: false },
  ROOM_FULL: { retryable: false },
  ROOM_STARTED: { retryable: false },
  VERSION_MISMATCH: { retryable: false },
  MODE_UNKNOWN: { retryable: false },
  SIGN_IN_REQUIRED: { retryable: false },
  NOT_ALLOWED: { retryable: false },
  MULTIPLAYER_OFF: { retryable: false },
  GAME_BUDGET: { retryable: false },
  NO_REGION: { retryable: true },
  NETWORK: { retryable: true },
  SERVER_ERROR: { retryable: true },
  SCRIPT_ERROR: { retryable: false },
  KICKED: { retryable: false },
  TIMEOUT: { retryable: true },
  ACCOUNT_EGRESS: { retryable: true },
  /** A room's meta was refused; the answer names the `field`. */
  BAD_META: { retryable: false },
  /** A server is waking or updating; come back after `retryAfterMs`. */
  SERVER_ASLEEP_RETRY: { retryable: true },
  /** A seating op is already pending for this player. */
  ALREADY_IN_ROOM: { retryable: false },
  /** Not served here; the answer lists what is (`allowed`). */
  UNSUPPORTED: { retryable: false },
  /** A server write would take its saved state past its cap (ordinary rooms keep TOO_LARGE). */
  STATE_FULL: { retryable: false },
};

/** architecture ids; the L/T labels and `LS` are retired. */
export const ARCHITECTURES = ["none", "social", "turns-async", "turns-live", "sync", "script", "lockstep", "world", "unity-server"] as const;
/** The architectures that run a room (a mode needs one of these). */
export const ROOM_ARCHITECTURES = ["turns-async", "turns-live", "sync", "script", "lockstep", "world", "unity-server"] as const;

/**
 * Room-socket close codes. 1012 is the service restarting: reconnect with a fresh ticket. 1013 asks
 * clients to slow down, so its first reconnect waits reconnectMaxMs (jittered) instead of reconnectMinMs.
 */
export const CLOSE_CODES: Record<number, { reason: string; reconnect: boolean; backoff: boolean }> = {
  1000: { reason: "normal", reconnect: false, backoff: false },
  1001: { reason: "going_away", reconnect: true, backoff: false },
  1005: { reason: "no_status", reconnect: true, backoff: false },
  1006: { reason: "abnormal", reconnect: true, backoff: false },
  1009: { reason: "too_large", reconnect: false, backoff: false },
  1011: { reason: "server_error", reconnect: true, backoff: false },
  1012: { reason: "service_restart", reconnect: true, backoff: false },
  1013: { reason: "try_again_later", reconnect: true, backoff: true },
  4000: { reason: "room_closed", reconnect: false, backoff: false },
  4001: { reason: "ticket_refused", reconnect: false, backoff: false },
  4003: { reason: "kicked", reconnect: false, backoff: false },
  4008: { reason: "slow_reader", reconnect: true, backoff: false },
  4009: { reason: "superseded", reconnect: false, backoff: false },
};
