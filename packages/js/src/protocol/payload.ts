// Level-2 payloads: inputs (kind 1), events (kind 2), full and delta snapshots (kinds 4 and 3)
// with partial values and diffs, and raw-DEFLATE compressed payloads, shared by the room hosts and the SDKs
// JSON bodies for a room without a schema and an event its schema doesn't declare. All integers little-endian.
// Contract:, "JSON bodies". Nothing here imports `node:` (the browser
// SDK carries it); decoders never throw.
import { decodeAcks, type Frame } from "./frames.ts";
import { inflatePayload } from "./inflate.ts";
import { Invalid, read, Reader, sortedFields, valid, write, writeValidLeaf, Writer, type Schema, type SchemaFields, type SchemaNode } from "./schema.ts";
import { ID_RE, isPlainObject, PROTO_KEYS } from "./util.ts";

const U32 = 0xffffffff;
const HEADER_BYTES = 24;

export type SnapshotValue = { tick: number; ackSeq: number; serverTimeMs: number; state: unknown; private?: unknown };
/** A snapshot the client decoded and acked, which a delta names by its tick. */
export type Baseline = { tick: number; state: unknown; private?: unknown };
export type PayloadRefusal = { ok: false; code: "BAD_REQUEST" | "missing_baseline" | "TOO_LARGE"; detail?: string };

const refuse = (detail: string): PayloadRefusal => ({ ok: false, code: "BAD_REQUEST", detail });
const isU32 = (v: unknown, min = 0): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= U32;
const block = (schema: Schema, name: "inputs" | "state" | "private"): { object: SchemaFields } => ({ object: schema[name] ?? {} });
const isContainer = (node: SchemaNode) => typeof node !== "string";
const has = (o: unknown, k: string) => Object.hasOwn(o as object, k);
const fieldNames = (node: { object: SchemaFields }) => sortedFields(node.object);
const hasPrivateBlock = (schema: Schema) => Object.keys(schema.private ?? {}).length > 0;
const hasPrivate = (snap: { private?: unknown }) => Object.hasOwn(snap, "private") && snap.private !== undefined;

function bytesOf(fill: (w: Writer) => void): Uint8Array {
  const w = new Writer();
  fill(w);
  return w.bytes;
}

/**
 * Whether `a` and `b` encode the same as partial values of `node`, written one after the other into a shared scratch
 * writer (no allocation per subtree). Not re-entrant, and writePart never calls it. A scratch writer grown
 * past SCRATCH_KEEP (a large private block) is replaced after use, so the module never holds its peak.
 */
const SCRATCH_KEEP = 64 * 1024;
let scratch = new Writer();
function samePart(schema: Schema, node: SchemaNode, a: unknown, b: unknown): boolean {
  const start = scratch.length;
  try {
    writePart(schema, node, a, scratch);
    const mid = scratch.length;
    writePart(schema, node, b, scratch);
    if (scratch.length - mid !== mid - start) return false;
    const buf = scratch.buf;
    for (let i = start; i < mid; i++) if (buf[i] !== buf[i - start + mid]) return false;
    return true;
  } finally {
    scratch.length = start;
    if (start === 0 && scratch.buf.length > SCRATCH_KEEP) scratch = new Writer();
  }
}

/** A whole value (every object field present), as encodeValue writes it. */
function writeWhole(schema: Schema, node: SchemaNode, v: unknown, w: Writer): void {
  if (!valid(schema, node, v)) throw new TypeError("value doesn't match the schema");
  write(schema, node, v, w);
}

/** A value of an object node holds declared fields only. */
function checkObject(node: { object: SchemaFields }, v: unknown): asserts v is Record<string, unknown> {
  if (!isPlainObject(v)) throw new TypeError("an object value");
  for (const k of Object.keys(v)) if (!has(node.object, k)) throw new TypeError(`undeclared field ${k}`);
}

function checkArray(node: { array: SchemaNode; max: number }, v: unknown): asserts v is unknown[] {
  if (!Array.isArray(v) || v.length > node.max) throw new TypeError("array value");
}

function checkMap(node: { map: SchemaNode; max: number }, v: unknown): asserts v is Record<string, unknown> {
  if (!isPlainObject(v)) throw new TypeError("a map value is an object");
  const keys = Object.keys(v);
  if (keys.length > node.max) throw new TypeError("map over its max");
  for (const k of keys) if (!ID_RE.test(k) || PROTO_KEYS.includes(k)) throw new TypeError(`bad map key ${k}`);
}

// ---------- partial values: every object starts with a presence bitmap of its fields in name order ----------

function readBitmap(r: Reader, n: number): boolean[] {
  const b = r.take(Math.ceil(n / 8));
  if (n % 8 && b[b.length - 1] >> n % 8) throw new Invalid("bitmap bits past the last field");
  return Array.from({ length: n }, (_, i) => ((b[i >> 3] >> (i & 7)) & 1) === 1);
}

function writePart(schema: Schema, node: SchemaNode, v: unknown, w: Writer): void {
  if (typeof node === "string") return writeValidLeaf(schema, node, v, w);
  if ("array" in node) {
    checkArray(node, v);
    w.varuint(v.length);
    for (const x of v) writePart(schema, node.array, x, w);
    return;
  }
  if ("map" in node) {
    checkMap(node, v);
    const keys = Object.keys(v).sort();
    w.varuint(keys.length);
    for (const k of keys) {
      write(schema, "id", k, w);
      writePart(schema, node.map, v[k], w);
    }
    return;
  }
  const names = fieldNames(node);
  if (!isPlainObject(v)) throw new TypeError("an object value");
  for (const k in v) if (has(v, k) && !has(node.object, k)) throw new TypeError(`undeclared field ${k}`);
  // the presence bitmap, then the present fields in name order (no allocation per object)
  for (let i = 0; i < names.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8 && i + j < names.length; j++) if (has(v, names[i + j])) byte |= 1 << j;
    w.u8(byte);
  }
  for (const k of names) if (has(v, k)) writePart(schema, node.object[k], v[k], w);
}

function readMapEntries(schema: Schema, r: Reader, n: number, value: () => unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let previous: string | undefined;
  for (let i = 0; i < n; i++) {
    const k = readKey(schema, r);
    if (previous !== undefined && !(previous < k)) throw new Invalid("map key order");
    previous = k;
    out[k] = value();
  }
  return out;
}

function readKey(schema: Schema, r: Reader): string {
  const k = read(schema, "id", r) as string;
  if (PROTO_KEYS.includes(k)) throw new Invalid("prototype key");
  return k;
}

function readPart(schema: Schema, node: SchemaNode, r: Reader): unknown {
  if (typeof node === "string") return read(schema, node, r);
  if ("array" in node) {
    const n = r.count(node.max);
    const out: unknown[] = [];
    for (let i = 0; i < n; i++) out.push(readPart(schema, node.array, r));
    return out;
  }
  if ("map" in node) return readMapEntries(schema, r, r.count(node.max), () => readPart(schema, node.map, r));
  const names = fieldNames(node);
  const bits = readBitmap(r, names.length);
  const out: Record<string, unknown> = {};
  names.forEach((k, i) => {
    if (bits[i]) out[k] = readPart(schema, node.object[k], r);
  });
  return out;
}

// ---------- diffs: a delta's state and private, minimal and checked against the bytes left ----------

/** Writes a varuint `count` at `at`, where 5 bytes were reserved, closing the gap before what follows. */
function countAt(w: Writer, at: number, count: number): void {
  const n = count < 0x80 ? 1 : bytesOf((x) => x.varuint(count)).length;
  w.buf.copyWithin(at + n, at + 5, w.length);
  w.length -= 5 - n;
  const end = w.length;
  w.length = at;
  w.varuint(count);
  w.length = end;
}

function reserve(w: Writer, n: number): number {
  const at = w.length;
  w.room(n);
  w.length += n;
  return at;
}

function bitmapAt(w: Writer, at: number, bits: boolean[]): void {
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8 && i + j < bits.length; j++) if (bits[i + j]) byte |= 1 << j;
    w.buf[at + (i >> 3)] = byte;
  }
}

/**
 * Writes the diff of `next` against `base` and says whether anything changed. A container that both hold is diffed in
 * place and taken back when nothing changed, which, the encodings being prefix-free, is exactly when its partial
 * encodings are the same (each subtree is encoded once, not once per level). The base's container is checked
 * as `next`'s is (a removed map key is written as an id, so an invalid base would make every later
 * delta undecodable); its leaves are checked where samePart compares them.
 */
function writeDiff(schema: Schema, node: SchemaNode, base: any, next: any, w: Writer): boolean {
  if (typeof node === "string") throw new TypeError("leaves are never diffed");
  if ("object" in node) {
    const names = fieldNames(node);
    checkObject(node, base);
    checkObject(node, next);
    const changed: boolean[] = [];
    const present: boolean[] = [];
    const size = Math.ceil(names.length / 8);
    const at = reserve(w, 2 * size);
    let any = false;
    for (const k of names) {
      const f = node.object[k];
      const inNext = has(next, k);
      const inBase = has(base, k);
      present.push(inNext);
      let differs = inBase !== inNext;
      if (inNext && inBase && isContainer(f)) {
        const mark = w.length;
        differs = writeDiff(schema, f, base[k], next[k], w);
        if (!differs) w.length = mark;
      } else if (inNext) {
        differs ||= !samePart(schema, f, base[k], next[k]);
        if (differs) writePart(schema, f, next[k], w);
      }
      changed.push(differs);
      any ||= differs;
    }
    bitmapAt(w, at, changed);
    bitmapAt(w, at + size, present);
    return any;
  }
  if ("array" in node) {
    checkArray(node, base);
    checkArray(node, next);
    w.varuint(next.length);
    const at = reserve(w, 5);
    let entries = 0;
    let previous = -1;
    next.forEach((x, j) => {
      const mark = w.length;
      w.varuint(j - previous - 1);
      if (j < base.length) {
        if (isContainer(node.array)) {
          if (!writeDiff(schema, node.array, base[j], x, w)) return void (w.length = mark);
        } else if (samePart(schema, node.array, base[j], x)) return void (w.length = mark);
        else writePart(schema, node.array, x, w);
      } else writePart(schema, node.array, x, w);
      previous = j;
      entries++;
    });
    countAt(w, at, entries);
    return entries > 0 || next.length !== base.length;
  }
  checkMap(node, base);
  checkMap(node, next);
  const removed = Object.keys(base)
    .filter((k) => !has(next, k))
    .sort();
  w.varuint(removed.length);
  for (const k of removed) write(schema, "id", k, w);
  const at = reserve(w, 5);
  let count = 0;
  for (const k of Object.keys(next).sort()) {
    const mark = w.length;
    write(schema, "id", k, w);
    if (has(base, k)) {
      if (isContainer(node.map)) {
        if (!writeDiff(schema, node.map, base[k], next[k], w)) {
          w.length = mark;
          continue;
        }
      } else if (samePart(schema, node.map, base[k], next[k])) {
        w.length = mark;
        continue;
      } else writePart(schema, node.map, next[k], w);
    } else writePart(schema, node.map, next[k], w);
    count++;
  }
  countAt(w, at, count);
  return removed.length > 0 || count > 0;
}

/**
 * Applies a diff to `base`, which is never modified. Unchanged parts are shared with it (structural sharing), so a
 * caller must not mutate a decoded value or a baseline: a change would reach every later delta decoded against it.
 */
function readDiff(schema: Schema, node: SchemaNode, base: any, r: Reader): unknown {
  if (typeof node === "string") throw new Invalid("leaves are never diffed");
  if ("object" in node) {
    if (!isPlainObject(base)) throw new Invalid("the base isn't an object here");
    const names = fieldNames(node);
    const changed = readBitmap(r, names.length);
    const present = readBitmap(r, names.length);
    const out: Record<string, unknown> = {};
    names.forEach((k, i) => {
      const f = node.object[k];
      const inBase = has(base, k);
      if (!changed[i]) {
        if (present[i] !== inBase) throw new Invalid("an unchanged field's presence differs from the base");
        if (present[i]) out[k] = base[k];
      } else if (present[i]) out[k] = inBase && isContainer(f) ? readDiff(schema, f, base[k], r) : readPart(schema, f, r);
    });
    return out;
  }
  if ("array" in node) {
    if (!Array.isArray(base)) throw new Invalid("the base isn't an array here");
    const n = r.varuint();
    if (n > node.max) throw new Invalid("count over max");
    // Every index past the base needs an entry of at least one byte.
    if (n > base.length + r.remaining) throw new Invalid("count over the bytes left");
    const k = r.count(n);
    const out: unknown[] = base.slice(0, n);
    const missing = new Set<number>();
    for (let j = base.length; j < n; j++) {
      out.push(undefined);
      missing.add(j);
    }
    let previous = -1;
    for (let e = 0; e < k; e++) {
      const j = previous + 1 + r.varuint();
      if (j >= n) throw new Invalid("index past the new count");
      out[j] = j < base.length && isContainer(node.array) ? readDiff(schema, node.array, base[j], r) : readPart(schema, node.array, r);
      missing.delete(j);
      previous = j;
    }
    if (missing.size) throw new Invalid("an appended index is missing");
    return out;
  }
  if (!isPlainObject(base)) throw new Invalid("the base isn't a map here");
  const baseKeys = Object.keys(base);
  const removed = new Set<string>();
  let previous: string | undefined;
  for (let i = 0, n = r.count(node.max + baseKeys.length); i < n; i++) {
    const k = readKey(schema, r);
    if (previous !== undefined && !(previous < k)) throw new Invalid("removed keys out of order");
    if (!has(base, k)) throw new Invalid("removed key not in the base");
    removed.add(k);
    previous = k;
  }
  const out: Record<string, unknown> = {};
  for (const k of baseKeys) if (!removed.has(k)) out[k] = base[k];
  previous = undefined;
  for (let i = 0, n = r.count(U32); i < n; i++) {
    const k = readKey(schema, r);
    if (previous !== undefined && !(previous < k)) throw new Invalid("changed keys out of order");
    if (removed.has(k)) throw new Invalid("a key both removed and changed");
    previous = k;
    out[k] = has(base, k) && isContainer(node.map) ? readDiff(schema, node.map, base[k], r) : readPart(schema, node.map, r);
  }
  const keys = Object.keys(out).sort();
  if (keys.length > node.max) throw new Invalid("count over max");
  return Object.fromEntries(keys.map((k) => [k, out[k]]));
}

function decode<T extends object>(bytes: Uint8Array, body: (r: Reader) => T): ({ ok: true } & T) | PayloadRefusal {
  try {
    const r = new Reader(bytes);
    const value = body(r);
    if (r.remaining) return refuse("trailing bytes");
    return { ok: true, ...value };
  } catch (e) {
    return refuse(e instanceof Error ? e.message : "unreadable");
  }
}

// ---------- inputs and events ----------

/** Kind 1: `[seq u32 ≥ 1][tick u32][encodeValue(schema, "inputs", input)]`. */
export function encodeInputPayload(schema: Schema, value: { seq: number; tick: number; input: unknown }): Uint8Array {
  if (!isU32(value.seq, 1) || !isU32(value.tick)) throw new RangeError("seq is a u32 ≥ 1 and tick a u32");
  const w = new Writer();
  w.uint(value.seq, 4);
  w.uint(value.tick, 4);
  writeWhole(schema, block(schema, "inputs"), value.input, w);
  return w.bytes.slice();
}

export function decodeInputPayload(schema: Schema, bytes: Uint8Array): { ok: true; seq: number; tick: number; input: unknown } | PayloadRefusal {
  return decode(bytes, (r) => {
    const seq = r.uint(4);
    const tick = r.uint(4);
    if (seq === 0) throw new Invalid("seq 0");
    return { seq, tick, input: read(schema, block(schema, "inputs"), r) };
  });
}

/** Kind 2: `[event: u8 length + ASCII][encodeValue(schema, "events.<event>", data)]`. */
export function encodeEventPayload(schema: Schema, event: string, data: unknown): Uint8Array {
  if (typeof event !== "string" || !schema.events || !has(schema.events, event)) throw new RangeError(`unknown event ${event}`);
  const w = new Writer();
  write(schema, "id", event, w);
  writeWhole(schema, { object: schema.events[event] }, data, w);
  return w.bytes.slice();
}

export function decodeEventPayload(schema: Schema, bytes: Uint8Array): { ok: true; event: string; data: unknown } | PayloadRefusal {
  return decode(bytes, (r) => {
    const event = read(schema, "id", r) as string;
    if (!schema.events || !has(schema.events, event)) throw new Invalid("unknown event");
    return { event, data: read(schema, { object: schema.events[event] }, r) };
  });
}

// ---------- snapshots ----------

function header(w: Writer, snap: SnapshotValue, baseTick: number, stateLength: number): void {
  const t = snap.serverTimeMs;
  if (!isU32(snap.tick, 1) || !isU32(snap.ackSeq) || typeof t !== "number" || !Number.isFinite(t) || t < 0) throw new RangeError("snapshot header");
  const head = new Uint8Array(HEADER_BYTES);
  const dv = new DataView(head.buffer);
  dv.setUint32(0, snap.tick, true);
  dv.setUint32(4, baseTick, true);
  dv.setUint32(8, snap.ackSeq, true);
  dv.setFloat64(12, t, true);
  dv.setUint32(20, stateLength, true);
  w.append(head);
}

/**
 * The kind 4 payload, or with `base` (the snapshot the client decoded for `base.tick`) the kind 3 delta against it.
 * Minimal: only what encodes differently from the base is sent. Inputs are never mutated.
 */
export function encodeSnapshotPayload(schema: Schema, snap: SnapshotValue, base?: Baseline): Uint8Array {
  const withPrivate = hasPrivate(snap);
  if (withPrivate && !hasPrivateBlock(schema)) throw new TypeError("private without a private block");
  const stateBlock = block(schema, "state");
  const privateBlock = block(schema, "private");
  let state: Uint8Array;
  let priv: Uint8Array = new Uint8Array(0);
  if (base === undefined) {
    state = bytesOf((w) => writePart(schema, stateBlock, snap.state, w));
    if (withPrivate) priv = bytesOf((w) => writePart(schema, privateBlock, snap.private, w));
  } else {
    if (!isU32(base.tick, 1) || !(base.tick < snap.tick)) throw new RangeError("the base's tick is before the snapshot's");
    state = bytesOf((w) => writeDiff(schema, stateBlock, base.state, snap.state, w));
    if (!withPrivate) {
      if (hasPrivate(base)) throw new TypeError("a delta can't remove private: send a full snapshot");
    } else {
      const same = hasPrivate(base) && samePart(schema, privateBlock, base.private, snap.private);
      // An empty private part means "as in the base".
      if (!same) priv = bytesOf((w) => writeDiff(schema, privateBlock, hasPrivate(base) ? base.private : {}, snap.private, w));
    }
  }
  const w = new Writer();
  header(w, snap, base === undefined ? 0 : base.tick, state.length);
  w.append(state);
  w.append(priv);
  return w.bytes.slice();
}

export type DecodedSnapshot = { ok: true; tick: number; baseTick: number; ackSeq: number; serverTimeMs: number; state: unknown; private?: unknown };

/**
 * Decodes a kind 4 or kind 3 payload. Checked in order: the header and `stateLen`, then a delta's base
 * (`missing_baseline` when `base` gives none for its tick), then the body. The base is never changed; the result
 * shares unchanged parts with it, so callers must not mutate either (a game-facing caller such as the SDK freezes
 * what it hands out).
 */
export function decodeSnapshotPayload(schema: Schema, kind: number, bytes: Uint8Array, options: { base?: (baseTick: number) => Baseline | undefined } = {}): DecodedSnapshot | PayloadRefusal {
  try {
    if (bytes.length < HEADER_BYTES) return refuse("shorter than the header");
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tick = dv.getUint32(0, true);
    const baseTick = dv.getUint32(4, true);
    const ackSeq = dv.getUint32(8, true);
    const serverTimeMs = dv.getFloat64(12, true);
    const stateLength = dv.getUint32(20, true);
    if ((kind !== 3 && kind !== 4) || tick === 0 || !Number.isFinite(serverTimeMs) || serverTimeMs < 0) return refuse("header");
    if ((kind === 4 && baseTick !== 0) || (kind === 3 && !(baseTick > 0 && baseTick < tick))) return refuse("base tick");
    if (HEADER_BYTES + stateLength > bytes.length) return refuse("state length past the end");
    const stateReader = new Reader(bytes.subarray(HEADER_BYTES, HEADER_BYTES + stateLength));
    const rest = bytes.subarray(HEADER_BYTES + stateLength);
    const out: DecodedSnapshot = { ok: true, tick, baseTick, ackSeq, serverTimeMs, state: undefined };
    const finish = (r: Reader) => {
      if (r.remaining) throw new Invalid("trailing bytes");
    };
    if (kind === 4) {
      out.state = readPart(schema, block(schema, "state"), stateReader);
      finish(stateReader);
      if (rest.length) {
        if (!hasPrivateBlock(schema)) return refuse("private bytes without a private block");
        const r = new Reader(rest);
        out.private = readPart(schema, block(schema, "private"), r);
        finish(r);
      }
      return out;
    }
    const base = options.base?.(baseTick);
    if (!base || base.tick !== baseTick) return { ok: false, code: "missing_baseline", detail: `no baseline for tick ${baseTick}` };
    out.state = readDiff(schema, block(schema, "state"), base.state, stateReader);
    finish(stateReader);
    if (rest.length) {
      if (!hasPrivateBlock(schema)) return refuse("private bytes without a private block");
      const r = new Reader(rest);
      out.private = readDiff(schema, block(schema, "private"), hasPrivate(base) ? base.private : {}, r);
      finish(r);
    } else if (hasPrivate(base)) out.private = base.private;
    return out;
  } catch (e) {
    return refuse(e instanceof Error ? e.message : "unreadable");
  }
}

// ---------- JSON bodies ----------

/** A JSON payload fits an uncompressed frame: the 64 KiB cap less the 10-byte down header. */
const JSON_PAYLOAD_MAX = 65526;
const JSON_DEPTH_MAX = 64;
const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The nesting depth of a JSON text (a scalar 0, `[]` 1), counted over its brackets outside strings and stopping at
 * one past the limit, so a depth bomb costs a scan of what is read before it, and never a deep recursion.
 */
function jsonDepth(text: string): number {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++;
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x5b || c === 0x7b) {
      if (++depth > deepest && (deepest = depth) > JSON_DEPTH_MAX) return deepest;
    } else if (c === 0x5d || c === 0x7d) depth--;
  }
  return deepest;
}

/** The UTF-8 of `JSON.stringify(value)`; throws for a value with no JSON text or one deeper than 64. */
function jsonBytes(value: unknown, what: string): Uint8Array {
  const text = JSON.stringify(value); // throws for a cycle or a BigInt
  if (typeof text !== "string") throw new TypeError(`${what} has no JSON text`);
  if (jsonDepth(text) > JSON_DEPTH_MAX) throw new RangeError(`${what} is nested deeper than ${JSON_DEPTH_MAX}`);
  return utf8.encode(text);
}

function allFinite(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v);
  if (v === null || typeof v !== "object") return true;
  for (const x of Array.isArray(v) ? v : Object.values(v)) if (!allFinite(x)) return false;
  return true;
}

/** One strict JSON text (RFC 8259, strict UTF-8, depth ≤ 64, finite numbers); throws Invalid otherwise. */
function readJson(bytes: Uint8Array, what: string): unknown {
  if (bytes.length === 0) throw new Invalid(`${what} is empty`);
  let text: string;
  try {
    text = strictUtf8.decode(bytes);
  } catch {
    throw new Invalid(`${what} isn't UTF-8`);
  }
  if (jsonDepth(text) > JSON_DEPTH_MAX) throw new Invalid(`${what} is nested deeper than ${JSON_DEPTH_MAX}`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Invalid(`${what} isn't JSON`);
  }
  if (!allFinite(value)) throw new Invalid(`${what} has a number past double`);
  return value;
}

/** A JSON event's type: an id, never one a game's `handlers[type]` would find on Object.prototype. */
const isEventType = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v) && !PROTO_KEYS.includes(v);

function capped(bytes: Uint8Array): Uint8Array {
  if (bytes.length > JSON_PAYLOAD_MAX) throw new RangeError(`a JSON payload is at most ${JSON_PAYLOAD_MAX} bytes`);
  return bytes;
}

/** Kind 4, JSON: 24-byte header with baseTick 0, then `state` as JSON, then `private` as JSON if present. */
export function encodeJsonSnapshotPayload(snap: SnapshotValue): Uint8Array {
  const state = jsonBytes(snap.state, "state");
  const priv = hasPrivate(snap) ? jsonBytes(snap.private, "private") : new Uint8Array(0);
  const w = new Writer();
  header(w, snap, 0, state.length);
  w.append(state);
  w.append(priv);
  return capped(w.bytes.slice());
}

/** Kind 2, JSON: the type as writes ids (u8 length + ASCII), then the data as JSON. */
export function encodeJsonEventPayload(event: string, data: unknown): Uint8Array {
  if (!isEventType(event)) throw new RangeError("an event type is an id other than __proto__, constructor and prototype");
  const body = jsonBytes(data, "event data");
  const out = new Uint8Array(1 + event.length + body.length);
  out[0] = event.length;
  for (let i = 0; i < event.length; i++) out[1 + i] = event.charCodeAt(i);
  out.set(body, 1 + event.length);
  return capped(out);
}

function decodeJsonSnapshot(bytes: Uint8Array): DecodedSnapshot | PayloadRefusal {
  try {
    if (bytes.length > JSON_PAYLOAD_MAX) return { ok: false, code: "TOO_LARGE", detail: "over the JSON payload cap" };
    if (bytes.length < HEADER_BYTES) return refuse("shorter than the header");
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tick = dv.getUint32(0, true);
    const baseTick = dv.getUint32(4, true);
    const ackSeq = dv.getUint32(8, true);
    const serverTimeMs = dv.getFloat64(12, true);
    const stateLength = dv.getUint32(20, true);
    if (tick === 0 || !Number.isFinite(serverTimeMs) || serverTimeMs < 0) return refuse("header");
    if (baseTick !== 0) return refuse("JSON snapshots are full: base tick 0");
    if (HEADER_BYTES + stateLength > bytes.length) return refuse("state length past the end");
    const out: DecodedSnapshot = { ok: true, tick, baseTick, ackSeq, serverTimeMs, state: readJson(bytes.subarray(HEADER_BYTES, HEADER_BYTES + stateLength), "state") };
    const rest = bytes.subarray(HEADER_BYTES + stateLength);
    if (rest.length) out.private = readJson(rest, "private");
    return out;
  } catch (e) {
    return refuse(e instanceof Error ? e.message : "unreadable");
  }
}

function decodeJsonEvent(schema: Schema | null, bytes: Uint8Array): { ok: true; event: string; data: unknown } | PayloadRefusal {
  try {
    if (bytes.length > JSON_PAYLOAD_MAX) return { ok: false, code: "TOO_LARGE", detail: "over the JSON payload cap" };
    const n = bytes[0] ?? 0;
    if (1 + n > bytes.length) return refuse("the type runs past the end");
    let event = "";
    for (let i = 1; i <= n; i++) event += String.fromCharCode(bytes[i]);
    if (!isEventType(event)) return refuse("the type isn't an id or is a prototype key");
    if (schema?.events && has(schema.events, event)) return refuse("a declared event travels in its binary form");
    return { ok: true, event, data: readJson(bytes.subarray(1 + n), "event data") };
  } catch (e) {
    return refuse(e instanceof Error ? e.message : "unreadable");
  }
}

// ---------- whole frames ----------

/**
 * A level-2 frame's payload, `frame` as decodeFrame returns it: up kind 1 (input) and 5 (acks), down kind 2 (event),
 * 3 and 4 (snapshots), inflating first when a down frame is compressed; `schema` null for a room without one, whose
 * snapshots and events are JSON. Checked in order, each refusal ending it: the kind and direction (and a
 * compressed up frame); the JSON flag on anything but a down kind 2 or 4; the form against the schema; inflating; the
 * payload. Anything else is BAD_REQUEST.
 */
export function decodeFramePayload(
  schema: Schema | null,
  frame: Frame,
  options: { direction: "up" | "down"; base?: (baseTick: number) => Baseline | undefined },
): { ok: true; [field: string]: unknown } | PayloadRefusal {
  const up = options.direction === "up";
  const kind = frame.kind;
  if (up ? kind !== 1 && kind !== 5 : kind !== 2 && kind !== 3 && kind !== 4) return refuse(`no level-2 payload for ${options.direction} kind ${kind}`);
  if (frame.compressed && up) return refuse("only down kinds 2, 3 and 4 are compressed");
  const json = frame.json === true;
  if (json && (up || (kind !== 2 && kind !== 4))) return refuse("only down kinds 2 and 4 carry JSON");
  if (json && kind === 4 && schema !== null) return refuse("a room with a schema gets binary snapshots");
  if (!json && kind !== 5 && schema === null) return refuse("without a schema only JSON payloads decode");
  let payload = frame.payload;
  if (frame.compressed) {
    const inflated = inflatePayload(payload, json ? { maxBytes: JSON_PAYLOAD_MAX } : {});
    if (!inflated.ok) return inflated;
    payload = inflated.bytes;
  }
  if (up) return kind === 1 ? decodeInputPayload(schema!, payload) : decodeAcks(payload);
  if (json) return kind === 2 ? decodeJsonEvent(schema, payload) : decodeJsonSnapshot(payload);
  if (kind === 2) return decodeEventPayload(schema!, payload);
  return decodeSnapshotPayload(schema!, kind, payload, { base: options.base });
}
