// The leaderboards, store and ready-signal modules, against a fake page that frames the game.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

type Posted = { message: Record<string, any>; target: string };
type G = Record<string | symbol, any>;
const g = globalThis as unknown as G;
let posted: Posted[];
let listeners: Set<(event: { source: unknown; data: unknown }) => void>;
let page: { postMessage(message: unknown, target: string): void };

function answer(data: Record<string, unknown>, source: unknown = page) {
  for (const listener of [...listeners]) listener({ source, data });
}

beforeEach(() => {
  posted = [];
  listeners = new Set();
  page = { postMessage: (message, target) => posted.push({ message: message as Record<string, any>, target }) };
  g.parent = page;
  g.addEventListener = (_type: string, listener: any) => listeners.add(listener);
  g.removeEventListener = (_type: string, listener: any) => listeners.delete(listener);
});

afterEach(() => {
  delete g.parent;
  delete g.addEventListener;
  delete g.removeEventListener;
  delete g.nimbleFox;
  delete g[Symbol.for("nimblefox.loaded")];
});

const { leaderboards, LeaderboardError } = await import("../src/leaderboards.ts");
const { store } = await import("../src/store.ts");
const { loaded, isFramed } = await import("../src/loaded.ts");

test("leaderboards.submit posts nf:social:submit with a requestId and resolves the page's data", async () => {
  const pending = leaderboards.submit("best", 4200, { meta: { level: 3 } });
  assert.equal(posted.length, 1);
  const { message, target } = posted[0];
  assert.equal(target, "*");
  assert.equal(message.type, "nf:social:submit");
  assert.equal(message.board, "best");
  assert.equal(message.score, 4200);
  assert.deepEqual(message.meta, { level: 3 });
  assert.equal(message.protocol, 1);
  assert.match(message.requestId, /^[A-Za-z0-9_-]{1,64}$/);
  answer({ type: "nf:social:result", requestId: "someone-else", ok: true, data: { rank: 9 } });
  answer({ type: "nf:social:result", requestId: message.requestId, ok: true, data: { rank: 1, best: 4200, isBest: true } }, {});
  answer({ type: "nf:social:result", requestId: message.requestId, ok: true, data: { rank: 2, best: 4200, isBest: true } });
  assert.deepEqual(await pending, { rank: 2, best: 4200, isBest: true });
  assert.equal(listeners.size, 0, "the listener is removed once answered");
});

test("leaderboards.get defaults to the global scope and 10 rows; a refusal rejects with the page's code", async () => {
  const pending = leaderboards.get("best");
  const { message } = posted[0];
  assert.equal(message.type, "nf:social:leaderboard");
  assert.equal(message.scope, "global");
  assert.equal(message.count, 10);
  answer({ type: "nf:social:result", requestId: message.requestId, ok: false, code: "RATE_LIMITED", retryAfterMs: 1500 });
  await assert.rejects(pending, (error: any) => error instanceof LeaderboardError && error.code === "RATE_LIMITED" && error.retryable && error.retryAfterMs === 1500);
});

test("leaderboards: bad arguments reject before anything is posted", async () => {
  await assert.rejects(leaderboards.submit("no spaces", 1), TypeError);
  await assert.rejects(leaderboards.submit("best", Number.NaN), TypeError);
  await assert.rejects(leaderboards.submit("best", 1, { meta: { text: "x".repeat(2000) } }), (error: any) => error.code === "TOO_LARGE");
  await assert.rejects(leaderboards.get("best", { scope: "yesterday" as any }), TypeError);
  await assert.rejects(leaderboards.get("best", { count: 101 }), TypeError);
  assert.equal(posted.length, 0);
});

test("leaderboards outside a frame reject at once with UNAVAILABLE", async () => {
  delete g.parent;
  await assert.rejects(leaderboards.submit("best", 1), (error: any) => error.code === "UNAVAILABLE" && error.retryable === false);
});

test("leaderboards in a frame nothing answers reject with NO_ANSWER after 5 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = leaderboards.get("best");
  t.mock.timers.tick(5000);
  await assert.rejects(pending, (error: any) => error.code === "NO_ANSWER" && error.retryable === true);
});

test("store without the page's store refuses every call as unavailable", async () => {
  assert.equal(store.available, false);
  await assert.rejects(store.products(), (error: any) => error.code === "unavailable");
  await assert.rejects(store.buy("gems_10"), (error: any) => error.code === "unavailable");
  assert.equal(typeof store.onPurchase(() => {}), "function");
});

test("store uses the page's window.nimbleFox.store, even when it arrives after the import", async () => {
  const calls: string[] = [];
  g.nimbleFox = {
    store: {
      available: true,
      products: async () => (calls.push("products"), { canBuy: true, products: [] }),
      purchases: async () => [],
      buy: async (product: string) => (calls.push(`buy ${product}`), { status: "paid" }),
      confirm: async () => undefined,
      onPurchase: () => () => {},
      onCoins: () => () => {},
    },
  };
  assert.equal(store.available, true);
  assert.deepEqual(await store.products(), { canBuy: true, products: [] });
  assert.deepEqual(await store.buy("gems_10"), { status: "paid" });
  assert.deepEqual(calls, ["products", "buy gems_10"]);
});

test("loaded posts nimble-loaded once per document, shared with the multiplayer module", async () => {
  assert.equal(isFramed(), true);
  loaded();
  loaded();
  assert.deepEqual(posted.map((p) => p.message), [{ type: "nimble-loaded" }]);
  const { createNimble } = await import("../src/multiplayer/nimble-multiplayer.ts");
  const nimble = createNimble({ global: globalThis });
  nimble.mp.loaded();
  assert.equal(posted.length, 1, "mp.loaded() after loaded() posts nothing more");
});
