// Data frames, acks, and the room-socket wire layer: batches, text messages, the upgrade's
// subprotocols and close codes. Every integer is little-endian.
import { CLOSE_CODES, LIMITS, SUPPORTED_PROTOCOLS } from "./constants.ts";
import { isObject, utf8Length } from "./util.ts";

export type Direction = "up" | "down";

export type Frame = {
  kind: number;
  reliable: boolean;
  latestWins: boolean;
  compressed: boolean;
  /** Down kinds 2 and 4 only: the payload is JSON body (flag bit 3). decodeFrame always sets it. */
  json?: boolean;
  channel: number;
  seq: number;
  /** Down frames only: the sender's slot, 0xFFFF for the server. */
  from?: number;
  payload: Uint8Array;
};

export type Refusal<C extends string = string> = { ok: false; code: C; detail?: string };

export const FRAME_KIND = { input: 1, message: 2, statePatch: 3, snapshot: 4, ack: 5 } as const;
export const SERVER_SLOT = 0xffff;

const FLAG_RELIABLE = 1;
const FLAG_LATEST_WINS = 2;
const FLAG_COMPRESSED = 4;
const FLAG_JSON = 8;

function bad(detail: string): Refusal<"BAD_REQUEST"> {
  return { ok: false, code: "BAD_REQUEST", detail };
}

function tooLarge(detail: string): Refusal<"TOO_LARGE"> {
  return { ok: false, code: "TOO_LARGE", detail };
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function decodeFrame(
  bytes: Uint8Array,
  options: { direction: Direction; maxMessageBytes?: number },
): { ok: true; frame: Frame } | Refusal<"BAD_REQUEST" | "TOO_LARGE"> {
  const down = options.direction === "down";
  const headerBytes = down ? 10 : 8;
  if (bytes.length < headerBytes) return bad("shorter than the header");
  const dv = view(bytes);
  const kind = bytes[0];
  const flags = bytes[1];
  const channel = dv.getUint16(2, true);
  const seq = dv.getUint32(4, true);
  if (kind < 1 || kind > 5) return bad("unknown kind");
  if (flags & ~(FLAG_RELIABLE | FLAG_LATEST_WINS | FLAG_COMPRESSED | (down ? FLAG_JSON : 0))) return bad("unknown flag bit");
  const json = (flags & FLAG_JSON) !== 0;
  if (json && kind !== FRAME_KIND.message && kind !== FRAME_KIND.snapshot) return bad("only down kinds 2 and 4 carry JSON");
  const reliable = (flags & FLAG_RELIABLE) !== 0;
  const latestWins = (flags & FLAG_LATEST_WINS) !== 0;
  if (reliable && latestWins) return bad("reliable and latest-wins together");
  if (reliable && seq === 0) return bad("reliable frames start at seq 1");
  if (!reliable && seq !== 0) return bad("unreliable frames carry seq 0");
  if (!down && kind === FRAME_KIND.snapshot) return bad("snapshots only travel down");
  if (!down && kind !== FRAME_KIND.ack && channel === 0) return bad("channel 0 is reserved");
  if (kind === FRAME_KIND.ack && channel !== 0) return bad("acks travel on channel 0");
  if (bytes.length > LIMITS.roomFrameCapBytes) return tooLarge("over the 64 KiB frame cap");
  const payloadLength = bytes.length - headerBytes;
  if (!down && payloadLength > (options.maxMessageBytes ?? LIMITS.maxMessageBytes)) return tooLarge("over maxMessageBytes");
  const frame: Frame = {
    kind,
    reliable,
    latestWins,
    compressed: (flags & FLAG_COMPRESSED) !== 0,
    json,
    channel,
    seq,
    payload: bytes.subarray(headerBytes),
  };
  if (down) frame.from = dv.getUint16(8, true);
  return { ok: true, frame };
}

/** Encodes a frame; throws where decodeFrame would refuse it. */
export function encodeFrame(frame: Frame, options: { direction: Direction; maxMessageBytes?: number }): Uint8Array {
  const down = options.direction === "down";
  const headerBytes = down ? 10 : 8;
  const { kind, channel, seq, payload } = frame;
  if (!Number.isInteger(kind) || kind < 0 || kind > 0xff) throw new RangeError("frame kind is not a byte");
  if (!Number.isInteger(channel) || channel < 0 || channel > 0xffff) throw new RangeError("channel is not a u16");
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xffffffff) throw new RangeError("seq is not a u32");
  if (!(payload instanceof Uint8Array)) throw new TypeError("payload is not a Uint8Array");
  const from = frame.from;
  if (down && (from === undefined || !Number.isInteger(from) || from < 0 || from > 0xffff)) throw new RangeError("down frames need from (u16)");
  const out = new Uint8Array(headerBytes + payload.length);
  const dv = view(out);
  out[0] = kind;
  out[1] = (frame.reliable ? FLAG_RELIABLE : 0) | (frame.latestWins ? FLAG_LATEST_WINS : 0) | (frame.compressed ? FLAG_COMPRESSED : 0) | (frame.json ? FLAG_JSON : 0);
  dv.setUint16(2, channel, true);
  dv.setUint32(4, seq, true);
  if (down) dv.setUint16(8, from!, true);
  out.set(payload, headerBytes);
  const check = decodeFrame(out, options);
  if (!check.ok) throw new RangeError(`invalid frame: ${check.code} (${check.detail})`);
  return out;
}

export type Ack = { channel: number; upToSeq: number };

/** An ack payload (kind 5): `[channel u16][upToSeq u32]` entries, channels ascending and ≥ 1. */
export function encodeAcks(acks: Ack[]): Uint8Array {
  if (acks.length === 0) throw new RangeError("no acks");
  const out = new Uint8Array(acks.length * 6);
  const dv = view(out);
  let previous = 0;
  acks.forEach(({ channel, upToSeq }, i) => {
    if (!Number.isInteger(channel) || channel <= previous || channel > 0xffff) throw new RangeError("ack channels are ascending u16s ≥ 1");
    if (!Number.isInteger(upToSeq) || upToSeq < 0 || upToSeq > 0xffffffff) throw new RangeError("upToSeq is not a u32");
    dv.setUint16(i * 6, channel, true);
    dv.setUint32(i * 6 + 2, upToSeq, true);
    previous = channel;
  });
  return out;
}

export function decodeAcks(bytes: Uint8Array): { ok: true; acks: Ack[] } | Refusal<"BAD_REQUEST"> {
  if (bytes.length === 0 || bytes.length % 6 !== 0) return bad("ack payload is not whole entries");
  const dv = view(bytes);
  const acks: Ack[] = [];
  let previous = 0;
  for (let at = 0; at < bytes.length; at += 6) {
    const channel = dv.getUint16(at, true);
    if (channel <= previous) return bad(channel === 0 ? "channel 0" : "channels not ascending");
    acks.push({ channel, upToSeq: dv.getUint32(at + 2, true) });
    previous = channel;
  }
  return { ok: true, acks };
}

/**
 * A binary room-socket message: records of `[length u32][frame]`, at most `cap` bytes in all. Frames fill messages
 * greedily in order; a record that alone is over the cap is TOO_LARGE.
 */
export function encodeBatch(frames: Uint8Array[], options?: { cap?: number }): { ok: true; messages: Uint8Array[] } | Refusal<"TOO_LARGE"> {
  const cap = options?.cap ?? LIMITS.roomFrameCapBytes;
  const groups: Uint8Array[][] = [];
  let current: Uint8Array[] = [];
  let size = 0;
  for (const f of frames) {
    const record = 4 + f.length;
    if (record > cap) return tooLarge("one frame is over the cap");
    if (size + record > cap) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(f);
    size += record;
  }
  if (current.length) groups.push(current);
  const messages = groups.map((group) => {
    const out = new Uint8Array(group.reduce((n, f) => n + 4 + f.length, 0));
    const dv = view(out);
    let at = 0;
    for (const f of group) {
      dv.setUint32(at, f.length, true);
      out.set(f, at + 4);
      at += 4 + f.length;
    }
    return out;
  });
  return { ok: true, messages };
}

/** Splits a binary room-socket message into its frames (unparsed). Over the cap is refused before parsing. */
export function decodeBatch(message: Uint8Array, options?: { cap?: number }): { ok: true; frames: Uint8Array[] } | Refusal<"BAD_REQUEST" | "TOO_LARGE"> {
  const cap = options?.cap ?? LIMITS.roomFrameCapBytes;
  if (message.length > cap) return tooLarge("message over the cap");
  if (message.length === 0) return bad("empty message");
  const dv = view(message);
  const frames: Uint8Array[] = [];
  let at = 0;
  while (at < message.length) {
    if (at + 4 > message.length) return bad("truncated length");
    const length = dv.getUint32(at, true);
    if (length === 0) return bad("zero-length record");
    if (at + 4 + length > message.length) return bad("truncated record");
    frames.push(message.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  return { ok: true, frames };
}

/** A text room-socket message: one control message, a JSON object of at most `cap` UTF-8 bytes. */
export function decodeText(text: string, options?: { cap?: number }): { ok: true; msg: Record<string, unknown> } | Refusal<"BAD_REQUEST" | "TOO_LARGE"> {
  const cap = options?.cap ?? LIMITS.roomFrameCapBytes;
  // Each UTF-16 unit is at most 3 UTF-8 bytes, so short texts skip the count.
  if (text.length * 3 > cap && utf8Length(text) > cap) return tooLarge("text message over the cap");
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return bad("not JSON");
  }
  if (!isObject(msg)) return bad("not a JSON object");
  return { ok: true, msg };
}

const OFFER_RE = /^nf-mp-v([1-9][0-9]{0,8})$/;

/**
 * The room socket's upgrade: the ticket travels as a Sec-WebSocket-Protocol entry next to `nf-mp-v<N>` offers, never
 * in the URL. The server answers with `subprotocol` and never echoes the ticket.
 */
export function parseUpgrade(
  request: { url: string; protocols: string[] | string },
  options?: { supported?: number[] },
):
  | { ok: true; protocol: number; subprotocol: string; ticket: string }
  | Refusal<"ticket_in_query" | "no_ticket" | "BAD_REQUEST" | "UNSUPPORTED_PROTOCOL"> {
  const supported = options?.supported ?? SUPPORTED_PROTOCOLS;
  if (request.url.includes("?")) return { ok: false, code: "ticket_in_query" };
  const entries = (typeof request.protocols === "string" ? request.protocols.split(",") : request.protocols).map((p) => p.trim()).filter((p) => p !== "");
  const offers: number[] = [];
  const tickets: string[] = [];
  for (const entry of entries) {
    const m = OFFER_RE.exec(entry);
    if (m) offers.push(Number(m[1]));
    else tickets.push(entry);
  }
  if (tickets.length === 0) return { ok: false, code: "no_ticket" };
  if (tickets.length > 1) return bad("more than one ticket");
  const common = offers.filter((p) => supported.includes(p));
  if (common.length === 0) return { ok: false, code: "UNSUPPORTED_PROTOCOL" };
  const protocol = Math.max(...common);
  return { ok: true, protocol, subprotocol: `nf-mp-v${protocol}`, ticket: tickets[0] };
}

/** What a client does after a close; any code not in the table is `unknown` and doesn't reconnect. */
export function closeReason(code: number): { reason: string; reconnect: boolean; backoff: boolean } {
  const known = Number.isInteger(code) && Object.hasOwn(CLOSE_CODES, code) ? CLOSE_CODES[code] : undefined;
  return known ? { ...known } : { reason: "unknown", reconnect: false, backoff: false };
}
