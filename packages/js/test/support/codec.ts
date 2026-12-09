// Test support: codec.

export type DownFrame = {
  kind: number;
  reliable?: boolean;
  latestWins?: boolean;
  /** Flag bit 2: the payload is raw DEFLATE (the caller compresses it). */
  compressed?: boolean;
  channel: number;
  seq?: number;
  from?: number;
  payload: Uint8Array;
};

export type UpFrame = { kind: number; flags: number; reliable: boolean; latestWins: boolean; channel: number; seq: number; payload: Uint8Array };

export const SERVER = 0xffff;

const u16 = (v: number) => [v & 0xff, (v >>> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

export function concat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
}

/** A down frame (server or parent → game): 8-byte header, then `from` u16 (0xFFFF = the server), then the payload. */
export function downFrame(f: DownFrame): Uint8Array {
  const flags = (f.reliable ? 1 : 0) | (f.latestWins ? 2 : 0) | (f.compressed ? 4 : 0);
  const seq = f.reliable ? (f.seq ?? 1) : 0;
  return concat([f.kind, flags], u16(f.channel), u32(seq), u16(f.from ?? SERVER), f.payload);
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function asBytes(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return Uint8Array.from(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  throw new Error(`not binary: ${Object.prototype.toString.call(data)}`);
}

/** Reads an up frame's header (no `from`); throws on anything the header rules refuse. */
export function parseUpFrame(data: unknown): UpFrame {
  const b = asBytes(data);
  if (b.length < 8) throw new Error(`up frame shorter than its header: ${b.length}`);
  const flags = b[1];
  if (flags & ~7) throw new Error(`unknown flag bits ${flags}`);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return {
    kind: b[0],
    flags,
    reliable: (flags & 1) !== 0,
    latestWins: (flags & 2) !== 0,
    channel: dv.getUint16(2, true),
    seq: dv.getUint32(4, true),
    payload: b.slice(8),
  };
}

/** A room-socket binary message: records of [length u32][frame]. */
export function batch(frames: Uint8Array[]): Uint8Array {
  return concat(...frames.flatMap((f) => [Uint8Array.from(u32(f.length)), f]));
}

export function unbatch(data: unknown): Uint8Array[] {
  const b = asBytes(data);
  const out: Uint8Array[] = [];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = 0; at < b.length; ) {
    if (at + 4 > b.length) throw new Error("truncated batch length");
    const n = dv.getUint32(at, true);
    if (n === 0 || at + 4 + n > b.length) throw new Error("bad batch record");
    out.push(b.slice(at + 4, at + 4 + n));
    at += 4 + n;
  }
  return out;
}

// ---- values (the binary encoding, little-endian) -----------------------------------------------------------------

export type Node = string | { map: Node; max: number } | { array: Node; max: number } | { object: Record<string, Node> };

function varuint(v: number): number[] {
  const out: number[] = [];
  let x = v >>> 0;
  do {
    let byte = x & 0x7f;
    x >>>= 7;
    if (x) byte |= 0x80;
    out.push(byte);
  } while (x);
  return out;
}

const zigzag = (q: number) => ((q << 1) ^ (q >> 31)) >>> 0;

function f32(v: number): number[] {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, v, true);
  return [...b];
}

type Opts = { partial: boolean; lists: Record<string, unknown[]> };

function encodeNode(node: Node, value: any, out: number[], o: Opts) {
  if (typeof node === "string") {
    const t = node.replace(/\s+/g, "");
    let m: RegExpMatchArray | null;
    if (t === "bool") out.push(value ? 1 : 0);
    else if ((m = t.match(/^int\((-?\d+),(-?\d+)\)$/))) {
      const a = Number(m[1]), b = Number(m[2]), v = value - a, span = b - a;
      if (span <= 0xff) out.push(v & 0xff);
      else if (span <= 0xffff) out.push(...u16(v));
      else out.push(...u32(v));
    } else if ((m = t.match(/^float\(([\d.e-]+)\)$/))) out.push(...varuint(zigzag(Math.floor(value / Number(m[1]) + 0.5) | 0)));
    else if (t === "vec2") out.push(...f32(value.x), ...f32(value.y));
    else if (t === "vec3") out.push(...f32(value.x), ...f32(value.y), ...f32(value.z));
    else if (t === "quat") out.push(...f32(value.x), ...f32(value.y), ...f32(value.z), ...f32(value.w));
    else if ((m = t.match(/^preset\((.+)\)$/))) encodeNode(`int(0,${o.lists[m[1]].length - 1})`, value, out, o);
    else if (t === "id") {
      out.push(value.length);
      for (const ch of value) out.push(ch.charCodeAt(0));
    } else if ((m = t.match(/^enum\[(.*)\]$/))) out.push(m[1].split(",").indexOf(value));
    else if (/^bytes\(\d+\)$/.test(t)) out.push(...varuint(value.length), ...value); // "Binary encoding": varuint length, then the bytes
    else throw new Error(`codec.ts doesn't encode ${node}`);
    return;
  }
  if ("object" in node) {
    const names = Object.keys(node.object).sort();
    if (!o.partial) {
      for (const name of names) encodeNode(node.object[name], value[name], out, o);
      return;
    }
    // partial values: a presence bitmap of ⌈n/8⌉ bytes (field i is bit i & 7 of byte i >> 3), then the present fields
    const present = names.filter((name) => Object.hasOwn(value, name));
    const bitmap = new Array<number>(Math.ceil(names.length / 8)).fill(0);
    names.forEach((name, i) => {
      if (present.includes(name)) bitmap[i >> 3] |= 1 << (i & 7);
    });
    out.push(...bitmap);
    for (const name of present) encodeNode(node.object[name], value[name], out, o);
  } else if ("array" in node) {
    out.push(...varuint(value.length));
    for (const item of value) encodeNode(node.array, item, out, o);
  } else {
    const keys = Object.keys(value).sort();
    out.push(...varuint(keys.length));
    for (const k of keys) {
      encodeNode("id", k, out, o);
      encodeNode(node.map, value[k], out, o);
    }
  }
}

/** Encodes `value` as the fields of a block (`inputs`, an event's data): every field, in ascending name order. */
export function encodeFields(fields: Record<string, Node>, value: any, lists: Record<string, unknown[]> = {}): Uint8Array {
  const out: number[] = [];
  encodeNode({ object: fields }, value, out, { partial: false, lists });
  return Uint8Array.from(out);
}

/**
 * Encodes a partial `value` of a snapshot block (`state`, `private`; "Partial values"): every object, the block
 * included, starts with its presence bitmap, then the fields present (own properties) in ascending name order.
 */
export function encodePartialFields(fields: Record<string, Node>, value: any, lists: Record<string, unknown[]> = {}): Uint8Array {
  const out: number[] = [];
  encodeNode({ object: fields }, value, out, { partial: true, lists });
  return Uint8Array.from(out);
}

/** A level 2 event payload (kind 2): [event: u8 length + ASCII][its data, every field]. */
export function eventPayload(event: string, data: Uint8Array): Uint8Array {
  return concat([event.length, ...[...event].map((c) => c.charCodeAt(0))], data);
}

/**
 * A level 2 snapshot payload (sdk-js/): full (baseTick 0), `state` and `private` partial values;
 * or, with `baseTick`, a delta whose `state` and `private` the caller wrote as diffs against that base.
 */
export function snapshotPayload(s: { tick: number; baseTick?: number; ackSeq: number; serverTimeMs: number; state: Uint8Array; private?: Uint8Array }): Uint8Array {
  const head = new Uint8Array(24);
  const dv = new DataView(head.buffer);
  dv.setUint32(0, s.tick, true);
  dv.setUint32(4, s.baseTick ?? 0, true);
  dv.setUint32(8, s.ackSeq, true);
  dv.setFloat64(12, s.serverTimeMs, true);
  dv.setUint32(20, s.state.length, true);
  return concat(head, s.state, s.private ?? new Uint8Array(0));
}

/** A level 2 input payload: [seq u32][tick u32][inputs]. */
export function readInputPayload(payload: Uint8Array) {
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  return { seq: dv.getUint32(0, true), tick: dv.getUint32(4, true), body: payload.slice(8) };
}

/** Ack payload entries [channel u16][upToSeq u32]. */
export function readAcks(payload: Uint8Array): { channel: number; upToSeq: number }[] {
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const out = [];
  for (let at = 0; at + 6 <= payload.length; at += 6) out.push({ channel: dv.getUint16(at, true), upToSeq: dv.getUint32(at + 2, true) });
  return out;
}

export const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
