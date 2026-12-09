// Raw DEFLATE (RFC 1951) decoding for compressed level-2 payloads, synchronous and with no `node:` import, so the
// browser SDK carries it. Strict: it refuses a stream that doesn't end in a final block or has bytes after it, and
// stops as soon as the output would pass its cap (a decompression bomb costs at most `maxBytes` of work).
import { LIMITS } from "./constants.ts";

class Bad extends Error {}
class Full extends Error {}

/** A canonical Huffman code as RFC 1951 builds it: how many codes of each length, then the symbols in code order. */
type Huffman = { counts: Uint16Array; symbols: Uint16Array };

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
/** The order code-length code lengths are sent in. */
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/**
 * Builds a code from code lengths. Returns how many codes are left unused: 0 for a complete code, > 0 for an
 * incomplete one; an over-subscribed set of lengths is refused.
 */
function build(lengths: ArrayLike<number>, n: number): { code: Huffman; left: number } {
  const counts = new Uint16Array(16);
  for (let s = 0; s < n; s++) counts[lengths[s]]++;
  const offs = new Uint16Array(16);
  let left = 1;
  for (let len = 1; len < 16; len++) {
    left = left * 2 - counts[len];
    if (left < 0) throw new Bad("over-subscribed code");
  }
  for (let len = 1; len < 15; len++) offs[len + 1] = offs[len] + counts[len];
  const symbols = new Uint16Array(n);
  for (let s = 0; s < n; s++) if (lengths[s] !== 0) symbols[offs[lengths[s]]++] = s;
  return { code: { counts, symbols }, left: counts[0] === n ? 0 : left };
}

const FIXED = (() => {
  const lengths = new Uint8Array(288);
  lengths.fill(8, 0, 144);
  lengths.fill(9, 144, 256);
  lengths.fill(7, 256, 280);
  lengths.fill(8, 280, 288);
  return { lit: build(lengths, 288).code, dist: build(new Uint8Array(30).fill(5), 30).code };
})();

class Inflater {
  readonly #in: Uint8Array;
  readonly #cap: number;
  #pos = 0;
  #bitBuf = 0;
  #bitCount = 0;
  out: Uint8Array;
  length = 0;

  constructor(input: Uint8Array, cap: number) {
    this.#in = input;
    this.#cap = cap;
    this.out = new Uint8Array(Math.min(cap, Math.max(1024, input.length * 4)));
  }

  #bits(n: number): number {
    while (this.#bitCount < n) {
      if (this.#pos >= this.#in.length) throw new Bad("truncated stream");
      this.#bitBuf |= this.#in[this.#pos++] << this.#bitCount;
      this.#bitCount += 8;
    }
    const v = this.#bitBuf & ((1 << n) - 1);
    this.#bitBuf >>>= n;
    this.#bitCount -= n;
    return v;
  }

  #push(b: number): void {
    if (this.length >= this.out.length) {
      if (this.length >= this.#cap) throw new Full();
      const grown = new Uint8Array(Math.min(this.#cap, this.out.length * 2));
      grown.set(this.out);
      this.out = grown;
    }
    this.out[this.length++] = b;
  }

  #decode(h: Huffman): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= this.#bits(1);
      const count = h.counts[len];
      if (code - count < first) return h.symbols[index + (code - first)];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Bad("bad code");
  }

  run(): void {
    if (this.#in.length === 0) throw new Bad("empty stream");
    let last = 0;
    while (!last) {
      last = this.#bits(1);
      const type = this.#bits(2);
      if (type === 0) this.#stored();
      else if (type === 1) this.#codes(FIXED.lit, FIXED.dist);
      else if (type === 2) this.#dynamic();
      else throw new Bad("reserved block type");
    }
    if (this.#pos !== this.#in.length) throw new Bad("bytes after the final block");
  }

  #stored(): void {
    this.#bitBuf = 0;
    this.#bitCount = 0;
    if (this.#pos + 4 > this.#in.length) throw new Bad("truncated stored block");
    const len = this.#in[this.#pos] | (this.#in[this.#pos + 1] << 8);
    const nlen = this.#in[this.#pos + 2] | (this.#in[this.#pos + 3] << 8);
    this.#pos += 4;
    if (len !== (~nlen & 0xffff)) throw new Bad("stored block LEN and NLEN disagree");
    // Streamed as zlib does: the bytes that are there count against the cap first, so a truncated block whose
    // present bytes already pass it is TOO_LARGE, and one that stays within it is BAD_REQUEST.
    const available = Math.min(len, this.#in.length - this.#pos);
    for (let i = 0; i < available; i++) this.#push(this.#in[this.#pos + i]);
    this.#pos += available;
    if (available < len) throw new Bad("truncated stored block");
  }

  #dynamic(): void {
    const nlen = this.#bits(5) + 257;
    const ndist = this.#bits(5) + 1;
    const ncode = this.#bits(4) + 4;
    if (nlen > 286 || ndist > 30) throw new Bad("too many length or distance codes");
    const lengths = new Uint8Array(320);
    for (let i = 0; i < ncode; i++) lengths[CL_ORDER[i]] = this.#bits(3);
    const cl = build(lengths, 19);
    if (cl.left !== 0) throw new Bad("incomplete code-length code");
    lengths.fill(0);
    for (let i = 0; i < nlen + ndist; ) {
      let sym = this.#decode(cl.code);
      if (sym < 16) {
        lengths[i++] = sym;
        continue;
      }
      let len = 0;
      if (sym === 16) {
        if (i === 0) throw new Bad("repeat with no previous length");
        len = lengths[i - 1];
        sym = 3 + this.#bits(2);
      } else if (sym === 17) sym = 3 + this.#bits(3);
      else sym = 11 + this.#bits(7);
      if (i + sym > nlen + ndist) throw new Bad("too many lengths");
      while (sym--) lengths[i++] = len;
    }
    if (lengths[256] === 0) throw new Bad("no end-of-block code");
    // Incomplete codes are allowed only for a single code of length 1 (RFC 1951, as zlib reads it).
    const lit = build(lengths, nlen);
    if (lit.left > 0 && !(lit.code.counts[1] === 1 && nlen - lit.code.counts[0] === 1)) throw new Bad("incomplete literal/length code");
    const dist = build(lengths.subarray(nlen), ndist);
    if (dist.left > 0 && !(dist.code.counts[1] === 1 && ndist - dist.code.counts[0] === 1)) throw new Bad("incomplete distance code");
    this.#codes(lit.code, dist.code);
  }

  #codes(lit: Huffman, dist: Huffman): void {
    for (;;) {
      let sym = this.#decode(lit);
      if (sym < 256) {
        this.#push(sym);
        continue;
      }
      if (sym === 256) return;
      sym -= 257;
      if (sym >= 29) throw new Bad("bad length symbol");
      const len = LENGTH_BASE[sym] + this.#bits(LENGTH_EXTRA[sym]);
      const ds = this.#decode(dist);
      if (ds >= 30) throw new Bad("bad distance symbol");
      const d = DIST_BASE[ds] + this.#bits(DIST_EXTRA[ds]);
      if (d > this.length) throw new Bad("distance before the output's start");
      for (let i = 0; i < len; i++) this.#push(this.out[this.length - d]);
    }
  }
}

/**
 * Inflates a raw DEFLATE stream; TOO_LARGE as soon as the output would pass `maxBytes` (default 64 KiB). A `maxBytes`
 * that isn't a positive safe integer is BAD_REQUEST, so no caller can lift the cap by accident.
 * Never throws.
 */
export function inflatePayload(bytes: Uint8Array, options: { maxBytes?: number } = {}): { ok: true; bytes: Uint8Array } | { ok: false; code: "BAD_REQUEST" | "TOO_LARGE"; detail?: string } {
  const cap = options?.maxBytes === undefined ? LIMITS.roomFrameCapBytes : options.maxBytes;
  if (!Number.isSafeInteger(cap) || cap < 1) return { ok: false, code: "BAD_REQUEST", detail: "maxBytes is a positive safe integer" };
  if (!(bytes instanceof Uint8Array)) return { ok: false, code: "BAD_REQUEST", detail: "not bytes" };
  let inflater: Inflater | undefined;
  try {
    inflater = new Inflater(bytes, cap);
    inflater.run();
  } catch (e) {
    if (e instanceof Full) return { ok: false, code: "TOO_LARGE", detail: `inflated past ${cap} bytes` };
    if (e instanceof Bad) return { ok: false, code: "BAD_REQUEST", detail: e.message };
    return { ok: false, code: "BAD_REQUEST", detail: "unreadable stream" };
  }
  return { ok: true, bytes: inflater!.out.slice(0, inflater!.length) };
}
