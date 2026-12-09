import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

// Tests: player saves (nimble-player.js) against a stand-in page.

type Status = "synced" | "local" | "waiting" | "blocked";
type StatusEvent = { status: Status; code: string | null };
type Saves = {
  load: () => Promise<unknown>;
  save: (value: unknown) => unknown;
  readonly status: Status;
  readonly code: string | null;
  readonly local: boolean;
  on: (event: "status", listener: (value: StatusEvent) => void) => () => void;
};
let loads = 0;
// A fresh copy of the module each time, after the fake window is in place: a new document.
async function sdk(): Promise<Saves> {
  const module = (await import(new URL(`../src/player.js?saves=${++loads}`, import.meta.url).href)) as { saves?: Saves };
  assert.ok(module.saves && typeof module.saves === "object", "nimble-player.js exports `saves`");
  return module.saves;
}

const identifier = /^[A-Za-z0-9-]{8,64}$/;
const maxBytes = 524_288;
const utf8 = (text: string) => new TextEncoder().encode(text).length;
type Message = Record<string, unknown>;
type Listener = (event: unknown) => unknown;
type Posted = { message: Message; targetOrigin: string; at: number };

// ---- The parent: a hand-written keeper stub (SPEC.md B2) ----

// One device slot that survives reloads, and the keeper of the current document. `scope` is "local" for a guest (or a
// member while cloud is off) and "cloud" for a member. `script` may answer a message in place of the stub.
class Keeper {
  slot: { data: string | null; schemaVersion: number | null } = { data: null, schemaVersion: null };
  scope: "local" | "cloud";
  pending: boolean;
  session?: string;
  lease?: string;
  seq = 0;
  leases = 0;
  script?: (message: Message, reply: (body: Message) => Message) => Message[] | undefined;
  constructor({ scope = "local", pending = false, data = null as string | null } = {}) {
    this.scope = scope as "local" | "cloud";
    this.pending = pending;
    if (data !== null) this.slot = { data, schemaVersion: 1 };
  }
  answer(m: Message): Message[] {
    if (typeof m.session !== "string" || !identifier.test(m.session) || typeof m.requestId !== "string" || !identifier.test(m.requestId)) return [];
    const reply = (body: Message) => ({ protocol: 1, session: m.session, requestId: m.requestId, ...body });
    const scripted = this.script?.(m, reply);
    if (scripted) return scripted;
    const error = (code: string, retryable = false) => [reply({ type: "nf:save:error", code, retryable, message: `Stub refused: ${code}` })];
    if (m.protocol !== 1) return error("UNSUPPORTED_PROTOCOL");
    if (m.type === "nf:save:load") {
      if (this.session !== m.session) {
        this.session = m.session as string;
        this.lease = `keeper-lease-${String(++this.leases).padStart(4, "0")}`;
        this.seq = 0;
      }
      return [reply({
        type: "nf:save:data", lease: this.lease, data: this.slot.data, schemaVersion: this.slot.schemaVersion,
        revision: this.scope === "cloud" ? "cloud-revision-0001" : null, scope: this.scope, pending: this.pending, maxBytes,
      })];
    }
    if (m.type !== "nf:save:write" && m.type !== "nf:save:flush") return [];
    if (m.session !== this.session || m.lease !== this.lease) return error("LEASE");
    if (m.type === "nf:save:write" || m.data !== undefined) {
      if (typeof m.data !== "string" || !Number.isSafeInteger(m.seq) || (m.seq as number) < 1 || !Number.isSafeInteger(m.schemaVersion) || (m.schemaVersion as number) < 1) return error("BAD_REQUEST");
      if (utf8(m.data) > maxBytes) return error("TOO_LARGE");
      try { JSON.parse(m.data); } catch { return error("BAD_JSON"); }
      if ((m.seq as number) <= this.seq) return error("STALE_SEQUENCE");
      this.slot = { data: m.data, schemaVersion: m.schemaVersion as number };
      this.seq = m.seq as number;
    }
    return [reply({ type: "nf:save:ack", seq: this.seq, durable: "local", cloud: this.scope === "cloud" ? "pending" : "not-applicable" })];
  }
}

// ---- The game's window ----

const names = ["parent", "addEventListener", "removeEventListener", "window", "self", "top", "document"];
const globals = globalThis as unknown as Record<string, unknown>;

// A window inside a frame whose parent is `keeper` (or a parent nothing answers), a top window, or none at all. Its
// document's visibilitychange reaches listeners on the document and on the window, as it bubbles in a browser.
function fakeWindow(where: "frame" | "top" | "none", keeper?: Keeper) {
  const listeners = new Map<string, Listener[]>();
  const documentListeners = new Map<string, Listener[]>();
  const posted: Posted[] = [];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const add = (map: Map<string, Listener[]>) => (type: string, listener: Listener) => { map.set(type, [...(map.get(type) ?? []), listener]); };
  const remove = (map: Map<string, Listener[]>) => (type: string, listener: Listener) => { map.set(type, (map.get(type) ?? []).filter((l) => l !== listener)); };
  const fire = (map: Map<string, Listener[]>, type: string, event: unknown) => { for (const listener of [...(map.get(type) ?? [])]) listener(event); };
  const document = { visibilityState: "visible", hidden: false, addEventListener: add(documentListeners), removeEventListener: remove(documentListeners) };
  const parent = {
    postMessage(message: unknown, targetOrigin: string) {
      const copy = structuredClone(message) as Message;
      posted.push({ message: copy, targetOrigin, at: performance.now() });
      const replies = keeper?.answer(structuredClone(copy)) ?? [];
      if (replies.length) setTimeout(() => { for (const reply of replies) deliver(reply); }, 10);
    },
  };
  // A message from the parent (or, with `source`, from another window).
  const deliver = (data: Message, source: unknown = parent) =>
    fire(listeners, "message", { type: "message", data: structuredClone(data), source, origin: "https://nimblefox.ai" });
  const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("addEventListener", add(listeners));
  define("removeEventListener", remove(listeners));
  define("window", globalThis);
  define("self", globalThis);
  define("document", document);
  if (where === "frame") { define("parent", parent); define("top", parent); }
  else if (where === "top") { define("parent", globalThis); define("top", globalThis); }
  else { define("parent", undefined); define("top", undefined); }
  return {
    posted,
    deliver,
    saves: () => posted.filter((p) => String(p.message.type).startsWith("nf:save:")).map((p) => p.message),
    of: (type: string) => posted.filter((p) => p.message.type === type).map((p) => p.message),
    pagehide() { fire(listeners, "pagehide", { type: "pagehide", persisted: false }); },
    hide() {
      document.visibilityState = "hidden"; document.hidden = true;
      const event = { type: "visibilitychange", target: document };
      fire(documentListeners, "visibilitychange", event);
      fire(listeners, "visibilitychange", event);
    },
    restore() {
      for (const name of names) {
        const descriptor = saved[name];
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globals[name];
      }
    },
  };
}
type Fake = ReturnType<typeof fakeWindow>;

// Runs `body` with a fresh document of the SDK in `where`, restoring the globals after.
async function inDocument<T>(where: "frame" | "top" | "none", keeper: Keeper | undefined, body: (saves: Saves, fake: Fake) => Promise<T>) {
  const fake = fakeWindow(where, keeper);
  try {
    return await body(await sdk(), fake);
  } finally {
    fake.restore();
  }
}
async function until(check: () => boolean, message: string, ms = 3_000) {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) { if (check()) return; await delay(20); }
  assert.fail(message);
}
// Unhandled rejections while `body` runs (errors go to status, never unhandled).
async function noUnhandled(body: () => Promise<void>) {
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", listener);
  try {
    await body();
    await delay(50);
  } finally {
    process.off("unhandledRejection", listener);
  }
  assert.deepEqual(unhandled.map(String), [], "no unhandled rejection");
}
const saveTypes = ["nf:save:load", "nf:save:write", "nf:save:flush"];
// A posted message with its data parsed, for comparing with a golden message.
const parsed = (m: Message) => (typeof m.data === "string" ? { ...m, data: JSON.parse(m.data) } : m);

// A save with nested values, Unicode and every JSON type.
const progress = { level: 7, name: "Åsa 🦊", items: ["sword", "map"], stats: { hp: 12.5, alive: true, boss: null }, flags: [] };

// ---- the wire, exactly protocol 1 ----

test("(SDK wire): saves.load() posts exactly {type:'nf:save:load', protocol:1, session, requestId} to parent with target '*', and resolves the parsed save", async () => {
  const keeper = new Keeper({ data: '{"level":3,"name":"Åsa"}' });
  await inDocument("frame", keeper, async (saves, fake) => {
    assert.deepEqual(await saves.load(), { level: 3, name: "Åsa" });
    const [load] = fake.posted;
    assert.equal(fake.posted.length, 1, "one message");
    assert.equal(load.targetOrigin, "*", "the sandboxed frame can't name the parent's origin");
    assert.match(String(load.message.session), identifier, "session: 8–64 letters, digits or hyphens");
    assert.match(String(load.message.requestId), identifier, "requestId: 8–64 letters, digits or hyphens");
    // Golden, from B2 "Load before boot".
    assert.deepEqual(load.message, { type: "nf:save:load", protocol: 1, session: load.message.session, requestId: load.message.requestId });
    assert.equal(saves.status, "local", "a guest's device slot (scope local)");
    assert.equal(saves.code, null);
    assert.equal(saves.local, false, "a keeper answered: not the in-memory stand-in");
  });
});

test("a confirmed empty slot (data null) loads as null", async () => {
  await inDocument("frame", new Keeper(), async (saves) => {
    assert.equal(await saves.load(), null);
  });
});

test("(SDK wire): saves.save(obj) sends one nf:save:write {type, protocol:1, session, requestId, lease, seq:1, schemaVersion:1, data} with the load's session and lease", async () => {
  const keeper = new Keeper();
  await inDocument("frame", keeper, async (saves, fake) => {
    await saves.load();
    saves.save({ clicks: 1, items: ["sword"] });
    await until(() => fake.of("nf:save:write").length > 0, "a write is sent", 2_500);
    await delay(300);
    const [load] = fake.of("nf:save:load");
    const writes = fake.posted.filter((p) => p.message.type === "nf:save:write");
    assert.equal(writes.length, 1, "one write");
    assert.equal(writes[0].targetOrigin, "*");
    const write = writes[0].message;
    assert.match(String(write.requestId), identifier);
    assert.notEqual(write.requestId, load.requestId, "a unique requestId per operation");
    assert.equal(typeof write.data, "string", "data is JSON text");
    // Golden, from B2 "Write and acknowledge": seq starts at 1; schemaVersion 1; the lease the load's reply gave.
    assert.deepEqual(parsed(write), {
      type: "nf:save:write", protocol: 1, session: load.session, requestId: write.requestId,
      lease: "keeper-lease-0001", seq: 1, schemaVersion: 1, data: { clicks: 1, items: ["sword"] },
    });
    assert.deepEqual(JSON.parse(keeper.slot.data!), { clicks: 1, items: ["sword"] }, "the keeper stored it");
    await until(() => saves.status === "local", "acknowledged on the device: local");
  });
});

test("a guest's save, a reload (a new document), then load() gives a deep-equal object (device, scope local)", async () => {
  const keeper = new Keeper({ scope: "local" });
  let first: unknown;
  await inDocument("frame", keeper, async (saves, fake) => {
    assert.equal(await saves.load(), null, "a fresh slot");
    saves.save(progress);
    await until(() => keeper.slot.data !== null, "the save reaches the keeper", 2_500);
    first = fake.of("nf:save:load")[0].session;
  });
  await inDocument("frame", keeper, async (saves, fake) => {
    assert.deepEqual(await saves.load(), progress);
    assert.notEqual(fake.of("nf:save:load")[0].session, first, "a new document has a new session");
    assert.equal(saves.status, "local");
  });
});

test("a member's save, a reload, then load() gives a deep-equal object (cloud: waiting, then synced)", async () => {
  const keeper = new Keeper({ scope: "cloud" });
  await inDocument("frame", keeper, async (saves, fake) => {
    assert.equal(await saves.load(), null);
    assert.equal(saves.status, "synced", "scope cloud, pending false");
    saves.save(progress);
    await until(() => keeper.slot.data !== null, "the save reaches the keeper", 2_500);
    await until(() => saves.status === "waiting", "acknowledged with cloud:'pending': waiting");
    const [write] = fake.of("nf:save:write");
    fake.deliver({ type: "nf:save:status", protocol: 1, session: write.session, lease: write.lease, seq: write.seq, state: "synced", revision: "cloud-revision-0002" });
    await until(() => saves.status === "synced", "nf:save:status synced: synced");
  });
  await inDocument("frame", keeper, async (saves) => {
    assert.deepEqual(await saves.load(), progress);
    assert.equal(saves.status, "synced");
  });
});

test("a later load() in the same page gives the latest value passed to save()", async () => {
  await inDocument("frame", new Keeper({ data: '{"clicks":1}' }), async (saves, fake) => {
    assert.deepEqual(await saves.load(), { clicks: 1 });
    saves.save({ clicks: 2 });
    assert.deepEqual(await saves.load(), { clicks: 2 });
    // Nothing left unsent to leak into the next test's window.
    await until(() => fake.of("nf:save:write").length > 0, "the save is written", 2_500);
  });
});

test("(SDK wire): a reply from a window other than parent, or for another requestId, is ignored", async () => {
  const keeper = new Keeper({ data: '{"real":true}' });
  keeper.script = (m, reply) => {
    if (m.type !== "nf:save:load") return undefined;
    // A forged answer for the same request from another window, and the parent's answer to another request, first.
    setTimeout(() => fake.deliver({ ...reply({ type: "nf:save:data", lease: "forged-lease-0001", data: '{"forged":true}', schemaVersion: 1, revision: null, scope: "local", pending: false, maxBytes }) }, { postMessage() {} }), 0);
    setTimeout(() => fake.deliver({ ...reply({ type: "nf:save:data", lease: "other-lease-0001", data: '{"other":true}', schemaVersion: 1, revision: null, scope: "local", pending: false, maxBytes }), requestId: "someone-elses-1" }), 2);
    return undefined;
  };
  const fake = fakeWindow("frame", keeper);
  try {
    const saves = await sdk();
    assert.deepEqual(await saves.load(), { real: true });
    saves.save({ n: 1 });
    await until(() => fake.of("nf:save:write").length > 0, "a write is sent", 2_500);
    assert.equal(fake.of("nf:save:write")[0].lease, "keeper-lease-0001", "the parent's lease, not the forged one");
  } finally {
    fake.restore();
  }
});

test("the wrapper posts nothing but nf:save:* — one session for the document, a unique requestId per operation, target '*'", async () => {
  await inDocument("frame", new Keeper(), async (saves, fake) => {
    await saves.load();
    saves.save({ a: 1 });
    await delay(1_600);
    saves.save({ a: 2 });
    fake.pagehide();
    await delay(1_600);
    const types = fake.posted.map((p) => p.message.type);
    assert.ok(types.length >= 3, `load, a write and a flush (${types.join(", ")})`);
    assert.deepEqual(types.filter((type) => !saveTypes.includes(String(type))), [], "no other message type (no nf:player:*)");
    assert.deepEqual([...new Set(fake.posted.map((p) => p.targetOrigin))], ["*"]);
    assert.equal(new Set(fake.posted.map((p) => p.message.session)).size, 1, "one session per document");
    assert.equal(new Set(fake.posted.map((p) => p.message.requestId)).size, fake.posted.length, "a unique requestId per operation");
    const seqs = fake.posted.filter((p) => p.message.data !== undefined).map((p) => p.message.seq as number);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), "seq increases");
    assert.equal(new Set(seqs).size, seqs.length, "strictly");
  });
});

// ---- Debounce (1 s) and flush on hide ----

test("(debounce): several save() calls within 1 s give one nf:save:write carrying the last value", async () => {
  const keeper = new Keeper();
  await inDocument("frame", keeper, async (saves, fake) => {
    await saves.load();
    for (let clicks = 1; clicks <= 6; clicks++) {
      saves.save({ clicks });
      await delay(100);
    }
    await delay(2_000);
    const writes = fake.of("nf:save:write");
    assert.equal(writes.length, 1, `one write for six saves within 1 s (${writes.length})`);
    assert.deepEqual(JSON.parse(String(writes[0].data)), { clicks: 6 }, "the last value");
    assert.deepEqual(JSON.parse(keeper.slot.data!), { clicks: 6 });
  });
});

test("(debounce): under continuous save() calls, writes still go about once a second, and the last value is written within 1.5 s of the last call", async () => {
  await inDocument("frame", new Keeper(), async (saves, fake) => {
    await saves.load();
    let clicks = 0;
    const started = performance.now();
    while (performance.now() - started < 3_500) {
      saves.save({ clicks: ++clicks });
      await delay(100);
    }
    const during = fake.of("nf:save:write").length;
    assert.ok(during >= 2, `a value is never held much longer than 1 s: ${during} writes in 3.5 s of saving`);
    await until(() => JSON.parse(String(fake.of("nf:save:write").at(-1)?.data ?? "null"))?.clicks === clicks, "the last value is written", 1_500);
    const writes = fake.of("nf:save:write").length;
    assert.ok(writes <= 6, `at most about one write a second (${writes})`);
  });
});

test("(flush): pagehide sends nf:save:flush with the latest unsent value at once, and it isn't written again", async () => {
  const keeper = new Keeper();
  await inDocument("frame", keeper, async (saves, fake) => {
    await saves.load();
    saves.save({ clicks: 1 });
    saves.save({ clicks: 2 });
    fake.pagehide();
    await until(() => fake.of("nf:save:flush").length > 0, "a flush right away, before the 1 s debounce", 300);
    const [load] = fake.of("nf:save:load");
    const [flush] = fake.of("nf:save:flush");
    // Golden, from B2 "Flush and the close guarantee".
    assert.deepEqual(parsed(flush), {
      type: "nf:save:flush", protocol: 1, session: load.session, requestId: flush.requestId,
      lease: "keeper-lease-0001", seq: 1, schemaVersion: 1, data: { clicks: 2 },
    });
    await delay(1_600);
    assert.deepEqual(fake.saves().filter((m) => m.data !== undefined).map((m) => JSON.parse(String(m.data))), [{ clicks: 2 }], "the flushed value isn't sent again");
    fake.pagehide();
    await delay(300);
    assert.equal(fake.saves().filter((m) => m.data !== undefined).length, 1, "a pagehide with nothing unsent carries no new snapshot");
  });
  await inDocument("frame", keeper, async (saves) => {
    assert.deepEqual(await saves.load(), { clicks: 2 }, "the flushed save loads after a reload");
  });
});

test("(flush): visibilitychange to hidden sends nf:save:flush with the latest unsent value at once", async () => {
  const keeper = new Keeper();
  await inDocument("frame", keeper, async (saves, fake) => {
    await saves.load();
    saves.save({ clicks: 1 });
    await until(() => fake.of("nf:save:write").length === 1, "the first value is written", 2_500);
    saves.save({ clicks: 9 });
    fake.hide();
    await until(() => fake.of("nf:save:flush").length > 0, "a flush right away", 300);
    const [flush] = fake.of("nf:save:flush");
    assert.deepEqual(parsed(flush), {
      type: "nf:save:flush", protocol: 1, session: flush.session, requestId: flush.requestId,
      lease: "keeper-lease-0001", seq: 2, schemaVersion: 1, data: { clicks: 9 },
    });
    await until(() => JSON.parse(keeper.slot.data!).clicks === 9, "the keeper stored it");
  });
});

// ---- too large ----

// JSON text of `bytes` UTF-8 bytes: {"s":"…"} is 8 bytes around its string, and "é" is 2 bytes but 1 character, so the
// object over the limit has far fewer characters than bytes (B2: UTF-8 bytes, not JS string characters).
const sized = (bytes: number) => (bytes % 2 === 0 ? { s: "é".repeat((bytes - 8) / 2) } : { s: "a" + "é".repeat((bytes - 9) / 2) });

test("a save over 512 KiB (UTF-8 bytes) sets status blocked with code TOO_LARGE; the previous save survives a reload; no unhandled rejection", async () => {
  const keeper = new Keeper();
  const big = sized(maxBytes + 2);
  assert.equal(utf8(JSON.stringify(big)), maxBytes + 2);
  assert.ok(JSON.stringify(big).length < maxBytes, "fewer characters than the limit: only its UTF-8 bytes are over");
  await noUnhandled(async () => {
    await inDocument("frame", keeper, async (saves) => {
      const events: StatusEvent[] = [];
      saves.on("status", (value) => events.push(value));
      await saves.load();
      saves.save({ kept: 1 });
      await until(() => keeper.slot.data !== null, "the first save is stored", 2_500);
      saves.save(big);
      await until(() => saves.status === "blocked", "blocked", 3_000);
      assert.equal(saves.code, "TOO_LARGE");
      assert.deepEqual(events.at(-1), { status: "blocked", code: "TOO_LARGE" }, "listeners hear it");
      assert.deepEqual(JSON.parse(keeper.slot.data!), { kept: 1 }, "the previous save is kept");
      assert.deepEqual(await saves.load(), { kept: 1 }, "and loads in this page");
    });
  });
  await inDocument("frame", keeper, async (saves) => {
    assert.deepEqual(await saves.load(), { kept: 1 }, "and after a reload");
  });
});

test("exactly 512 KiB (524,288 UTF-8 bytes) is saved; after TOO_LARGE the next save that fits is written and leaves blocked", async () => {
  const keeper = new Keeper();
  const limit = sized(maxBytes);
  assert.equal(utf8(JSON.stringify(limit)), maxBytes);
  await noUnhandled(async () => {
    await inDocument("frame", keeper, async (saves) => {
      await saves.load();
      saves.save(limit);
      await until(() => keeper.slot.data !== null, "the save at the limit is stored", 2_500);
      assert.deepEqual(JSON.parse(keeper.slot.data!), limit);
      await until(() => saves.status === "local", "acknowledged: local");
      saves.save(sized(maxBytes + 1));
      await until(() => saves.status === "blocked" && saves.code === "TOO_LARGE", "one byte over is TOO_LARGE", 3_000);
      saves.save({ small: true });
      await until(() => keeper.slot.data === '{"small":true}', "the next save that fits is written", 2_500);
      await until(() => saves.status === "local", "and the status leaves blocked");
      assert.equal(saves.code, null);
    });
  });
});

test("in memory (outside a frame) too, a save over 512 KiB is blocked TOO_LARGE and the previous save stays; no unhandled rejection", async () => {
  await noUnhandled(async () => {
    await inDocument("top", undefined, async (saves, fake) => {
      await saves.load();
      saves.save({ kept: 2 });
      saves.save(sized(maxBytes + 2));
      await until(() => saves.status === "blocked" && saves.code === "TOO_LARGE", "blocked TOO_LARGE", 3_000);
      assert.deepEqual(await saves.load(), { kept: 2 });
      assert.deepEqual(fake.posted, [], "nothing posted");
    });
  });
});

// ---- The status mapping (contract:) ----

type Case = { name: string; keeper?: { scope?: "local" | "cloud"; pending?: boolean }; ack?: string; status?: Message; error?: Message; status2?: Status; code?: string | null };
const cases: Case[] = [
  { name: "load reply scope local", keeper: { scope: "local" }, status2: "local", code: null },
  { name: "load reply scope cloud, pending false", keeper: { scope: "cloud" }, status2: "synced", code: null },
  { name: "load reply scope cloud, pending true", keeper: { scope: "cloud", pending: true }, status2: "waiting" },
  { name: "ack cloud not-applicable", ack: "not-applicable", status2: "local", code: null },
  { name: "ack cloud pending", keeper: { scope: "cloud" }, ack: "pending", status2: "waiting" },
  { name: "ack cloud synced", keeper: { scope: "cloud" }, ack: "synced", status2: "synced", code: null },
  { name: "nf:save:status synced", keeper: { scope: "cloud", pending: true }, status: { state: "synced", revision: "cloud-revision-0002" }, status2: "synced", code: null },
  { name: "nf:save:status pending", keeper: { scope: "cloud" }, status: { state: "pending" }, status2: "waiting" },
  { name: "nf:save:status offline", keeper: { scope: "cloud" }, status: { state: "offline" }, status2: "waiting" },
  { name: "nf:save:status blocked CONFLICT", keeper: { scope: "cloud" }, status: { state: "blocked", code: "CONFLICT" }, status2: "blocked", code: "CONFLICT" },
  { name: "nf:save:status blocked CLOUD_LIMIT", keeper: { scope: "cloud" }, status: { state: "blocked", code: "CLOUD_LIMIT" }, status2: "blocked", code: "CLOUD_LIMIT" },
  { name: "nf:save:status blocked CLOUD_OFF", keeper: { scope: "cloud" }, status: { state: "blocked", code: "CLOUD_OFF" }, status2: "blocked", code: "CLOUD_OFF" },
  { name: "nf:save:status blocked AUTH_CHANGED", keeper: { scope: "cloud" }, status: { state: "blocked", code: "AUTH_CHANGED" }, status2: "blocked", code: "AUTH_CHANGED" },
  ...["CONFLICT", "LEASE", "AUTH_CHANGED", "STORAGE_UNAVAILABLE", "LOCAL_QUOTA", "BAD_JSON", "BAD_REQUEST", "STALE_SEQUENCE"].map(
    (code): Case => ({ name: `nf:save:error ${code} on a write`, error: { code, retryable: ["STORAGE_UNAVAILABLE", "LOCAL_QUOTA"].includes(code) }, status2: "blocked", code }),
  ),
];
for (const c of cases)
  test(`(status mapping): ${c.name} → ${c.status2}${c.code ?` ${c.code}` : ""}`, async () => {
    const keeper = new Keeper(c.keeper);
    if (c.ack || c.error)
      keeper.script = (m, reply) => {
        if (m.type !== "nf:save:write" && m.type !== "nf:save:flush") return undefined;
        if (c.error) return [reply({ type: "nf:save:error", message: "Scripted", ...c.error })];
        return [reply({ type: "nf:save:ack", seq: m.seq, durable: "local", cloud: c.ack })];
      };
    await noUnhandled(async () => {
      await inDocument("frame", keeper, async (saves, fake) => {
        const events: StatusEvent[] = [];
        const off = saves.on("status", (value) => events.push(value));
        assert.equal(typeof off, "function", "on() returns a function that removes the listener");
        await saves.load();
        if (c.ack || c.error) {
          saves.save({ step: 1 });
          await until(() => fake.of("nf:save:write").length + fake.of("nf:save:flush").length > 0, "a write is sent", 2_500);
        }
        if (c.status) {
          const [load] = fake.of("nf:save:load");
          // An event for another session is not this document's.
          if (c.status2 !== "blocked") {
            fake.deliver({ type: "nf:save:status", protocol: 1, session: "another-session-1", lease: "keeper-lease-0001", seq: 1, state: "blocked", code: "CONFLICT" });
            await delay(60);
            assert.notEqual(saves.status, "blocked", "another session's status is ignored");
          }
          fake.deliver({ type: "nf:save:status", protocol: 1, session: load.session, lease: "keeper-lease-0001", seq: 1, ...c.status });
        }
        await until(() => saves.status === c.status2, `status ${c.status2} (is ${saves.status})`);
        if (c.code !== undefined) assert.equal(saves.code, c.code, "code");
        assert.deepEqual(events.at(-1)?.status, c.status2, "listeners hear the status");
        if (c.code !== undefined) assert.equal(events.at(-1)?.code, c.code, "with its code");
        off();
        // A retryable refusal is sent again: let the retry land, so no retry outlives the test.
        keeper.script = undefined;
      });
    });
  });

test("(status): on('status') listeners stop hearing once removed", async () => {
  const keeper = new Keeper({ scope: "cloud" });
  await inDocument("frame", keeper, async (saves, fake) => {
    const heard: StatusEvent[] = [];
    await saves.load();
    const off = saves.on("status", (value) => heard.push(value));
    off();
    const [load] = fake.of("nf:save:load");
    fake.deliver({ type: "nf:save:status", protocol: 1, session: load.session, lease: "keeper-lease-0001", seq: 0, state: "offline" });
    await until(() => saves.status === "waiting", "waiting");
    assert.deepEqual(heard, []);
  });
});

test("(status): RATE_LIMITED is waiting, and the same value is sent again after retryAfterMs; its ack ends waiting", async () => {
  const keeper = new Keeper();
  let refused = 0;
  keeper.script = (m, reply) => {
    if ((m.type === "nf:save:write" || m.type === "nf:save:flush") && refused++ === 0)
      return [reply({ type: "nf:save:error", code: "RATE_LIMITED", retryable: true, retryAfterMs: 100, message: "Scripted" })];
    return undefined;
  };
  await noUnhandled(async () => {
    await inDocument("frame", keeper, async (saves, fake) => {
      await saves.load();
      saves.save({ retried: true });
      await until(() => saves.status === "waiting", "RATE_LIMITED: waiting", 2_500);
      await until(() => keeper.slot.data === '{"retried":true}', "sent again and stored", 2_000);
      await until(() => saves.status === "local", "the ack ends waiting");
      assert.ok(fake.saves().filter((m) => m.data === '{"retried":true}').length >= 2, "the same value went twice");
    });
  });
});

for (const code of ["LEASE", "CONFLICT", "AUTH_CHANGED"])
  test(`(status): after ${code} the document stops writing (B2: stop writing and load again)`, async () => {
    const keeper = new Keeper();
    keeper.script = (m, reply) => (m.type === "nf:save:write" || m.type === "nf:save:flush" ? [reply({ type: "nf:save:error", code, retryable: false, message: "Scripted" })] : undefined);
    await noUnhandled(async () => {
      await inDocument("frame", keeper, async (saves, fake) => {
        await saves.load();
        saves.save({ n: 1 });
        await until(() => saves.status === "blocked" && saves.code === code, `blocked ${code}`, 2_500);
        const sent = fake.saves().length;
        saves.save({ n: 2 });
        await delay(1_700);
        fake.pagehide();
        await delay(200);
        assert.equal(fake.saves().length, sent, "no further write or flush");
        assert.equal(saves.status, "blocked");
      });
    });
  });

test("(load failure): an nf:save:error answer to load rejects load() with its code, never resolves an empty boot; status blocked; a retry loads", async () => {
  const keeper = new Keeper({ data: '{"safe":1}' });
  let failures = 1;
  keeper.script = (m, reply) =>
    m.type === "nf:save:load" && failures-- > 0 ? [reply({ type: "nf:save:error", code: "LOAD_FAILED", retryable: true, message: "Scripted" })] : undefined;
  await noUnhandled(async () => {
    await inDocument("frame", keeper, async (saves, fake) => {
      const failed = await saves.load().then(
        (value) => assert.fail(`load() resolved ${JSON.stringify(value)} instead of rejecting`),
        (error: unknown) => error as { code?: string; retryable?: boolean },
      );
      assert.ok(failed instanceof Error, "an Error");
      assert.equal(failed.code, "LOAD_FAILED");
      assert.equal(failed.retryable, true);
      assert.equal(saves.status, "blocked");
      assert.equal(saves.code, "LOAD_FAILED");
      assert.deepEqual(await saves.load(), { safe: 1 }, "a retry posts another load and resolves its data");
      assert.equal(fake.of("nf:save:load").length, 2);
      assert.equal(saves.status, "local");
    });
  });
});

// ---- no keeper, or outside a frame: in memory ----

for (const where of ["top", "none"] as const)
  test(`outside a frame (${where === "top" ? "a top window" : "no window"}), saves run in memory at once: local:true, status local, save then load gives it; nothing posted`, async () => {
    await inDocument(where, undefined, async (saves, fake) => {
      const started = performance.now();
      assert.equal(await saves.load(), null);
      assert.ok(performance.now() - started < 1_000, "at once");
      assert.equal(saves.local, true);
      assert.equal(saves.status, "local");
      assert.equal(saves.code, null);
      saves.save(progress);
      assert.deepEqual(await saves.load(), progress, "what save() stored in this page");
      await delay(1_300);
      if (where === "top") fake.pagehide();
      assert.deepEqual(fake.posted, [], "nothing posted");
    });
  });

test("in a frame where no keeper answers within 1.5 s, load() resolves null after about 1.5 s, then saves run in memory with local:true and post nothing more", async () => {
  await noUnhandled(async () => {
    await inDocument("frame", undefined, async (saves, fake) => {
      const started = performance.now();
      assert.equal(await saves.load(), null);
      const ms = performance.now() - started;
      assert.ok(ms >= 1_400, `waited for an answer first (${Math.round(ms)} ms)`);
      assert.ok(ms < 2_900, `gave up within about 1.5 s (${Math.round(ms)} ms)`);
      assert.equal(fake.of("nf:save:load").length, 1, "it did ask its parent");
      assert.equal(saves.local, true);
      assert.equal(saves.status, "local");
      saves.save({ inMemory: [1, 2, 3] });
      saves.save(progress);
      assert.deepEqual(await saves.load(), progress, "what save() stored in this page");
      await delay(1_600);
      fake.pagehide();
      await delay(200);
      assert.deepEqual(fake.posted.map((p) => p.message.type), ["nf:save:load"], "no write or flush to a parent that never answered");
    });
  });
});

// ---- an answered host never falls back to memory (design) ----
//
// The player's in-frame store script (storeScriptFor) sets window.nimbleFox.store.available: true on
// the Nimble Fox game page, where keeper answers; false in an embed's entry (embedStoreScript); absent
// elsewhere. With true, `saves` waits for the keeper (status waiting), however slow /api/me is, and only after 15 s with
// no answer does load() reject LOAD_FAILED (retryable) and the status go blocked: B2 forbids an empty start over unknown
// progress. With false, or no window.nimbleFox in a frame, the 1.5 s rule holds.

// Sets the store script's marker on the window (globalThis) while `body` runs.
async function withMarker(available: boolean, body: () => Promise<void>) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "nimbleFox");
  Object.defineProperty(globalThis, "nimbleFox", { value: { store: { version: 1, available } }, configurable: true, writable: true });
  try {
    await body();
  } finally {
    if (saved) Object.defineProperty(globalThis, "nimbleFox", saved);
    else delete globals.nimbleFox;
  }
}
// The keeper answers each nf:save:load only after `ms`, as the page's does while /api/me is slow.
function slowLoads(keeper: Keeper, fake: () => Fake, ms: number) {
  const late: NonNullable<Keeper["script"]> = (m) => {
    if (m.type !== "nf:save:load") return undefined;
    keeper.script = undefined;
    const replies = keeper.answer(m);
    keeper.script = late;
    setTimeout(() => { for (const reply of replies) fake().deliver(reply); }, ms);
    return [];
  };
  keeper.script = late;
}

test("b: the store marker true (the game page), a keeper answering at 4 s: load() waits (waiting, never memory) and gives the real save; saves then reach the keeper", async () => {
  const keeper = new Keeper({ scope: "cloud", data: '{"real":"save","level":9}' });
  let fake: Fake | undefined;
  slowLoads(keeper, () => fake!, 4_000);
  await noUnhandled(() => withMarker(true, async () => {
    fake = fakeWindow("frame", keeper);
    try {
      const saves = await sdk();
      const events: StatusEvent[] = [];
      saves.on("status", (value) => events.push(value));
      const started = performance.now();
      const loading = saves.load();
      await delay(2_000);
      assert.equal(saves.local, false, "not in memory at 2 s, past the 1.5 s rule");
      assert.equal(saves.status, "waiting", "waiting for the keeper");
      assert.deepEqual(await loading, { real: "save", level: 9 }, "the real save, not null");
      assert.ok(performance.now() - started >= 3_900, "it waited for the answer");
      assert.equal(saves.local, false);
      assert.equal(saves.status, "synced");
      assert.deepEqual(events.filter((e) => e.status === "local"), [], "never local");
      saves.save({ real: "save", level: 10 });
      await until(() => keeper.slot.data === '{"real":"save","level":10}', "a save reaches the keeper", 2_500);
      assert.deepEqual(fake.posted.map((p) => p.message.type).filter((type) => !saveTypes.includes(String(type))), []);
    } finally {
      fake.restore();
    }
  }));
});

test("b: the store marker true, no keeper answer: waiting until 15 s, then load() rejects LOAD_FAILED (retryable) and status is blocked; save() posts nothing meanwhile", { timeout: 30_000 }, async () => {
  await noUnhandled(() => withMarker(true, async () => {
    const fake = fakeWindow("frame");
    try {
      const saves = await sdk();
      const started = performance.now();
      let settled: number | undefined;
      const loading = saves.load().then(
        (value) => { settled = performance.now(); return { value }; },
        (error: unknown) => { settled = performance.now(); return { error: error as { code?: string; retryable?: boolean } }; },
      );
      await delay(1_000);
      saves.save({ unsaved: 1 });
      await delay(1_500);
      assert.equal(settled, undefined, "load() hasn't settled at 2.5 s");
      assert.equal(saves.local, false, "not in memory");
      assert.equal(saves.status, "waiting");
      await delay(10_000);
      assert.equal(settled, undefined, "nor at 12.5 s");
      assert.equal(saves.status, "waiting");
      const outcome = await loading;
      const ms = settled! - started;
      assert.ok(ms >= 14_500 && ms < 17_000, `settled at about 15 s (${Math.round(ms)} ms)`);
      assert.ok("error" in outcome, `load() rejected rather than resolving ${JSON.stringify(outcome)}`);
      const error = outcome.error!;
      assert.ok(error instanceof Error, "an Error");
      assert.equal(error.code, "LOAD_FAILED");
      assert.equal(error.retryable, true);
      assert.equal(saves.status, "blocked");
      assert.equal(saves.code, "LOAD_FAILED");
      assert.equal(saves.local, false, "still not memory");
      assert.deepEqual(fake.posted.map((p) => p.message.type).filter((type) => type !== "nf:save:load"), [], "save() posted nothing before load() settled");
    } finally {
      fake.restore();
    }
  }));
});

test("b: the store marker false (an embed's entry), no keeper answer: memory after about 1.5 s with local:true", async () => {
  await withMarker(false, async () => {
    await inDocument("frame", undefined, async (saves) => {
      const started = performance.now();
      assert.equal(await saves.load(), null);
      const ms = performance.now() - started;
      assert.ok(ms >= 1_400 && ms < 2_900, `about 1.5 s (${Math.round(ms)} ms)`);
      assert.equal(saves.local, true);
      assert.equal(saves.status, "local");
      saves.save({ embed: true });
      assert.deepEqual(await saves.load(), { embed: true });
    });
  });
});

test("b: the store marker false, a keeper answering at once: the real save (the 1.5 s rule only applies to silence)", async () => {
  await withMarker(false, async () => {
    await inDocument("frame", new Keeper({ data: '{"embedSave":3}' }), async (saves) => {
      assert.deepEqual(await saves.load(), { embedSave: 3 });
      assert.equal(saves.local, false);
    });
  });
});

// ---- the saves wrapper's edges ----

// The document turns hidden without an event yet, as while a hide's listeners run.
const markHidden = () => {
  const doc = globals.document as { visibilityState: string; hidden: boolean };
  doc.visibilityState = "hidden";
  doc.hidden = true;
};
const dataOf = (m: Message) => JSON.parse(String(m.data));

test("(H1): a save() made while the page is hidden posts nf:save:flush with that value at once, not after the 1 s debounce", async () => {
  const keeper = new Keeper();
  await inDocument("frame", keeper, async (saves, fake) => {
    await saves.load();
    markHidden();
    const at = performance.now();
    saves.save({ final: 1 });
    await until(() => fake.of("nf:save:flush").length > 0, "a flush right away", 300);
    const [flush] = fake.of("nf:save:flush");
    assert.ok(performance.now() - at < 300);
    assert.deepEqual(parsed(flush), { type: "nf:save:flush", protocol: 1, session: flush.session, requestId: flush.requestId, lease: "keeper-lease-0001", seq: 1, schemaVersion: 1, data: { final: 1 } });
    await delay(1_500);
    assert.deepEqual(fake.of("nf:save:write").map(dataOf), [], "not written again by the debounce");
    assert.deepEqual(JSON.parse(keeper.slot.data!), { final: 1 });
  });
});

test("(H1): the game's own visibilitychange handler, added after load(), saves on hide, and that final value is flushed at once; a reload loads it", async () => {
  const keeper = new Keeper();
  await inDocument("frame", keeper, async (saves, fake) => {
    await saves.load();
    const state = { clicks: 3 };
    saves.save(state);
    await until(() => fake.of("nf:save:write").length === 1, "the first value is written", 2_500);
    state.clicks = 4;
    // As asks of games: save on hide, from a window listener the game adds once it has loaded.
    globalThis.addEventListener("visibilitychange", () => { if (globals.document && (globals.document as { visibilityState: string }).visibilityState === "hidden") saves.save(state); });
    fake.hide();
    await until(() => fake.of("nf:save:flush").length > 0, "the game's final save is flushed at once", 300);
    assert.deepEqual(dataOf(fake.of("nf:save:flush")[0]), { clicks: 4 });
    await until(() => JSON.parse(keeper.slot.data!).clicks === 4, "the keeper stored it");
  });
  await inDocument("frame", keeper, async (saves) => {
    assert.deepEqual(await saves.load(), { clicks: 4 }, "it loads after a reload");
  });
});

test("(H1): the game's own pagehide handler, added after load(), saves after the hide, and that final value is flushed at once", async () => {
  const keeper = new Keeper();
  await inDocument("frame", keeper, async (saves, fake) => {
    await saves.load();
    globalThis.addEventListener("pagehide", () => { saves.save({ closing: true }); });
    fake.hide();
    await delay(100);
    assert.equal(fake.saves().filter((m) => m.data !== undefined).length, 0, "nothing was unsent at the hide");
    fake.pagehide();
    await until(() => fake.of("nf:save:flush").length > 0, "the pagehide handler's save is flushed at once", 300);
    assert.deepEqual(dataOf(fake.of("nf:save:flush")[0]), { closing: true });
  });
});

// A keeper that refuses the first `times` writes or flushes with `code` (retryable, as the page's keeper marks
// STORAGE_UNAVAILABLE and LOCAL_QUOTA), recording when each write or flush arrived.
function refusing(keeper: Keeper, code: string, times: number, arrivals: { at: number; type: unknown; data: unknown }[]) {
  let refused = 0;
  keeper.script = (m, reply) => {
    if (m.type !== "nf:save:write" && m.type !== "nf:save:flush") return undefined;
    arrivals.push({ at: performance.now(), type: m.type, data: m.data });
    if (refused++ < times) return [reply({ type: "nf:save:error", code, retryable: true, message: "Scripted" })];
    return undefined;
  };
}

for (const code of ["STORAGE_UNAVAILABLE", "LOCAL_QUOTA"])
  test(`a write refused as retryable ${code} stays dirty and is sent again by itself after about 1 s; its ack ends blocked`, async () => {
    const keeper = new Keeper();
    const arrivals: { at: number; type: unknown; data: unknown }[] = [];
    refusing(keeper, code, 1, arrivals);
    await noUnhandled(async () => {
      await inDocument("frame", keeper, async (saves) => {
        await saves.load();
        saves.save({ checkpoint: 2 });
        await until(() => saves.status === "blocked" && saves.code === code, `blocked ${code}`, 2_500);
        await until(() => keeper.slot.data === '{"checkpoint":2}', "the same value is stored without another save()", 3_000);
        const gap = arrivals[1].at - arrivals[0].at;
        assert.ok(gap >= 800 && gap < 2_000, `the first retry after about 1 s (${Math.round(gap)} ms)`);
        await until(() => saves.status === "local", "the ack ends blocked");
      });
    });
  });

test("retries of a refused write back off 1 s, 2 s, 4 s, then 8 s at most, and the status stays blocked", { timeout: 45_000 }, async () => {
  const keeper = new Keeper();
  const arrivals: { at: number; type: unknown; data: unknown }[] = [];
  refusing(keeper, "LOCAL_QUOTA", 1_000, arrivals);
  await noUnhandled(async () => {
    await inDocument("frame", keeper, async (saves) => {
      await saves.load();
      saves.save({ checkpoint: 5 });
      await until(() => arrivals.length >= 6, "six attempts", 30_000);
      const gaps = arrivals.slice(1, 6).map((a, i) => (a.at - arrivals[i].at) / 1_000);
      const expected = [1, 2, 4, 8, 8];
      gaps.forEach((gap, i) => assert.ok(gap >= expected[i] * 0.75 && gap <= expected[i] * 1.5, `gap ${i + 1}: about ${expected[i]} s (${gaps.map((g) => g.toFixed(2)).join(", ")})`));
      assert.ok(arrivals.every((a) => a.data === '{"checkpoint":5}'), "the same value each time");
      assert.equal(saves.status, "blocked");
      assert.equal(saves.code, "LOCAL_QUOTA");
      // Let the next retry land, so no retry outlives the test.
      keeper.script = undefined;
    });
  });
});

test("a hide after a retryable refusal flushes the refused value at once", async () => {
  const keeper = new Keeper();
  const arrivals: { at: number; type: unknown; data: unknown }[] = [];
  refusing(keeper, "STORAGE_UNAVAILABLE", 1, arrivals);
  await inDocument("frame", keeper, async (saves, fake) => {
    await saves.load();
    saves.save({ checkpoint: 7 });
    await until(() => saves.status === "blocked", "refused", 2_500);
    fake.hide();
    await until(() => fake.of("nf:save:flush").length > 0, "the hide flushes it at once", 300);
    assert.deepEqual(dataOf(fake.of("nf:save:flush")[0]), { checkpoint: 7 });
    await until(() => keeper.slot.data === '{"checkpoint":7}', "and it is stored");
  });
});

test("(L(b),): a hide flush refused as RATE_LIMITED is sent again as nf:save:flush, not nf:save:write", async () => {
  const keeper = new Keeper();
  let refused = 0;
  keeper.script = (m, reply) =>
    m.type === "nf:save:flush" && refused++ === 0 ? [reply({ type: "nf:save:error", code: "RATE_LIMITED", retryable: true, retryAfterMs: 100, message: "Scripted" })] : undefined;
  await noUnhandled(async () => {
    await inDocument("frame", keeper, async (saves, fake) => {
      await saves.load();
      saves.save({ leaving: 1 });
      fake.hide();
      await until(() => keeper.slot.data === '{"leaving":1}', "the refused flush goes again and is stored", 1_500);
      const sent = fake.saves().filter((m) => m.data !== undefined);
      assert.deepEqual(sent.map((m) => m.type), ["nf:save:flush", "nf:save:flush"], "both are flushes");
    });
  });
});

test("(L(c),): a value with a lone surrogate is blocked BAD_JSON before posting; nothing is posted and the previous save stays", async () => {
  const keeper = new Keeper();
  await noUnhandled(async () => {
    await inDocument("frame", keeper, async (saves, fake) => {
      await saves.load();
      saves.save({ ok: 1 });
      await until(() => keeper.slot.data === '{"ok":1}', "the first save is stored", 2_500);
      await until(() => saves.status === "local", "and acknowledged");
      const posted = fake.posted.length;
      for (const bad of [{ s: "a\ud800b" }, { s: "\udc00" }, { ["key\ud83d"]: 1 }]) {
        saves.save(bad);
        await delay(50);
        assert.equal(saves.status, "blocked", JSON.stringify(Object.keys(bad)));
        assert.equal(saves.code, "BAD_JSON");
      }
      await delay(1_600);
      fake.pagehide();
      await delay(200);
      assert.equal(fake.posted.length, posted, "nothing was posted");
      assert.equal(keeper.slot.data, '{"ok":1}');
      assert.deepEqual(await saves.load(), { ok: 1 });
    });
  });
});

test("(L(d),): save() returns false before load() settles (not called, and while loading) and true once queued", async () => {
  const keeper = new Keeper();
  let fake: Fake | undefined;
  slowLoads(keeper, () => fake!, 300);
  fake = fakeWindow("frame", keeper);
  try {
    const saves = await sdk();
    assert.equal(saves.save({ early: 1 }), false, "before load() is called");
    const loading = saves.load();
    assert.equal(saves.save({ early: 2 }), false, "while load() waits");
    await loading;
    assert.equal(saves.save({ queued: 1 }), true, "after load()");
    await until(() => keeper.slot.data === '{"queued":1}', "it is written", 2_500);
    assert.ok(fake.saves().every((m) => m.data === undefined || m.data === '{"queued":1}'), "the ignored values were never sent");
  } finally {
    fake.restore();
  }
});

test("(L(d),): in memory, save() returns true", async () => {
  await inDocument("top", undefined, async (saves) => {
    await saves.load();
    assert.equal(saves.save({ memory: 1 }), true);
  });
});

// ---- the Lows ( L1, L2) ----

// L1: save() refuses a value itself (BAD_JSON, TOO_LARGE) while an earlier value is still unsent in the debounce. That
// earlier value goes later, with a seq above every seq posted before the refusal, but it was saved before it: its ack
// mustn't end the refusal. The status stays blocked with the refusal's code until a value saved after the refusal is
// acknowledged.
for (const refusal of ["BAD_JSON", "TOO_LARGE"])
  for (const scope of ["local", "cloud"] as const)
    test(`a value saved but still unsent when save() refuses one (${refusal}) counts as earlier: its ack (${scope}) keeps blocked ${refusal} until a value saved after the refusal is acknowledged`, async () => {
      const keeper = new Keeper({ scope });
      await noUnhandled(async () => {
        await inDocument("frame", keeper, async (saves, fake) => {
          await saves.load();
          const events: StatusEvent[] = [];
          saves.on("status", (value) => events.push(value));
          assert.equal(saves.save({ a: 1 }), true, "the earlier value is queued");
          assert.equal(fake.of("nf:save:write").length, 0, "and still unsent (the debounce)");
          saves.save(refusal === "BAD_JSON" ? { s: "\ud800" } : { s: "x".repeat(maxBytes) });
          assert.equal(saves.status, "blocked");
          assert.equal(saves.code, refusal);
          const refusedAt = events.length;
          // The earlier value still goes: the refusal refuses only its own value.
          await until(() => keeper.slot.data === '{"a":1}', "the earlier value is still written", 2_500);
          const [load] = fake.of("nf:save:load");
          const [write] = fake.of("nf:save:write");
          // Its ack, and for a member the keeper's news that it reached the cloud.
          await delay(150);
          if (scope === "cloud") {
            fake.deliver({ type: "nf:save:status", protocol: 1, session: load.session, lease: "keeper-lease-0001", seq: write.seq, state: "synced", revision: "cloud-revision-0002" });
            await delay(60);
          }
          assert.equal(saves.status, "blocked", `the earlier value's ack doesn't end the refusal (status ${saves.status})`);
          assert.equal(saves.code, refusal, "the refusal's code stays");
          assert.deepEqual(events.slice(refusedAt), [], "listeners heard nothing after the refusal");
          // A value saved after the refusal, once acknowledged, ends it.
          saves.save({ b: 2 });
          await until(() => keeper.slot.data === '{"b":2}', "the later value is written", 2_500);
          const after = scope === "cloud" ? "waiting" : "local";
          await until(() => saves.status === after, `the later value's ack ends blocked: ${after} (is ${saves.status} ${saves.code})`);
          assert.equal(saves.code, null);
          assert.equal(events.at(-1)?.status, after, "listeners hear it");
        });
      });
    });

// L2: a game's hide handler that calls save() five or more times. The page's keeper refuses a request as RATE_LIMITED
// (retryAfterMs 100) while 4 are outstanding ( handle), and a closing page may
// never run the 100 ms timer that sends it again. So the burst is coalesced: the latest value is flushed once, within
// the handler's task or right after it with no timer (a microtask), and no value saved in between is flushed. This
// keeper stub counts a request outstanding until its reply is delivered, as that keeper does.
function capped(keeper: Keeper, refusals: Message[]) {
  let outstanding = 0;
  keeper.script = (m, reply) => {
    if (m.type !== "nf:save:write" && m.type !== "nf:save:flush") return undefined;
    if (outstanding >= 4) {
      refusals.push(m);
      return [reply({ type: "nf:save:error", code: "RATE_LIMITED", retryable: true, retryAfterMs: 100, message: "Scripted: 4 outstanding" })];
    }
    outstanding++;
    setTimeout(() => { outstanding--; }, 10);
    return undefined;
  };
}
// What the burst posted with data, settling only microtasks: no timer runs, as in a page that is closing.
async function microtasks() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
const burst = [1, 2, 3, 4, 5, 6].map((n) => ({ burst: n }));
for (const via of ["visibilitychange", "pagehide"] as const)
  test(`a burst of ${burst.length} save() calls in the game's ${via} handler flushes the latest value once without a timer, coalesced: no value in between is flushed and nothing is RATE_LIMITED`, async () => {
    const keeper = new Keeper();
    const refusals: Message[] = [];
    capped(keeper, refusals);
    await noUnhandled(async () => {
      await inDocument("frame", keeper, async (saves, fake) => {
        await saves.load();
        globalThis.addEventListener(via, () => {
          if ((globals.document as { visibilityState: string }).visibilityState !== "hidden") return;
          for (const value of burst) saves.save(value);
        });
        if (via === "pagehide") {
          fake.hide();
          await delay(50);
          assert.equal(fake.saves().filter((m) => m.data !== undefined).length, 0, "nothing was unsent at the hide");
          fake.pagehide();
        } else fake.hide();
        await microtasks();
        const flushed = () => fake.saves().filter((m) => m.data !== undefined);
        const latest = JSON.stringify(burst.at(-1));
        assert.deepEqual(flushed().filter((m) => m.data === latest).map((m) => m.type), ["nf:save:flush"], "the latest value is flushed within the handler's task or its microtasks, before any timer");
        const between = burst.slice(1, -1).map((value) => JSON.stringify(value));
        assert.deepEqual(flushed().filter((m) => between.includes(String(m.data))).map(dataOf), [], "no value saved in between is flushed: the burst is coalesced to the latest");
        assert.ok(flushed().length < 4, `fewer flushes than the keeper's 4-outstanding cap (${flushed().length})`);
        await delay(500);
        assert.deepEqual(refusals.map(dataOf), [], "the keeper refused nothing as RATE_LIMITED");
        const sent = flushed().map((m) => String(m.data));
        assert.equal(new Set(sent).size, sent.length, `no value is flushed twice (${sent.join(", ")})`);
        assert.deepEqual(fake.of("nf:save:write").map(dataOf), [], "nothing goes as a write");
        assert.equal(keeper.slot.data, latest, "the keeper holds the latest value");
        assert.equal(saves.status, "local", "and acknowledged it");
      });
    });
  });
