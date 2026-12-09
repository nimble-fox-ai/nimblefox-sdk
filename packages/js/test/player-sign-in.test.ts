import test from "node:test";
import assert from "node:assert/strict";

// Tests: player sign in (nimble-player.js) against a stand-in page.

type Message = Record<string, unknown>;
type SignInResult = { signedIn: false; reason: string };
type PlayerSdk = {
  player: { get: () => Promise<unknown>; signIn: () => Promise<SignInResult> };
  saves: { load: () => Promise<unknown>; save: (value: unknown) => unknown };
};
let loads = 0;
const sdk = () =>
  import(new URL(`../src/player.js?signin=${++loads}`, import.meta.url).href) as Promise<PlayerSdk>;

const identifier = /^[A-Za-z0-9-]{8,64}$/;
type Listener = (event: unknown) => unknown;
const globals = globalThis as unknown as Record<string, unknown>;
const names = ["parent", "addEventListener", "removeEventListener", "window", "self", "top", "document"];

// A game window in a frame whose parent answers saves as keeper does (a guest's device slot) and answers
// sign-in as `signIn` says: a reply, or nothing (a success, after which the page restarts the frame).
function frameWindow(signIn: (message: Message) => Message | undefined) {
  const listeners: Listener[] = [];
  const posted: Message[] = [];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const deliver = (data: Message) => {
    for (const listener of [...listeners]) listener({ type: "message", data: structuredClone(data), source: parent, origin: "https://nimblefox.ai" });
  };
  let lease = "";
  const parent = {
    postMessage(message: unknown) {
      const m = structuredClone(message) as Message;
      posted.push(m);
      const reply = (body: Message) => setTimeout(() => deliver({ protocol: 1, session: m.session, requestId: m.requestId, ...body }), 10);
      if (m.type === "nf:save:load") {
        lease = "keeper-lease-0001";
        reply({ type: "nf:save:data", lease, data: JSON.stringify({ clicks: 1 }), schemaVersion: 1, revision: null, scope: "local", pending: false, maxBytes: 524_288 });
      } else if (m.type === "nf:save:write" || m.type === "nf:save:flush") {
        reply({ type: "nf:save:ack", seq: (m.seq as number | undefined) ?? 0, durable: "local", cloud: "not-applicable" });
      } else if (m.type === "nf:player:sign-in") {
        const answer = signIn(m);
        if (answer) reply(answer);
      }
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
  define("parent", parent);
  define("top", parent);
  define("document", { visibilityState: "visible", hidden: false, addEventListener() {}, removeEventListener() {} });
  return {
    posted,
    restore() {
      for (const name of names) {
        const descriptor = saved[name];
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globals[name];
      }
    },
  };
}
const settled = async (promise: Promise<unknown>, ms: number) =>
  Promise.race([promise.then(() => "resolved", () => "rejected"), new Promise((done) => setTimeout(() => done("pending"), ms))]);

test("signIn() posts nf:player:sign-in in the calling task, before it returns", async () => {
  const window = frameWindow(() => undefined);
  try {
    const { player } = await sdk();
    const before = window.posted.length;
    const pending = player.signIn();
    // Nothing has been awaited since the call: a message posted now was posted in the tap's own task.
    const now = window.posted.slice(before);
    assert.equal(now.length >= 1, true, "a message was posted synchronously");
    assert.equal(now[0].type, "nf:player:sign-in");
    assert.equal(now[0].protocol, 1);
    assert.match(String(now[0].session), identifier);
    assert.match(String(now[0].requestId), identifier);
    assert.equal(await settled(pending, 300), "pending", "no answer: still pending");
  } finally {
    window.restore();
  }
});

test("the save is flushed after the sign-in message, while the sheet is open, with the latest unsaved state", async () => {
  const window = frameWindow(() => undefined);
  try {
    const { player, saves } = await sdk();
    assert.deepEqual(await saves.load(), { clicks: 1 });
    saves.save({ clicks: 7 }); // debounced: not written yet
    const before = window.posted.length;
    void player.signIn();
    await new Promise((done) => setTimeout(done, 200));
    const after = window.posted.slice(before);
    const signInAt = after.findIndex((m) => m.type === "nf:player:sign-in");
    const flushAt = after.findIndex((m) => m.type === "nf:save:flush");
    assert.equal(signInAt, 0, `sign-in first: ${JSON.stringify(after.map((m) => m.type))}`);
    assert.ok(flushAt > signInAt, `a flush follows within 200 ms: ${JSON.stringify(after.map((m) => m.type))}`);
    const flush = after[flushAt];
    assert.equal(flush.lease, "keeper-lease-0001", "under the load's lease");
    const written = after.slice(0, flushAt + 1).filter((m) => typeof m.data === "string").at(-1);
    assert.ok(written, "the latest state goes with the flush or a write before it");
    assert.deepEqual(JSON.parse(written!.data as string), { clicks: 7 });
  } finally {
    window.restore();
  }
});

test("Cancel → signIn() resolves {signedIn:false, reason:'cancelled'}", async () => {
  const window = frameWindow(() => ({ type: "nf:player:result", ok: true, value: { signedIn: false, reason: "cancelled" } }));
  try {
    const { player } = await sdk();
    assert.deepEqual(await player.signIn(), { signedIn: false, reason: "cancelled" });
  } finally {
    window.restore();
  }
});

test("NEEDS_GESTURE and BUSY reject with a NimblePlayerError {code, retryable, message}, never unhandled", async () => {
  for (const code of ["NEEDS_GESTURE", "BUSY"]) {
    const window = frameWindow(() => ({ type: "nf:player:result", ok: false, error: { code, retryable: true, message: `Refused: ${code}` } }));
    try {
      const { player } = await sdk();
      await assert.rejects(player.signIn(), (error: unknown) => {
        const e = error as { name?: unknown; code?: unknown; retryable?: unknown; message?: unknown };
        assert.ok(error instanceof Error, `${code}: an Error`);
        assert.equal(e.name, "NimblePlayerError", code);
        assert.equal(e.code, code);
        assert.equal(typeof e.retryable, "boolean");
        assert.equal(typeof e.message, "string");
        return true;
      });
    } finally {
      window.restore();
    }
  }
});

test("(H4): a success gets no answer, and signIn() stays pending (the page restarts the game)", async () => {
  const window = frameWindow(() => undefined);
  try {
    const { player } = await sdk();
    assert.equal(await settled(player.signIn(), 2_500), "pending", "never resolved or rejected by the SDK itself");
  } finally {
    window.restore();
  }
});

test("a second signIn() while the first waits posts its own request and gets the page's BUSY", async () => {
  let first = true;
  const window = frameWindow(() => {
    if (first) {
      first = false;
      return undefined;
    }
    return { type: "nf:player:result", ok: false, error: { code: "BUSY", retryable: true, message: "The sheet is open." } };
  });
  try {
    const { player } = await sdk();
    void player.signIn();
    await assert.rejects(player.signIn(), (error: unknown) => (error as { code?: unknown }).code === "BUSY");
    const requests = window.posted.filter((m) => m.type === "nf:player:sign-in").map((m) => m.requestId);
    assert.equal(requests.length, 2);
    assert.notEqual(requests[0], requests[1], "each call has its own requestId");
  } finally {
    window.restore();
  }
});
