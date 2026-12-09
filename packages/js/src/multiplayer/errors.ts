// NimbleError: codes, uppercase, the same in both SDKs and on the wire, with SDK 2.0's.
import { ERROR_CODES } from "../protocol/constants.ts";

export class NimbleError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  /** What is allowed instead (UNSUPPORTED, an upload's refusal), when the answer says. */
  readonly allowed?: string[];
  /** The field that was refused (BAD_META), when the answer says. */
  readonly field?: string;
  /** Why, in a word (NOT_ALLOWED's `one-open-room`, SERVER_ASLEEP_RETRY's `waking`), when the answer says. */
  readonly reason?: string;

  constructor(code: string, options: { retryAfterMs?: number; message?: string; allowed?: string[]; field?: string; reason?: string } = {}) {
    super(options.message ?? code);
    this.name = "NimbleError";
    this.code = code;
    this.retryable = Object.hasOwn(ERROR_CODES, code) ? ERROR_CODES[code].retryable : false;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
    if (options.allowed !== undefined) this.allowed = [...options.allowed];
    if (options.field !== undefined) this.field = options.field;
    if (options.reason !== undefined) this.reason = options.reason;
  }
}
