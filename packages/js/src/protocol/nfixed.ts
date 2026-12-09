// NFixed: Q32.32 fixed point for lockstep, BigInt-free. A value is `{hi, lo}`, two int32 bit patterns
// of the signed 64-bit raw `hi·2³² + (lo >>> 0)`; value = raw / 2³². Wider intermediates (the 128-bit product, the
// 96-bit dividend) use 16-bit limbs, so every result is exact and matches the C# `long` implementation bit for bit.
import { SIN_QUARTER, TWO_PI_RAW } from "./nfixed-table.ts";

export type NFixedValue = { hi: number; lo: number };

/** Unsigned integers as 16-bit limbs, least significant first. */
type Limbs = number[];

const MAX: Readonly<NFixedValue> = Object.freeze({ hi: 0x7fffffff, lo: -1 });
const MIN: Readonly<NFixedValue> = Object.freeze({ hi: -0x80000000, lo: 0 });
const ZERO: Readonly<NFixedValue> = Object.freeze({ hi: 0, lo: 0 });

const isNegative = (v: NFixedValue) => v.hi < 0;
const isZero = (v: NFixedValue) => v.hi === 0 && v.lo === 0;

function negateLimbs(l: Limbs): Limbs {
  let carry = 1;
  return l.map((x) => {
    const y = (~x & 0xffff) + carry;
    carry = y >>> 16;
    return y & 0xffff;
  });
}

/** The raw's two's-complement limbs (4). */
function rawLimbs(v: NFixedValue): Limbs {
  const hi = v.hi >>> 0;
  const lo = v.lo >>> 0;
  return [lo & 0xffff, lo >>> 16, hi & 0xffff, hi >>> 16];
}

/** |raw| as 4 limbs (|MIN| = 2⁶³ fits unsigned). */
function magnitude(v: NFixedValue): Limbs {
  return isNegative(v) ? negateLimbs(rawLimbs(v)) : rawLimbs(v);
}

/** The low 64 bits of `±limbs` as a value (wraps). */
function fromLimbs(l: Limbs, negative: boolean): NFixedValue {
  let low = [l[0] ?? 0, l[1] ?? 0, l[2] ?? 0, l[3] ?? 0];
  if (negative) low = negateLimbs(low);
  return { hi: ((low[3] << 16) | low[2]) | 0, lo: ((low[1] << 16) | low[0]) | 0 };
}

function numberLimbs(n: number, length: number): Limbs {
  const out: Limbs = [];
  for (let i = 0; i < length; i++) {
    out.push(n % 65536);
    n = Math.floor(n / 65536);
  }
  return out;
}

function mulLimbs(a: Limbs, b: Limbs): Limbs {
  const out: Limbs = new Array(a.length + b.length).fill(0);
  for (let i = 0; i < a.length; i++) {
    let carry = 0;
    for (let j = 0; j < b.length; j++) {
      const t = out[i + j] + a[i] * b[j] + carry;
      out[i + j] = t % 65536;
      carry = Math.floor(t / 65536);
    }
    for (let k = i + b.length; carry > 0; k++) {
      const t = out[k] + carry;
      out[k] = t % 65536;
      carry = Math.floor(t / 65536);
    }
  }
  return out;
}

function compareLimbs(a: Limbs, b: Limbs): number {
  for (let i = Math.max(a.length, b.length) - 1; i >= 0; i--) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** a −= b, in place; a ≥ b. */
function subLimbs(a: Limbs, b: Limbs): void {
  let borrow = 0;
  for (let i = 0; i < a.length; i++) {
    let t = a[i] - (b[i] ?? 0) - borrow;
    borrow = t < 0 ? 1 : 0;
    if (t < 0) t += 65536;
    a[i] = t;
  }
}

/** Unsigned long division, one bit at a time: the quotient floor(n / d), d ≠ 0. */
function divLimbs(n: Limbs, d: Limbs): Limbs {
  const q: Limbs = new Array(n.length).fill(0);
  const r: Limbs = new Array(d.length + 1).fill(0);
  for (let bit = n.length * 16 - 1; bit >= 0; bit--) {
    let carry = (n[bit >>> 4] >>> (bit & 15)) & 1;
    for (let i = 0; i < r.length; i++) {
      const t = (r[i] << 1) | carry;
      r[i] = t & 0xffff;
      carry = t >>> 16;
    }
    if (compareLimbs(r, d) >= 0) {
      subLimbs(r, d);
      q[bit >>> 4] |= 1 << (bit & 15);
    }
  }
  return q;
}

/** floor(n / m) and n mod m for a small divisor m < 2³⁶, with a quotient below 2⁵³. */
function divSmall(n: Limbs, m: number): { q: number; r: number } {
  let q = 0;
  let r = 0;
  for (let i = n.length - 1; i >= 0; i--) {
    const cur = r * 65536 + n[i];
    const d = Math.floor(cur / m);
    r = cur - d * m;
    q = q * 65536 + d;
  }
  return { q, r };
}

function add(a: NFixedValue, b: NFixedValue): NFixedValue {
  const lo = (a.lo >>> 0) + (b.lo >>> 0);
  return { hi: (a.hi + b.hi + (lo > 0xffffffff ? 1 : 0)) | 0, lo: lo | 0 };
}

function sub(a: NFixedValue, b: NFixedValue): NFixedValue {
  const lo = (a.lo >>> 0) - (b.lo >>> 0);
  return { hi: (a.hi - b.hi - (lo < 0 ? 1 : 0)) | 0, lo: lo | 0 };
}

/** The exact 128-bit product shifted right 32 (floor, towards −∞), wrapped to 64 bits. */
function mul(a: NFixedValue, b: NFixedValue): NFixedValue {
  let p = mulLimbs(magnitude(a), magnitude(b));
  // In two's complement an arithmetic shift is a floor, so negate the whole product before taking bits 32..95.
  if (isNegative(a) !== isNegative(b)) p = negateLimbs(p);
  return fromLimbs(p.slice(2, 6), false);
}

/** (a << 32) / b truncated towards zero, saturating; b = 0 gives max, min or 0 by the sign of a. */
function div(a: NFixedValue, b: NFixedValue): NFixedValue {
  if (isZero(b)) return isZero(a) ? { ...ZERO } : isNegative(a) ? { ...MIN } : { ...MAX };
  const q = divLimbs([0, 0, ...magnitude(a)], magnitude(b));
  const negative = isNegative(a) !== isNegative(b);
  const limit = negative ? [0, 0, 0, 0x8000] : [0xffff, 0xffff, 0xffff, 0x7fff];
  if (compareLimbs(q, limit) > 0) return negative ? { ...MIN } : { ...MAX };
  return fromLimbs(q, negative);
}

/** floor(√(a << 32)), 0 for a ≤ 0. */
function sqrt(a: NFixedValue): NFixedValue {
  if (isNegative(a) || isZero(a)) return { ...ZERO };
  const n = [0, 0, ...rawLimbs(a)];
  // A double gets within a few units of the root (< 2⁴⁸); exact limb squares settle it.
  let s = Math.floor(Math.sqrt(((a.hi >>> 0) * 2 ** 32 + (a.lo >>> 0)) * 2 ** 32));
  const square = (x: number) => {
    const l = numberLimbs(x, 3);
    return mulLimbs(l, l);
  };
  while (s > 0 && compareLimbs(square(s), n) > 0) s--;
  while (compareLimbs(square(s + 1), n) <= 0) s++;
  return { hi: Math.floor(s / 2 ** 32) | 0, lo: s % 2 ** 32 | 0 };
}

/** S[i] for i in 0..4095 (mod 4096), from the quarter-wave table. */
function table(i: number): number {
  i = ((i % 4096) + 4096) % 4096;
  const j = i % 1024;
  switch (i >>> 10) {
    case 0:
      return SIN_QUARTER[j];
    case 1:
      return SIN_QUARTER[1024 - j];
    case 2:
      return -SIN_QUARTER[j];
    default:
      return -SIN_QUARTER[1024 - j];
  }
}

function interpolate(a: NFixedValue, shift: number): NFixedValue {
  let r = divSmall(magnitude(a), TWO_PI_RAW).r;
  if (isNegative(a) && r !== 0) r = TWO_PI_RAW - r;
  const t = r * 4096;
  let seg = Math.floor(t / TWO_PI_RAW);
  let rem = t - seg * TWO_PI_RAW;
  if (rem < 0) {
    seg--;
    rem += TWO_PI_RAW;
  } else if (rem >= TWO_PI_RAW) {
    seg++;
    rem -= TWO_PI_RAW;
  }
  const s0 = table(seg + shift);
  const delta = table(seg + shift + 1) - s0;
  // floor(delta · rem / 2π) exactly: the product can pass 2⁵³.
  const { q, r: left } = divSmall(mulLimbs(numberLimbs(Math.abs(delta), 2), numberLimbs(rem, 3)), TWO_PI_RAW);
  const v = s0 + (delta < 0 ? -(q + (left > 0 ? 1 : 0)) : q);
  const hi = Math.floor(v / 2 ** 32);
  return { hi: hi | 0, lo: (v - hi * 2 ** 32) | 0 };
}

export const NFixed = {
  ONE: Object.freeze({ hi: 1, lo: 0 }) as Readonly<NFixedValue>,
  ZERO,
  MAX,
  MIN,
  fromInt(n: number): NFixedValue {
    return { hi: n | 0, lo: 0 };
  },
  fromRatio(num: number, den: number): NFixedValue {
    return div(NFixed.fromInt(num), NFixed.fromInt(den));
  },
  add,
  sub,
  mul,
  div,
  sqrt,
  sin(a: NFixedValue): NFixedValue {
    return interpolate(a, 0);
  },
  cos(a: NFixedValue): NFixedValue {
    return interpolate(a, 1024);
  },
};
