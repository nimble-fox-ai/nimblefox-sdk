// Shared checks for the protocol modules. No imports: this file is also copied into the platform's generated copies.

/** An id: mode, board, track, counter, room and seat ids, schema `id` values. */
export const ID_RE = /^[A-Za-z0-9_:-]{1,64}$/;
/** A player id: base32, never a `g:` prefix. */
export const PID_RE = /^[A-Z2-7]{1,22}$/;

/** Keys that would reach a JS object's prototype: never a schema name, map key or state key. */
export const PROTO_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** An object whose prototype is Object.prototype or null: what JSON and a structured clone of JSON make. */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!isObject(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function isId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

export function isPid(v: unknown): v is string {
  return typeof v === "string" && PID_RE.test(v);
}

export function isInt(v: unknown, min = -Infinity, max = Infinity): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Length in characters (code points), as the limits on names, labels and phrases count them. */
export function charLength(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

const encoder = new TextEncoder();

export function utf8Length(s: string): number {
  return encoder.encode(s).length;
}

export function isArrayBuffer(v: unknown): v is ArrayBuffer {
  return v instanceof ArrayBuffer || Object.prototype.toString.call(v) === "[object ArrayBuffer]";
}
