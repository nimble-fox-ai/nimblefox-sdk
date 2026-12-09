import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

// Tests: player saves progress (nimble-player.js) against a stand-in page.

type Saves = { load: () => Promise<unknown>; save: (value: unknown, options?: { progress?: number }) => unknown };
let loads = 0;
async function sdk(): Promise<Saves> {
  const module = (await import(new URL(`../src/player.js?hint=${++loads}`, import.meta.url).href)) as { saves?: Saves };
  assert.ok(module.saves && typeof module.saves === "object", "nimble-player.js exports `saves`");
  return module.saves;
}

type Message = Record<string, unknown>;
type Listener = (event: unknown) => unknown;
const identifier = /^[A-Za-z0-9-]{8,64}$/;
// What answers the frame: the save keeper always, and the player relay when `relay`
// says so: "serves" acks and answers every nf:player:* request; "not-served" answers NOT_SERVED; "none" is no relay.
type Relay = "serves" | "not-served" | "none";
function parentFor(relay: Relay) {
  let lease: string | undefined;
  return (m: Message): Message[] => {
    if (typeof m.session !== "string" || !identifier.test(m.session) || typeof m.requestId !== "string" || !identifier.test(m.requestId)) return [];
    const reply = (body: Message) => ({ protocol: 1, session: m.session, requestId: m.requestId, ...body });
    const type = String(m.type);
    if (type.startsWith("nf:player:") || type.startsWith("nf:data:") || type.startsWith("nf:ach:")) {
      if (relay === "none") return [];
      if (relay === "not-served") return [reply({ type: "nf:player:result", ok: false, error: { code: "NOT_SERVED", retryable: false, message: "Player services aren't served here." } })];
      return [
        reply({ type: "nf:player:pending" }),
        reply({ type: "nf:player:result", ok: true, value: type === "nf:player:get" ? { id: "WM2LYECA7ARDEKH5CNPD", name: "Brave Otter", guest: true, canSignIn: true } : {} }),
      ];
    }
    if (type === "nf:save:load") {
      lease = "keeper-lease-0001";
      return [reply({ type: "nf:save:data", lease, data: null, schemaVersion: null, revision: null, scope: "local", pending: false, maxBytes: 524_288 })];
    }
    if (type === "nf:save:write" || type === "nf:save:flush") return [reply({ type: "nf:save:ack", seq: m.seq, durable: "local", cloud: "not-applicable" })];
    return [];
  };
}

const names = ["parent", "addEventListener", "removeEventListener", "window", "self", "top", "document", "nimbleFox"];
const globals = globalThis as unknown as Record<string, unknown>;
// A game's frame whose parent answers as `relay` says, with the store marker `marker` (true on the Nimble Fox game page,
// false in an embed's entry). Returns the messages the game posted.
async function inFrame(relay: Relay, marker: boolean, body: (saves: Saves, posted: Message[]) => Promise<void>) {
  const listeners: Listener[] = [];
  const posted: Message[] = [];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const answer = parentFor(relay);
  const parent = {
    postMessage(message: unknown) {
      const copy = structuredClone(message) as Message;
      posted.push(copy);
      const replies = answer(structuredClone(copy));
      if (replies.length)
        setTimeout(() => {
          for (const data of replies) for (const listener of [...listeners]) listener({ type: "message", data: structuredClone(data), source: parent, origin: "https://nimblefox.ai" });
        }, 10);
    },
  };
  const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("addEventListener", (type: string, listener: Listener) => { if (type === "message") listeners.push(listener); });
  define("removeEventListener", (type: string, listener: Listener) => { const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1); });
  define("window", globalThis);
  define("self", globalThis);
  define("document", { visibilityState: "visible", hidden: false, addEventListener() {}, removeEventListener() {} });
  define("parent", parent);
  define("top", parent);
  define("nimbleFox", { store: { version: 1, available: marker } });
  try {
    await body(await sdk(), posted);
  } finally {
    for (const name of names) {
      const descriptor = saved[name];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globals[name];
    }
  }
}
async function firstWrite(posted: Message[], label: string) {
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    const write = posted.find((m) => m.type === "nf:save:write");
    if (write) return write;
    await delay(20);
  }
  assert.fail(`${label}: the save is written within 5 s`);
}

test("(K10, the on call 4): saves.save(value, { progress }) carries progress on nf:save:write only where player services answer; where they don't (no relay, on the game page or in an embed, or NOT_SERVED), the write is main's, with no progress", async () => {
  const value = { level: 4, coins: 12 };
  for (const [relay, marker, label] of [
    ["none", true, "the game page with services off ( keeper, no player relay)"],
    ["none", false, "an embed's entry (no relay, no store marker)"],
    ["not-served", true, "a relay answering NOT_SERVED"],
  ] as const)
    await inFrame(relay, marker, async (saves, posted) => {
      assert.equal(await saves.load(), null, `${label}: the keeper answers the load`);
      saves.save(value, { progress: 7 });
      const write = await firstWrite(posted, label);
      assert.ok(!("progress" in write), `${label}: no progress on the write: ${JSON.stringify(write)}`);
      assert.deepEqual(Object.keys(write).sort(), ["data", "lease", "protocol", "requestId", "schemaVersion", "seq", "session", "type"], `${label}: exactly main's nf:save:write`);
      assert.deepEqual(JSON.parse(String(write.data)), value, `${label}: the save itself is unchanged`);
    });
  await inFrame("serves", true, async (saves, posted) => {
    assert.equal(await saves.load(), null, "where player services serve: the keeper answers the load");
    saves.save(value, { progress: 7 });
    const write = await firstWrite(posted, "where player services serve");
    assert.equal(write.progress, 7, `where player services answer, the write carries the hint: ${JSON.stringify(write)}`);
    assert.deepEqual(JSON.parse(String(write.data)), value, "and the save itself is unchanged");
  });
});
