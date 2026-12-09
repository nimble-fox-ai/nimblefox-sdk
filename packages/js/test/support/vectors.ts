// Test support: vectors.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PROTOCOL_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../../protocol");
export const VECTORS_DIR = join(PROTOCOL_DIR, "vectors");
export const GOLDEN_DIR = join(PROTOCOL_DIR, "golden");
export const REFERENCE_DIR = join(PROTOCOL_DIR, "reference");

export type Vector = Record<string, any> & { id: string; op: string };

export function readVectors(name: string): Vector[] {
  return readFileSync(join(VECTORS_DIR, name), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l));
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2) throw new Error(`odd hex: ${hex}`);
  return Uint8Array.from(Buffer.from(hex, "hex"));
}

export function bytesToHex(b: Uint8Array): string {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("hex");
}

/** A "bytes spec": a hex string, or a list of hex strings and {zeros: n} runs, concatenated. */
export function bytesFrom(spec: string | (string | { zeros: number })[]): Uint8Array {
  const parts = typeof spec === "string" ? [spec] : spec;
  const chunks = parts.map((p) => (typeof p === "string" ? hexToBytes(p) : new Uint8Array(p.zeros)));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** A "text spec": a list of strings and {repeat, times} runs, concatenated. */
export function textFrom(spec: (string | { repeat: string; times: number })[]): string {
  return spec.map((p) => (typeof p === "string" ? p : p.repeat.repeat(p.times))).join("");
}

/**
 * Expands value macros inside control messages: {"$bytes": hex} and {"$zeros": n} become ArrayBuffers (what a
 * MessagePort carries), {"$repeat": s, "times": n} becomes a string.
 */
export function expandMessage(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(expandMessage);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 1 && keys[0] === "$bytes") {
      const b = hexToBytes(String(o.$bytes));
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    }
    if (keys.length === 1 && keys[0] === "$zeros") return new ArrayBuffer(Number(o.$zeros));
    if (keys.length === 2 && "$repeat" in o && "times" in o) return String(o.$repeat).repeat(Number(o.times));
    return Object.fromEntries(keys.map((k) => [k, expandMessage(o[k])]));
  }
  return v;
}

/** Schema vector values: {"$bytes": hex} becomes a Uint8Array (the in-memory form of `bytes(max)`). */
export function expandValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(expandValue);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 1 && keys[0] === "$bytes") return hexToBytes(String(o.$bytes));
    return Object.fromEntries(keys.map((k) => [k, expandValue(o[k])]));
  }
  return v;
}

/** Normalises Buffers and other Uint8Array subclasses to plain Uint8Arrays so deepStrictEqual compares contents. */
export function plain(v: unknown): unknown {
  if (v instanceof Uint8Array) return Uint8Array.from(v);
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

/** Runs an oracle script (python3 -I) and returns its status, for the oracle self-checks. */
export function runReference(script: string, args: string[]) {
  return spawnSync("python3", ["-I", join(REFERENCE_DIR, script), ...args], { encoding: "utf8", timeout: 120_000 });
}

/**
 * Asserts that `actual` has every field of `expected` with a deep-equal value. Results may carry more fields than the
 * contract pins (a `detail` on a refusal, say); only the pinned ones are compared.
 */
export function assertSubset(actual: unknown, expected: Record<string, unknown>, message?: string) {
  assert.ok(actual !== null && typeof actual === "object", `${message ?? ""} expected an object, got ${JSON.stringify(actual)}`);
  const picked = Object.fromEntries(Object.keys(expected).map((k) => [k, (actual as Record<string, unknown>)[k]]));
  assert.deepEqual(picked, expected, message);
}
