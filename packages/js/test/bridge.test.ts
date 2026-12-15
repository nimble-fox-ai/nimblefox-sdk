// Tests: the engine bridge (src/bridge.ts) and the two classic-script builds that carry it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createBridge } from "../src/bridge.ts";

type Msg = Record<string, any>;

function harness(sdk: Record<string, unknown>) {
  const bridge = createBridge(sdk);
  const got: Msg[] = [];
  bridge.attach((json) => got.push(JSON.parse(json)));
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { bridge, got, settle };
}

class FakeRoom {
  code = "K7QF";
  players = [{ pid: "a" }];
  #listeners = new Map<string, Set<(...a: unknown[]) => void>>();
  send(event: string, data: unknown) {
    return { sent: true, event, data };
  }
  echo(bytes: Uint8Array) {
    return bytes;
  }
  on(event: string, fn: (...a: unknown[]) => void) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event)!.add(fn);
    return () => this.#listeners.get(event)!.delete(fn);
  }
  emit(event: string, ...args: unknown[]) {
    for (const fn of this.#listeners.get(event) ?? []) fn(...args);
  }
}

test("a call answers the method's value, awaiting a promise", async () => {
  const { bridge, got, settle } = harness({ leaderboards: { submit: async (board: string, score: number) => ({ rank: 1, best: score, isBest: board === "best" }) } });
  bridge.request(1, "leaderboards", "submit", '["best", 4200]');
  await settle();
  assert.deepEqual(got, [{ id: 1, ok: true, value: { rank: 1, best: 4200, isBest: true } }]);
});

test("a refusal crosses with its code, retryable and retryAfterMs", async () => {
  const error = Object.assign(new Error("slow down"), { code: "RATE_LIMITED", retryable: true, retryAfterMs: 900 });
  const { bridge, got, settle } = harness({ leaderboards: { submit: () => Promise.reject(error) } });
  bridge.request(2, "leaderboards", "submit", '["best", 1]');
  await settle();
  assert.deepEqual(got, [{ id: 2, ok: false, error: { code: "RATE_LIMITED", message: "slow down", retryable: true, retryAfterMs: 900 } }]);
});

test("a thrown TypeError is BAD_REQUEST; unknown parts, methods and handles have their own codes", async () => {
  const { bridge, got, settle } = harness({ saves: { load() { throw new TypeError("no"); } } });
  bridge.request(1, "saves", "load", "[]");
  bridge.request(2, "nothing", "load", "[]");
  bridge.request(3, "saves", "missing", "[]");
  bridge.request(4, "#99", "send", "[]");
  bridge.request(5, "saves", "load", '{"not":"an array"}');
  await settle();
  assert.deepEqual(got.map((m) => [m.id, m.error.code]), [[1, "BAD_REQUEST"], [2, "UNKNOWN_TARGET"], [3, "UNKNOWN_METHOD"], [4, "BAD_HANDLE"], [5, "BAD_REQUEST"]]);
});

test("a property is read by naming it as the method", async () => {
  const { bridge, got, settle } = harness({ saves: { status: "synced", local: false }, version: "2.0.0" });
  bridge.request(1, "saves", "status", "");
  bridge.request(2, "", "version", "");
  await settle();
  assert.deepEqual(got, [{ id: 1, ok: true, value: "synced" }, { id: 2, ok: true, value: "2.0.0" }]);
});

test("an object with methods comes back as a handle with its plain fields, and the handle can be called", async () => {
  const room = new FakeRoom();
  const { bridge, got, settle } = harness({ mp: { createRoom: async () => room, current: () => room } });
  bridge.request(1, "mp", "createRoom", "[]");
  await settle();
  assert.deepEqual(got[0], { id: 1, ok: true, value: { $handle: "#1", props: { code: "K7QF", players: [{ pid: "a" }] } } });
  bridge.request(2, "#1", "send", '["move", {"x": 1}]');
  bridge.request(3, "mp", "current", "[]");
  await settle();
  assert.deepEqual(got[1], { id: 2, ok: true, value: { sent: true, event: "move", data: { x: 1 } } });
  assert.equal(got[2].value.$handle, "#1", "the same object keeps its handle");
});

test("bytes cross as base64 both ways, and a handle in the arguments is the object again", async () => {
  const room = new FakeRoom();
  const { bridge, got, settle } = harness({ mp: { createRoom: () => room, same: (r: unknown) => r === room } });
  bridge.request(1, "mp", "createRoom", "[]");
  await settle();
  bridge.request(2, "#1", "echo", '[{"$bytes":"AQID/w=="}]');
  bridge.request(3, "mp", "same", '[{"$handle":"#1"}]');
  await settle();
  assert.deepEqual(got[1].value, { $bytes: "AQID/w==" });
  assert.equal(got[2].value, true);
});

test("events arrive per subscription until off, and a released handle can't be called", async () => {
  const room = new FakeRoom();
  const { bridge, got, settle } = harness({ mp: { createRoom: () => room } });
  bridge.request(1, "mp", "createRoom", "[]");
  await settle();
  bridge.listen(7, "#1", "message");
  room.emit("message", { from: "a", event: "hi", data: new Uint8Array([5]) });
  bridge.unlisten(7);
  room.emit("message", { from: "a", event: "ignored" });
  assert.deepEqual(got.slice(1), [{ sub: 7, args: [{ from: "a", event: "hi", data: { $bytes: "BQ==" } }] }]);
  bridge.release("#1");
  bridge.request(2, "#1", "send", "[]");
  await settle();
  assert.equal(got.at(-1)!.error.code, "BAD_HANDLE");
});

test("an event with a method of its own (store.onPurchase) is listened to by naming the method", async () => {
  let fire: ((p: unknown) => void) | undefined;
  let stopped = false;
  const { bridge, got } = harness({ store: { onPurchase(fn: (p: unknown) => void) { fire = fn; return () => { stopped = true; }; } } });
  bridge.listen(3, "store", "onPurchase");
  fire!({ order: "o1", product: "gems_10" });
  bridge.unlisten(3);
  assert.deepEqual(got, [{ sub: 3, args: [{ order: "o1", product: "gems_10" }] }]);
  assert.equal(stopped, true);
});

test("a plain object from another realm (another frame's) is plain, not a handle", async () => {
  const foreign = vm.runInNewContext("({ rank: 2, nested: { ok: true } })");
  const { bridge, got, settle } = harness({ x: { get: () => foreign } });
  bridge.request(1, "x", "get", "[]");
  await settle();
  assert.deepEqual(got[0].value, { rank: 2, nested: { ok: true } });
});

test("a value JSON can't hold is answered as BAD_VALUE, not lost", async () => {
  const { bridge, got, settle } = harness({ x: { big: () => 10n } });
  bridge.request(1, "x", "big", "[]");
  await settle();
  assert.equal(got[0].error.code, "BAD_VALUE");
});

for (const [file, parts] of [
  ["nimblefox.global.js", ["mp", "room", "player", "saves", "data", "achievements", "leaderboards", "store", "loaded"]],
  ["nimblefox-services.global.js", ["player", "saves", "data", "achievements", "leaderboards", "loaded"]],
] as const) {
  test(`dist/${file} is a classic script that sets NimbleFoxSDK and a working NimbleFoxBridge`, async (t) => {
    let text: string;
    try {
      text = readFileSync(new URL(`../dist/${file}`, import.meta.url), "utf8");
    } catch {
      return t.skip("dist/ isn't built: npm run build");
    }
    assert.doesNotMatch(text, /^\s*(import|export)\b/m);
    const ctx: Record<string, unknown> = { TextEncoder, TextDecoder, atob, btoa, setTimeout, clearTimeout, queueMicrotask, performance, console };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(text, ctx);
    const sdk = ctx.NimbleFoxSDK as Record<string, unknown>;
    for (const part of parts) assert.ok(sdk[part], `${file} has ${part}`);
    if (file.startsWith("nimblefox-services")) assert.equal(sdk.mp, undefined, "the services build leaves multiplayer to C#");
    const got: Msg[] = [];
    const bridge = ctx.NimbleFoxBridge as ReturnType<typeof createBridge>;
    bridge.attach((json) => got.push(JSON.parse(json)));
    // Outside a frame the SDK answers at once: leaderboards are UNAVAILABLE, and saves load nothing and run in memory.
    bridge.request(1, "leaderboards", "submit", '["best", 1]');
    bridge.request(2, "saves", "load", "[]");
    await new Promise((r) => setTimeout(r, 10));
    bridge.request(3, "saves", "local", "");
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(got.find((m) => m.id === 1)!.error.code, "UNAVAILABLE");
    assert.deepEqual(got.find((m) => m.id === 2), { id: 2, ok: true, value: null });
    assert.deepEqual(got.find((m) => m.id === 3), { id: 3, ok: true, value: true });
  });
}

test("an engine that never attaches polls each answer and event in order, and \"\" when none waits", async () => {
  const listeners: ((n: number) => void)[] = [];
  const bridge = createBridge({ counter: { add: (a: number, b: number) => a + b, on: (_e: string, fn: (n: number) => void) => listeners.push(fn) } });
  assert.equal(bridge.poll(), "");
  bridge.request(1, "counter", "add", "[2, 3]");
  bridge.listen(7, "counter", "tick");
  await new Promise((r) => setTimeout(r, 0));
  listeners[0](42);
  assert.deepEqual(JSON.parse(bridge.poll()), { id: 1, ok: true, value: 5 });
  assert.deepEqual(JSON.parse(bridge.poll()), { sub: 7, args: [42] });
  assert.equal(bridge.poll(), "");
});

test("attaching later hands over what was waiting, and then nothing waits for poll", async () => {
  const bridge = createBridge({ math: { twice: (n: number) => n * 2 } });
  bridge.request(1, "math", "twice", "[4]");
  await new Promise((r) => setTimeout(r, 0));
  const got: string[] = [];
  bridge.attach((json) => got.push(json));
  bridge.request(2, "math", "twice", "[5]");
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(got.map((j) => JSON.parse(j).value), [8, 10]);
  assert.equal(bridge.poll(), "");
});
