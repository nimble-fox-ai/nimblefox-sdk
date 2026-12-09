// Tests: jslib resync queue.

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
  send() {}
  close() {
    this.readyState = 2;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

async function load() {
  const lib: Record<string, any> = {};
  const port = { onmessage: null as null | ((e: { data: unknown }) => void), postMessage: () => {}, close() {} };
  const heap = new Uint8Array(1 << 20);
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
    document: { hidden: false },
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
  heap.set(new TextEncoder().encode("unity/1.0.0\0"), 16);
  assert.equal(fn("NFMP_Init")(1, 16), 1, "NFMP_Init finds __nfRoom (direct mode)");
  await new Promise((done) => setImmediate(done));
  assert.ok(port.onmessage, "the .jslib took the port");
  return { fromParent: (data: unknown) => port.onmessage!({ data }), socketOpen: () => fn("NFMP_SocketOpen")() as number };
}

const ticket = (requestId: string) => ({ type: "nf:room:ticket", protocol: 1, requestId, url: "wss://rooms.test/r/r_1", protocols: ["nf-mp-v1", "ticket"], expiresAt: 1 });

test("NFMP_SocketOpen is 2 while the direct socket is CONNECTING, 1 once OPEN, 0 with no socket or once it closed", { skip: "direct mode was removed in SDK 2.0" }, async () => {
  const j = await load();
  j.fromParent({ type: "nf:room:welcome", protocol: 1, transport: "direct", you: { pid: "PLAYERAAAAAAAAAAAAAA" } });
  assert.equal(j.socketOpen(), 0, "no socket yet");
  j.fromParent(ticket("t1"));
  const ws = FakeSocket.all[0];
  assert.ok(ws, "the ticket opened the game's socket");
  assert.equal(ws.readyState, 0);
  assert.equal(j.socketOpen(), 2, "on its way (CONNECTING): neither open nor closed");
  ws.open();
  assert.equal(j.socketOpen(), 1, "open");
  ws.drop(1006);
  assert.equal(j.socketOpen(), 0, "closed");
  j.fromParent(ticket("t2"));
  assert.equal(j.socketOpen(), 2, "the next ticket's socket, on its way");
  FakeSocket.all[1].readyState = 2; // CLOSING
  assert.equal(j.socketOpen(), 0, "closing counts as closed");
});
