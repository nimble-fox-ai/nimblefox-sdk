// Tests: jslib resync.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const jslibPath = fileURLToPath(new URL("../Plugins/WebGL/NimbleMultiplayer.jslib", import.meta.url));

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  sent: unknown[] = [];
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  url: string;
  protocols: unknown;
  constructor(url: string, protocols: unknown) {
    this.url = url;
    this.protocols = protocols;
    FakeSocket.all.push(this);
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  // the server's side
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const HEAP_BYTES = 1 << 20;
const BUF = 4096;
const BUF_LEN = 512 * 1024;
const KIND = 64;
const TEXT_AT = 256;

/** The .jslib loaded as Emscripten would: `$NFMP` a global, each `NFMP_*` a function over the heap. */
async function load(direct: boolean) {
  const lib: Record<string, any> = {};
  const posted: unknown[] = [];
  const port = { onmessage: null as null | ((e: { data: unknown }) => void), postMessage: (m: unknown) => posted.push(m), close() {} };
  const heap = new Uint8Array(HEAP_BYTES);
  const document = { hidden: false };
  FakeSocket.all = [];
  const context: Record<string, any> = {
    LibraryManager: { library: lib },
    mergeInto: (target: Record<string, unknown>, source: Record<string, unknown>) => Object.assign(target, source),
    autoAddDeps: () => {},
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    UTF8ToString: (ptr: number) => new TextDecoder().decode(heap.subarray(ptr, heap.indexOf(0, ptr))),
    TextEncoder,
    TextDecoder,
    WebSocket: FakeSocket,
    performance,
    document,
    __nfRoom: { ready: Promise.resolve({ port, protocol: 1, nonce: "0123456789abcdef0123456789abcdef" }) },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(readFileSync(jslibPath, "utf8"), context, { filename: "NimbleMultiplayer.jslib" });
  context.NFMP = lib.$NFMP;
  const fn = (name: string) => {
    assert.equal(typeof lib[name], "function", `${name} is in the library`);
    return (...args: unknown[]) => vm.runInContext(`(${name})`, Object.assign(context, { [name]: lib[name] }))(...args);
  };
  const sdk = new TextEncoder().encode("unity/1.0.0\0");
  heap.set(sdk, 16);
  // NFMP_Init takes only the sdk; `direct` is what the skipped direct-mode tests asked for.
  void direct;
  assert.equal(fn("NFMP_Init")(16), 1, "NFMP_Init finds __nfRoom");
  await new Promise((done) => setImmediate(done));
  assert.ok(port.onmessage, "the .jslib took the port");
  const fromParent = (data: unknown) => port.onmessage!({ data });
  const poll = (): { kind: number; text?: Record<string, any>; bytes?: number } => {
    const n = fn("NFMP_Poll")(BUF, BUF_LEN, KIND) as number;
    const kind = context.HEAP32[KIND >> 2];
    if (kind === 2) return { kind, text: JSON.parse(new TextDecoder().decode(heap.subarray(BUF, BUF + n))) };
    return { kind, bytes: n };
  };
  const sendText = (msg: Record<string, unknown>) => {
    const bytes = new TextEncoder().encode(JSON.stringify(msg));
    heap.set(bytes, TEXT_AT);
    return fn("NFMP_SendText")(TEXT_AT, 0, bytes.length) as number;
  };
  const drain = () => {
    const out: ReturnType<typeof poll>[] = [];
    for (let i = 0; i < 10_000; i++) {
      const p = poll();
      if (p.kind === 0) break;
      out.push(p);
    }
    return out;
  };
  /** An ArrayBuffer of the page's realm (what a MessagePort hands the .jslib), `n` bytes of a reliable frame. */
  const frameBuffer = (n: number): ArrayBuffer => {
    const buffer = vm.runInContext(`new ArrayBuffer(${n})`, context) as ArrayBuffer;
    new Uint8Array(buffer).set([2, 1]);
    return buffer;
  };
  return { document, posted, fromParent, poll, drain, sendText, frameBuffer, stats: () => context.__nfmpStats() };
}

const welcome = (transport: string) => ({ type: "nf:room:welcome", protocol: 1, transport, you: { pid: "PLAYERAAAAAAAAAAAAAA" } });
const ticket = { type: "nf:room:ticket", protocol: 1, requestId: "t1", url: "wss://rooms.test/r/r_1", protocols: ["nf-mp-v1", "ticket"], expiresAt: 1 };
/** About 2.1 MB of frames from the room: past the hidden queue's 2,000,000 bytes. */
function overflow(socket: FakeSocket) {
  for (let i = 0; i < 2100; i++) {
    const frame = new Uint8Array(1000);
    frame[0] = 2;
    frame[1] = 1;
    const record = new Uint8Array(4 + frame.length);
    new DataView(record.buffer).setUint32(0, frame.length, true);
    record.set(frame, 4);
    socket.onmessage?.({ data: record.buffer });
  }
}

test("in direct mode the hidden tab's overflow keeps the socket's closed notice: after the resync C# reads nfmp:socket closed first", { skip: "direct mode was removed in SDK 2.0" }, async () => {
  const j = await load(true);
  j.fromParent(welcome("direct"));
  j.fromParent(ticket);
  const ws = FakeSocket.all[0];
  assert.ok(ws, "the ticket opened the game's socket");
  ws.open();
  j.drain();
  j.document.hidden = true;
  overflow(ws); // some of the room's traffic, then the socket drops while the tab is hidden
  ws.drop(1006);
  j.fromParent({ type: "nf:room:status", protocol: 1, state: "connecting" });
  const before = j.stats().overflows;
  for (let i = 0; i < 2100; i++) j.fromParent(j.frameBuffer(1000)); // the port's traffic takes the queue past the cap again
  assert.ok(j.stats().overflows > before, "it overflowed after the socket closed");
  j.document.hidden = false;
  const got = j.drain();
  assert.equal(got[0]?.kind, 3, "the resync first");
  const notices = got.filter((p) => p.kind === 2 && p.text?.type === "nfmp:socket");
  assert.deepEqual(notices.map((p) => p.text!.state), ["closed"], "the closed notice survived the overflow, once");
  assert.equal(got[1]?.kind === 2 && got[1].text?.type, "nfmp:socket", "right after the resync, before anything newer");
  assert.equal(got[1]?.text?.code, 1006);
});

test("of several socket notices queued when the queue overflows, only the newest is kept", { skip: "direct mode was removed in SDK 2.0" }, async () => {
  const j = await load(true);
  j.fromParent(welcome("direct"));
  j.fromParent(ticket);
  FakeSocket.all[0].open();
  j.drain();
  j.document.hidden = true;
  FakeSocket.all[0].drop(1006); // closed …
  j.fromParent({ ...ticket, requestId: "t2" });
  FakeSocket.all[1].open(); // … and open again on a new ticket
  overflow(FakeSocket.all[1]);
  j.document.hidden = false;
  const got = j.drain();
  assert.equal(got[0]?.kind, 3);
  const notices = got.filter((p) => p.kind === 2 && p.text?.type === "nfmp:socket");
  assert.deepEqual(notices.map((p) => p.text!.state), ["open"], "the newest notice: open");
});

test("the room's frames and messages are still dropped by an overflow (only the socket's own notice is kept)", { skip: "direct mode was removed in SDK 2.0" }, async () => {
  const j = await load(true);
  j.fromParent(welcome("direct"));
  j.fromParent(ticket);
  FakeSocket.all[0].open();
  j.drain();
  j.document.hidden = true;
  FakeSocket.all[0].onmessage?.({ data: JSON.stringify({ type: "nf:room:player", protocol: 1, event: "leave", player: { pid: "PLAYERBBBBBBBBBBBBBB" } }) });
  overflow(FakeSocket.all[0]);
  j.document.hidden = false;
  const got = j.drain();
  assert.equal(got[0]?.kind, 3);
  assert.ok(!got.some((p) => p.text?.type === "nf:room:player"), "the room's message went with the rest");
  assert.ok(j.stats().peakQueuedBytes <= 2_000_000);
});

test("in direct mode nf:room:resync goes to the room socket when it is open (the host answers it), not to the parent", { skip: "direct mode was removed in SDK 2.0" }, async () => {
  const j = await load(true);
  j.fromParent(welcome("direct"));
  j.fromParent(ticket);
  const ws = FakeSocket.all[0];
  ws.open();
  const before = j.posted.length;
  assert.equal(j.sendText({ type: "nf:room:resync", protocol: 1, requestId: "rs1" }), 1, "sent");
  assert.deepEqual(ws.sent.map((m) => JSON.parse(String(m)).type), ["nf:room:resync"], "on the room socket");
  assert.equal(j.posted.length, before, "not to the parent");
  ws.drop(1006);
  assert.equal(j.sendText({ type: "nf:room:resync", protocol: 1, requestId: "rs2" }), 0, "with the socket closed it can't be sent (C# reads the socket's state instead)");
  assert.equal(j.posted.length, before, "and it never falls back to the parent");
});

test("in bridge mode nf:room:resync goes to the parent, which answers it", async () => {
  const j = await load(false);
  j.fromParent(welcome("bridge"));
  assert.equal(j.sendText({ type: "nf:room:resync", protocol: 1, requestId: "rs1" }), 1);
  assert.deepEqual(j.posted.map((m) => (m as Record<string, unknown>).type).filter((t) => t !== "nf:room:init"), ["nf:room:resync"]);
});
