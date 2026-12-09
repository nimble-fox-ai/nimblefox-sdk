// Tests: vectors.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { assertSubset, bytesFrom, bytesToHex, expandMessage, expandValue, GOLDEN_DIR, hexToBytes, plain, readVectors, textFrom, type Vector } from "./support/vectors.ts";
import { buildBundle, type Built } from "./support/bundle.ts";
import { joinedRoom } from "./support/parent.ts";

const bridge = readVectors("bridge.jsonl");
const wire = readVectors("wire.jsonl");
const schemaVectors = readVectors("schema.jsonl");
const nfixed = readVectors("nfixed.jsonl");

// The ops a client runs (as C# core: packages/csharp/).
const BRIDGE_OPS = ["frame.decode", "frame.encode", "error", "social.chunk"];
const WIRE_OPS = ["batch.encode", "batch.decode", "text.decode", "ack.encode", "ack.decode", "close", "limit"];
// The other sides': hello (the injected roomScript and the parent), scenario (parent and host state), upgrade (the
// host's subprotocol choice). `control` runs here through the receive path (down) and parent.ts (up).
const OTHER_SIDES = ["hello", "scenario", "upgrade", "control"];

const EXPORTS = [
  "SDK_VERSION", "createNimble", "NimbleError", "room", "time", "net", "social", "lockstep",
  "PROTOCOL_VERSION", "SUPPORTED_PROTOCOLS", "LIMITS", "ERROR_CODES", "decodeFrame", "encodeFrame", "encodeBatch",
  "decodeBatch", "decodeText", "encodeAcks", "decodeAcks", "closeReason", "chunkSocialPayload", "validateControl",
  "parseSchema", "encodeValue", "decodeValue", "NFixed", "MOVEMENT_MODELS",
  "TimeSync", "Interpolator", "NetPredictor", "createMovementModel", "LockstepSession", "LOCKSTEP_DEFAULTS",
];

let built: Built | undefined;
let buildError: unknown;
before(async () => {
  try {
    built = await buildBundle();
  } catch (e) {
    buildError = e;
  }
});
after(() => built?.dispose());

function bundle(): Record<string, any> {
  if (!built) throw buildError instanceof Error ? buildError : new Error(String(buildError));
  return built.module;
}

const sides: [string, () => Record<string, any>][] = [
  ["source", () => sdk as Record<string, any>],
  ["bundle", bundle],
];

function frameView(f: any) {
  const out: Record<string, unknown> = { kind: f.kind, reliable: f.reliable, latestWins: f.latestWins, compressed: f.compressed, channel: f.channel, seq: f.seq };
  if (f.from !== undefined) out.from = f.from;
  return out;
}

function refusal(r: any) {
  return { ok: r.ok, code: r.ok ? undefined : r.code };
}

function runClientVector(m: Record<string, any>, v: Vector) {
  switch (v.op) {
    case "frame.decode": {
      const opts: Record<string, unknown> = { direction: v.dir };
      if (v.maxMessageBytes !== undefined) opts.maxMessageBytes = v.maxMessageBytes;
      const r = m.decodeFrame(bytesFrom(v.bytes), opts);
      if (!v.expect.ok) return assert.deepEqual(refusal(r), { ok: false, code: v.expect.code });
      assert.equal(r.ok, true, JSON.stringify(r));
      const { payload, payloadLength, ...header } = v.expect.frame;
      assert.deepEqual(frameView(r.frame), header);
      if (payload !== undefined) assert.equal(bytesToHex(r.frame.payload), payload);
      else assert.equal(r.frame.payload.length, payloadLength);
      return;
    }
    case "frame.encode":
      return assert.equal(bytesToHex(m.encodeFrame({ ...v.frame, payload: hexToBytes(v.frame.payload) }, { direction: v.dir })), v.expect.hex);
    case "error":
      assert.ok(v.code in m.ERROR_CODES, `${v.code} is a code`);
      return assert.equal(m.ERROR_CODES[v.code].retryable, v.retryable, `${v.code} retryable`);
    case "social.chunk": {
      const data = new Uint8Array(v.size);
      for (let i = 0; i < data.length; i++) data[i] = (i * 7 + 3) & 0xff;
      const r = m.chunkSocialPayload(v.kind, data);
      if (!v.expect.ok) return assert.deepEqual(refusal(r), { ok: false, code: v.expect.code });
      assert.deepEqual(r.chunks.map((c: Uint8Array) => c.length), v.expect.chunks);
      return assert.deepEqual(Buffer.concat(r.chunks), Buffer.from(data));
    }
    case "batch.encode": {
      const r = m.encodeBatch(v.frames.map(bytesFrom), v.cap === undefined ? undefined : { cap: v.cap });
      if (!v.expect.ok) return assert.deepEqual(refusal(r), { ok: false, code: v.expect.code });
      if (v.expect.messages) return assert.deepEqual(r.messages.map(bytesToHex), v.expect.messages);
      return assert.deepEqual(r.messages.map((x: Uint8Array) => x.length), v.expect.messageLengths);
    }
    case "batch.decode": {
      const r = m.decodeBatch(bytesFrom(v.bytes));
      if (!v.expect.ok) return assert.deepEqual(refusal(r), { ok: false, code: v.expect.code });
      if (v.expect.frames) return assert.deepEqual(r.frames.map(bytesToHex), v.expect.frames);
      return assert.deepEqual(r.frames.map((f: Uint8Array) => f.length), v.expect.frameLengths);
    }
    case "text.decode": {
      const r = m.decodeText(textFrom(v.text));
      if (!v.expect.ok) return assert.deepEqual(refusal(r), { ok: false, code: v.expect.code });
      return assert.equal(r.msg.type, v.expect.type);
    }
    case "ack.encode":
      return assert.equal(bytesToHex(m.encodeAcks(v.acks)), v.expect.hex);
    case "ack.decode":
      return assertSubset(m.decodeAcks(hexToBytes(v.hex)), v.expect);
    case "close":
      return assertSubset(m.closeReason(v.code), v.expect);
    case "limit":
      return assert.equal(m.LIMITS[v.name], v.value, `LIMITS.${v.name}`);
  }
  throw new Error(`not a client op: ${v.op}`);
}

function runAll(m: Record<string, any>, vectors: Vector[], ops: string[]) {
  const failures: string[] = [];
  let n = 0;
  for (const v of vectors.filter((x) => ops.includes(x.op))) {
    n++;
    try {
      runClientVector(m, v);
    } catch (e) {
      failures.push(`${v.id} ${v.op}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  return { n, failures };
}

test("every op in bridge.jsonl and wire.jsonl is classified as the SDK's or another side's", () => {
  const known = new Set([...BRIDGE_OPS, ...WIRE_OPS, ...OTHER_SIDES]);
  const ops = new Set([...bridge, ...wire].map((v) => v.op));
  assert.deepEqual([...ops].filter((op) => !known.has(op)), [], "a P PR added an op nobody classified");
  for (const op of [...BRIDGE_OPS, ...WIRE_OPS]) assert.ok(ops.has(op), op);
});

test("the bundle: one self-contained ES module with no import, require, node: or process", () => {
  const source = bundle() && built!.source;
  assert.doesNotMatch(source, /^\s*import\s[\s\S]*?from\s*["']/m, "no import … from");
  assert.doesNotMatch(source, /^\s*import\s*["']/m, "no bare import");
  assert.doesNotMatch(source, /\bimport\s*\(/, "no dynamic import");
  assert.doesNotMatch(source, /\brequire\s*\(/, "no require");
  assert.doesNotMatch(source, /["']node:/, "no node: specifier");
  assert.doesNotMatch(source, /\bprocess\./, "no process.");
  assert.match(source, /\bexport\b/, "it is an ES module");
});

for (const [side, get] of sides) {
  test(`exports (${side}): the names pins, and nothing of tickets or seats`, () => {
    const m = get();
    for (const name of EXPORTS) assert.ok(name in m && m[name] !== undefined, `${name} is exported`);
    for (const name of ["signTicket", "verifyTicket", "SeatBook", "validateManifest", "signAssignment"]) assert.ok(!(name in m), `${name} isn't in the SDK`);
    assert.match(m.SDK_VERSION, /^\d+\.\d+\.\d+$/);
    const err: any = new m.NimbleError("TOO_LARGE");
    assert.equal(err instanceof Error, true);
    assert.equal(err.code, "TOO_LARGE");
    assert.equal(err.retryable, false);
    assert.equal(new m.NimbleError("RATE_LIMITED", { retryAfterMs: 400 }).retryable, true);
  });

  test(`(${side}): data frames, the error table and social chunks (bridge.jsonl)`, () => {
    const { n, failures } = runAll(get(), bridge, BRIDGE_OPS);
    assert.ok(n >= 60, `${n} vectors`);
    assert.deepEqual(failures, [], `${failures.length} of ${n} failed`);
  });

  test(`(${side}): batches, text messages, acks, close codes and limits (wire.jsonl)`, () => {
    const { n, failures } = runAll(get(), wire, WIRE_OPS);
    assert.ok(n >= 60, `${n} vectors`);
    assert.deepEqual(failures, [], `${failures.length} of ${n} failed`);
  });

  test(`(${side}): the error table is exactly codes (and ACCOUNT_EGRESS)`, () => {
    const m = get();
    // the protocol's table adds ACCOUNT_EGRESS (retryable), which has no bridge vector.
    // SDK 2.0's request channel adds five, as protocol/vectors.test.ts.
    const sdk2 = ["BAD_META", "SERVER_ASLEEP_RETRY", "ALREADY_IN_ROOM", "UNSUPPORTED", "STATE_FULL"];
    assert.deepEqual(Object.keys(m.ERROR_CODES).sort(), [...bridge.filter((v) => v.op === "error").map((v) => v.code), "ACCOUNT_EGRESS", ...sdk2].sort());
  });

  test(`(${side}): schema values encode to their bytes and decode, bad ones refused (schema.jsonl)`, () => {
    const m = get();
    const schemas = new Map<string, any>();
    const schemaFor = (name: string) => {
      if (!schemas.has(name)) {
        const r = m.parseSchema(JSON.parse(readFileSync(join(GOLDEN_DIR, "codegen", name, "schema.json"), "utf8")));
        assert.equal(r.ok, true, `${name}: ${JSON.stringify(r)}`);
        schemas.set(name, r.schema);
      }
      return schemas.get(name);
    };
    const failures: string[] = [];
    let n = 0;
    for (const v of schemaVectors.filter((x) => x.op === "encode" || x.op === "decode")) {
      n++;
      try {
        const schema = schemaFor(v.schemaRef);
        if (v.op === "encode") assert.equal(bytesToHex(m.encodeValue(schema, v.path, expandValue(v.value))), v.expect.hex);
        else {
          const r = m.decodeValue(schema, v.path, hexToBytes(v.hex));
          if (v.expect.ok) assert.deepStrictEqual(plain(r.value), plain(expandValue(v.expect.value)));
          else assert.equal(r.ok, false);
        }
      } catch (e) {
        failures.push(`${v.id} ${v.op}: ${(e as Error).message.split("\n")[0]}`);
      }
    }
    assert.ok(n >= 60, `${n} vectors`);
    assert.deepEqual(failures, [], `${failures.length} of ${n} failed`);
  });

  test(`(${side}): NFixed matches every vector exactly (nfixed.jsonl)`, () => {
    const { NFixed } = get();
    const fromHex = (h: string) => ({ hi: Number.parseInt(h.slice(0, 8), 16) | 0, lo: Number.parseInt(h.slice(8), 16) | 0 });
    const toHex = (x: { hi: number; lo: number }) => (x.hi >>> 0).toString(16).padStart(8, "0") + (x.lo >>> 0).toString(16).padStart(8, "0");
    const failures: string[] = [];
    for (const v of nfixed) {
      try {
        let r;
        if (v.op === "fromInt") r = NFixed.fromInt(v.n);
        else if (v.op === "fromRatio") r = NFixed.fromRatio(v.num, v.den);
        else if (["add", "sub", "mul", "div"].includes(v.op)) r = NFixed[v.op](fromHex(v.a), fromHex(v.b));
        else r = NFixed[v.op](fromHex(v.a));
        if (toHex(r) !== v.r) failures.push(`${v.id} ${v.op}: ${toHex(r)} != ${v.r}`);
      } catch (e) {
        failures.push(`${v.id} ${v.op}: ${(e as Error).message}`);
      }
    }
    assert.equal(nfixed.length, 1024);
    assert.deepEqual(failures.slice(0, 10), [], `${failures.length} failed`);
  });
}

test("down control vectors through the receive path: a refused or unknown message raises nothing and is counted", async () => {
  // Lines of a later slice (`slice`) run in that slice's own test (vectors-waiting-room.test.ts).
  const downs = bridge.filter((v) => v.op === "control" && v.dir === "down" && v.slice === undefined);
  assert.ok(downs.length >= 40, `${downs.length} down vectors`);
  const failures: string[] = [];
  for (const v of downs) {
    const s = await joinedRoom(sdk.createNimble);
    const before = s.events.length;
    const dropped = s.nimble.debug.dropped;
    try {
      s.parent.port.postMessage(expandMessage(v.msg));
      await s.run(20);
      if (v.expect.action === "accept") continue;
      const raised = s.events.slice(before).map((e) => e.name);
      if (raised.length) failures.push(`${v.id} (${v.expect.action}${v.expect.code ? " " + v.expect.code : ""}) raised ${raised.join(",")}`);
      if (s.nimble.debug.dropped !== dropped + 1) failures.push(`${v.id}: debug.dropped ${dropped} -> ${s.nimble.debug.dropped}`);
    } catch (e) {
      failures.push(`${v.id}: threw ${(e as Error).message}`);
    }
    if (s.parent.problems.length) failures.push(`${v.id}: the SDK sent ${s.parent.problems[0]}`);
  }
  assert.deepEqual(failures, []);
});
