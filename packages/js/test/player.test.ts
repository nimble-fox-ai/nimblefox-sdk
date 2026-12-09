import test from "node:test";
import assert from "node:assert/strict";

// Tests: player (nimble-player.js) against a stand-in page.

type PlayerValue = { id: string | null; name: string; guest: boolean; canSignIn: boolean; local?: boolean };
type PlayerSdk = { player: { get: () => Promise<PlayerValue> } };
let loads = 0;
// A fresh copy of the module each time, after the fake window is in place, so an SDK that reads the window when it is
// loaded and one that reads it at each call are both tested.
const sdk = () =>
  import(new URL(`../src/player.js?fresh=${++loads}`, import.meta.url).href) as Promise<PlayerSdk>;

const identifier = /^[A-Za-z0-9-]{8,64}$/;
type Listener = (event: MessageEvent) => unknown;
type Posted = { message: Record<string, unknown>; targetOrigin: string };
const globals = globalThis as unknown as Record<string, unknown>;
const names = ["parent", "addEventListener", "removeEventListener", "window", "self", "top"];

// A window inside a frame (parent is another window) or a top window (parent is itself), or none at all (no parent).
// `delayMs` is how long the parent takes to answer (a slow cold load).
function fakeWindow(where: "frame" | "top" | "none", answer?: (message: Record<string, unknown>) => unknown, delayMs = 20) {
  const listeners: Listener[] = [];
  const posted: Posted[] = [];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const parent = {
    postMessage(message: unknown, targetOrigin: string) {
      const copy = structuredClone(message) as Record<string, unknown>;
      posted.push({ message: copy, targetOrigin });
      const reply = answer?.(copy);
      // `answer` gives one message, posted after delayMs, or {timed: [[ms, message], …]}: several, each at its own time
      // (the relay's nf:player:pending ack at once, its result later).
      const timed: [number, unknown][] =
        reply === undefined ? [] : reply && typeof reply === "object" && "timed" in reply ? (reply as { timed: [number, unknown][] }).timed : [[delayMs, reply]];
      for (const [ms, data] of timed)
        setTimeout(() => {
          for (const listener of [...listeners]) listener({ data: structuredClone(data), source: parent, origin: "https://nimblefox.ai" } as unknown as MessageEvent);
        }, ms);
    },
  };
  const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("addEventListener", (type: string, listener: Listener) => {
    if (type === "message") listeners.push(listener);
  });
  define("removeEventListener", (type: string, listener: Listener) => {
    const at = listeners.indexOf(listener);
    if (type === "message" && at >= 0) listeners.splice(at, 1);
  });
  define("window", globalThis);
  define("self", globalThis);
  if (where === "frame") {
    define("parent", parent);
    define("top", parent);
  } else if (where === "top") {
    define("parent", globalThis);
    define("top", globalThis);
  } else {
    define("parent", undefined);
    define("top", undefined);
  }
  return {
    posted,
    listeners,
    restore() {
      for (const name of names) {
        const descriptor = saved[name];
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globals[name];
      }
    },
  };
}

const timed = async <T>(work: Promise<T>) => {
  const start = performance.now();
  const value = await work;
  return { value, ms: performance.now() - start };
};
function assertStandIn(value: PlayerValue, label: string) {
  assert.deepEqual(Object.keys(value).sort(), ["canSignIn", "guest", "id", "local", "name"], label);
  assert.match(String(value.id), /^local-/, `${label}: id`);
  assert.equal(typeof value.name, "string", `${label}: name`);
  assert.ok(value.name.length > 0, `${label}: a name`);
  assert.equal(value.guest, true, `${label}: guest`);
  assert.equal(value.canSignIn, false, `${label}: canSignIn`);
  assert.equal(value.local, true, `${label}: local`);
}

test("(SDK): in a frame, player.get() posts nf:player:get {protocol:1, session, requestId} to parent and resolves the relay's value", async () => {
  const value = { id: "WM2LYECA7ARDEKH5CNPD", name: "Brave Otter", guest: false, canSignIn: false };
  const fake = fakeWindow("frame", (message) =>
    message.type === "nf:player:get"
      ? { type: "nf:player:result", protocol: 1, session: message.session, requestId: message.requestId, ok: true, value }
      : undefined,
  );
  try {
    const { player } = await sdk();
    const { value: got, ms } = await timed(player.get());
    assert.deepEqual(got, value);
    assert.ok(ms < 1_000, `resolved with the relay's answer, not the stand-in (${Math.round(ms)} ms)`);
    const asks = fake.posted.filter((post) => post.message.type === "nf:player:get");
    assert.equal(asks.length, 1, "one nf:player:get");
    assert.equal(asks[0].targetOrigin, "*", "the sandboxed frame can't name the parent's origin");
    assert.equal(asks[0].message.protocol, 1);
    assert.match(String(asks[0].message.session), identifier);
    assert.match(String(asks[0].message.requestId), identifier);
  } finally {
    fake.restore();
  }
});

test("(SDK): a guest's answer (id null) is resolved as it is", async () => {
  const value = { id: null, name: "Swift Heron", guest: true, canSignIn: true };
  const fake = fakeWindow("frame", (message) =>
    message.type === "nf:player:get" ? { type: "nf:player:result", protocol: 1, session: message.session, requestId: message.requestId, ok: true, value } : undefined,
  );
  try {
    const { player } = await sdk();
    assert.deepEqual(await player.get(), value);
  } finally {
    fake.restore();
  }
});

test("in a frame with no answer, player.get() resolves the local stand-in after about 1.5 s, and never rejects", async () => {
  const fake = fakeWindow("frame");
  try {
    const { player } = await sdk();
    const { value, ms } = await timed(player.get());
    assertStandIn(value, "no answer");
    assert.ok(ms >= 1_400, `waited for an answer first (${Math.round(ms)} ms)`);
    assert.ok(ms < 2_900, `gave up within about 1.5 s, not 3 s (${Math.round(ms)} ms)`);
    assert.equal(fake.posted.filter((post) => post.message.type === "nf:player:get").length, 1, "it did ask its parent");
  } finally {
    fake.restore();
  }
});

test("(SDK): an answer to another request is ignored: still the stand-in", async () => {
  const fake = fakeWindow("frame", (message) =>
    message.type === "nf:player:get"
      ? { type: "nf:player:result", protocol: 1, session: message.session, requestId: "someone-elses-1", ok: true, value: { id: "X", name: "X", guest: false, canSignIn: false } }
      : undefined,
  );
  try {
    const { player } = await sdk();
    assertStandIn(await player.get(), "another request's answer");
  } finally {
    fake.restore();
  }
});

for (const where of ["top", "none"] as const)
  test(`outside a frame (${where === "top" ? "a top window" : "no window at all"}), player.get() resolves the local stand-in at once and posts nothing`, async () => {
    const fake = fakeWindow(where);
    try {
      const { player } = await sdk();
      const { value, ms } = await timed(player.get());
      assertStandIn(value, where);
      assert.ok(ms < 1_000, `at once (${Math.round(ms)} ms)`);
      assert.deepEqual(fake.posted, [], "nothing posted");
    } finally {
      fake.restore();
    }
  });

// ---- on the real game page, no fake identity ----

// Design: the player's in-frame store script (storeScriptFor) sets
// window.nimbleFox.store.available: true on the Nimble Fox game page, false in an embed's entry, and nothing elsewhere.
// With it true and a relay there (it acks with nf:player:pending, follow-up), player.get() never resolves the
// stand-in: an error answer rejects at once with a retryable NimblePlayerError carrying the server's code; an ack and
// then no answer rejects at about 15 s with UNAVAILABLE (retryable). With no relay (no ack, no answer), and with the
// marker false or absent, the stand-in stays (the decision table below). The marker is in place before the module loads, so an SDK that reads
// it when loaded and one that reads it at each call are both tested. Real time, as tests and use.
function storeMarker(available: boolean | undefined) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "nimbleFox");
  if (available === undefined) delete globals.nimbleFox;
  else Object.defineProperty(globalThis, "nimbleFox", { value: { store: { version: 1, available } }, configurable: true, writable: true });
  return () => {
    if (saved) Object.defineProperty(globalThis, "nimbleFox", saved);
    else delete globals.nimbleFox;
  };
}
type PlayerError = Error & { code?: unknown; retryable?: unknown };
// player.get() rejected: the reason, and when.
async function rejection(work: Promise<unknown>) {
  const start = performance.now();
  try {
    const value = await work;
    assert.fail(`player.get() resolved ${JSON.stringify(value)}; it must reject on the game page`);
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    return { error: error as PlayerError, ms: performance.now() - start };
  }
}
function assertPlayerError(error: PlayerError, code: string, label: string) {
  assert.ok(error instanceof Error, `${label}: an Error`);
  assert.equal(error.name, "NimblePlayerError", `${label}: name`);
  assert.equal(error.code, code, `${label}: code`);
}
const refusal = (code: string, retryable: boolean) => (message: Record<string, unknown>) =>
  message.type === "nf:player:get"
    ? { type: "nf:player:result", protocol: 1, session: message.session, requestId: message.requestId, ok: false, error: { code, retryable, message: `Refused: ${code}` } }
    : undefined;
// The page's relay: nf:player:pending for the request at once, then `result` at `resultMs` (or
// never, when `result` is undefined). `ackFor` acks another request's ID instead.
const ack = (message: Record<string, unknown>, requestId = message.requestId) => ({ type: "nf:player:pending", protocol: 1, session: message.session, requestId });
const relayed =
  (result?: (message: Record<string, unknown>) => unknown, resultMs = 20, ackFor?: string) =>
  (message: Record<string, unknown>) =>
    message.type === "nf:player:get"
      ? { timed: [[5, ack(message, ackFor ?? message.requestId)], ...(result ? [[resultMs, result(message)]] : [])] }
      : undefined;

for (const [code, why] of [["RATE_LIMITED", "the route's 429"], ["SERVER_ERROR", "the route's 503"], ["NETWORK", "the relay's fetch failed"]] as const)
  test(`on the game page (store marker true), an error answer (${code}, ${why}) after the relay's ack, rejects player.get() at once with a retryable NimblePlayerError carrying that code, never the stand-in`, async () => {
    const restoreMarker = storeMarker(true);
    const fake = fakeWindow("frame", relayed(refusal(code, true)));
    try {
      const { player } = await sdk();
      const { error, ms } = await rejection(player.get());
      assertPlayerError(error, code, code);
      assert.equal(error.retryable, true, `${code}: retryable`);
      assert.ok(ms < 1_000, `at once, not after a wait (${Math.round(ms)} ms)`);
      assert.equal(fake.posted.filter((post) => post.message.type === "nf:player:get").length, 1, "it asked once");
    } finally {
      fake.restore();
      restoreMarker();
    }
  });

test("on the game page (store marker true), a refusal the server doesn't mark retryable (NOT_ALLOWED) also rejects with its code, never the stand-in", async () => {
  const restoreMarker = storeMarker(true);
  const fake = fakeWindow("frame", refusal("NOT_ALLOWED", false));
  try {
    const { player } = await sdk();
    const { error } = await rejection(player.get());
    assertPlayerError(error, "NOT_ALLOWED", "NOT_ALLOWED");
  } finally {
    fake.restore();
    restoreMarker();
  }
});

test("on the game page (store marker true), the relay's nf:player:pending ack and then no result: player.get() waits past 1.5 s and rejects at about 15 s with UNAVAILABLE (retryable), never the stand-in", { timeout: 30_000 }, async () => {
  const restoreMarker = storeMarker(true);
  const fake = fakeWindow("frame", relayed());
  try {
    const { player } = await sdk();
    const { error, ms } = await rejection(player.get());
    assertPlayerError(error, "UNAVAILABLE", "no answer");
    assert.equal(error.retryable, true, "retryable");
    assert.ok(ms >= 14_500, `waited about 15 s, not the stand-in's 1.5 s (${Math.round(ms)} ms)`);
    assert.ok(ms < 17_000, `gave up at about 15 s (${Math.round(ms)} ms)`);
    assert.equal(fake.posted.filter((post) => post.message.type === "nf:player:get").length, 1, "it asked once");
  } finally {
    fake.restore();
    restoreMarker();
  }
});

test("on the game page (store marker true), the relay acks at once and its answer comes after 3 s (a slow cold load): player.get() resolves that answer", { timeout: 30_000 }, async () => {
  const value = { id: "WM2LYECA7ARDEKH5CNPD", name: "Brave Otter", guest: false, canSignIn: false };
  const restoreMarker = storeMarker(true);
  const fake = fakeWindow(
    "frame",
    relayed((message) => ({ type: "nf:player:result", protocol: 1, session: message.session, requestId: message.requestId, ok: true, value }), 3_000),
  );
  try {
    const { player } = await sdk();
    const { value: got, ms } = await timed(player.get());
    assert.deepEqual(got, value, "the real player, not the stand-in");
    assert.ok(ms >= 2_900, `the late answer (${Math.round(ms)} ms)`);
  } finally {
    fake.restore();
    restoreMarker();
  }
});

for (const marker of [false, undefined])
  test(`store marker ${marker === undefined ? "absent" : "false (an embed)"}, in a frame with no answer: the 1.5 s stand-in, unchanged`, async () => {
    const restoreMarker = storeMarker(marker);
    const fake = fakeWindow("frame");
    try {
      const { player } = await sdk();
      const { value, ms } = await timed(player.get());
      assertStandIn(value, `marker ${marker}`);
      assert.ok(ms >= 1_400, `waited for an answer first (${Math.round(ms)} ms)`);
      assert.ok(ms < 2_900, `gave up within about 1.5 s (${Math.round(ms)} ms)`);
    } finally {
      fake.restore();
      restoreMarker();
    }
  });

test("store marker true but outside a frame (a top window): the stand-in at once, posting nothing", async () => {
  const restoreMarker = storeMarker(true);
  const fake = fakeWindow("top");
  try {
    const { player } = await sdk();
    const { value, ms } = await timed(player.get());
    assertStandIn(value, "top window");
    assert.ok(ms < 1_000, `at once (${Math.round(ms)} ms)`);
    assert.deepEqual(fake.posted, [], "nothing posted");
  } finally {
    fake.restore();
    restoreMarker();
  }
});

// The SDK's decision: in a frame, it waits for the first of nf:player:pending or
// nf:player:result for its requestId. Neither within 1.5 s means no relay (off, an undeclared version, an embed): the
// stand-in, whatever the marker. An ack means a relay is working on it: wait up to 15 s from the call; then, with the
// marker true, reject UNAVAILABLE, and otherwise the stand-in.

test("on the game page (store marker true) with no relay (no ack and no answer: the switch off, an undeclared version), player.get() resolves the stand-in at about 1.5 s", async () => {
  const restoreMarker = storeMarker(true);
  const fake = fakeWindow("frame");
  try {
    const { player } = await sdk();
    const { value, ms } = await timed(player.get());
    assertStandIn(value, "no relay on the game page");
    assert.ok(ms >= 1_400, `waited for an answer first (${Math.round(ms)} ms)`);
    assert.ok(ms < 2_900, `gave up within about 1.5 s (${Math.round(ms)} ms)`);
  } finally {
    fake.restore();
    restoreMarker();
  }
});

test("on the game page (store marker true), an ack for another request doesn't count: the stand-in at about 1.5 s", async () => {
  const restoreMarker = storeMarker(true);
  const fake = fakeWindow("frame", relayed(undefined, 20, "someone-elses-1"));
  try {
    const { player } = await sdk();
    const { value, ms } = await timed(player.get());
    assertStandIn(value, "another request's ack");
    assert.ok(ms >= 1_400 && ms < 2_900, `about 1.5 s (${Math.round(ms)} ms)`);
  } finally {
    fake.restore();
    restoreMarker();
  }
});

for (const marker of [false, undefined])
  test(`store marker ${marker === undefined ? "absent" : "false"}, the relay's ack and then no result: player.get() waits up to about 15 s, then resolves the stand-in`, { timeout: 30_000 }, async () => {
    const restoreMarker = storeMarker(marker);
    const fake = fakeWindow("frame", relayed());
    try {
      const { player } = await sdk();
      const { value, ms } = await timed(player.get());
      assertStandIn(value, `marker ${marker}, acked`);
      assert.ok(ms >= 14_500, `an ack means a relay: waited about 15 s, not 1.5 s (${Math.round(ms)} ms)`);
      assert.ok(ms < 17_000, `gave up at about 15 s (${Math.round(ms)} ms)`);
    } finally {
      fake.restore();
      restoreMarker();
    }
  });

// ---- "not served" is the off path ----

// Design: with the switch turned off or the operator's pause while the page is open, the relay answers ok:false
// with code NOT_SERVED. The SDK treats it as no relay: the stand-in, whatever the marker, never a rejection.
for (const marker of [true, false, undefined])
  test(`store marker ${marker ?? "absent"}, the relay's ack then a NOT_SERVED answer: player.get() resolves the stand-in at once, never a rejection`, async () => {
    const restoreMarker = storeMarker(marker);
    const fake = fakeWindow("frame", relayed(refusal("NOT_SERVED", false)));
    try {
      const { player } = await sdk();
      let value: PlayerValue | undefined;
      let rejected: unknown;
      const start = performance.now();
      await player.get().then((got) => (value = got), (error) => (rejected = error));
      const ms = performance.now() - start;
      assert.equal(rejected, undefined, `not a rejection: ${(rejected as PlayerError | undefined)?.code}`);
      assertStandIn(value!, `marker ${marker}`);
      assert.ok(ms < 1_000, `at once, not after a wait (${Math.round(ms)} ms)`);
    } finally {
      fake.restore();
      restoreMarker();
    }
  });
