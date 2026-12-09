// Tests: jslib sdk2.

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const unity = fileURLToPath(new URL("..", import.meta.url));
const multiplayer = join(unity, "..");
const jslibPath = join(unity, "Plugins/WebGL/NimbleMultiplayer.jslib");
const jslib = () => readFileSync(jslibPath, "utf8");
/** The .jslib without its comments, for what the code does. */
const code = () => jslib().replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"\\])\/\/.*$/gm, "$1");

function files(dir: string, ext: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path, ext));
    else if (name.endsWith(ext)) out.push(path);
  }
  return out;
}
/** The Unity layer's own C# (not the core's links under Runtime/Core, not tests). */
const runtimeCs = () => files(join(unity, "Runtime"), ".cs").filter((f) => !f.includes("/Core/")).map((f) => ({ f, text: readFileSync(f, "utf8") }));

/** A value from the page's realm (the vm context) as plain JSON of this one. */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

const HEAP_BYTES = 1 << 20;
const BUF = 4096;
const BUF_LEN = 512 * 1024;
const KIND = 64;
const TEXT_AT = 256;

/** The .jslib loaded as Emscripten would, in a page with a parent, a clipboard (or none) and a WebSocket that counts. */
async function load(opts: { clipboard?: boolean | "refuses"; framed?: boolean } = {}) {
  const lib: Record<string, any> = {};
  const posted: unknown[] = [];
  const toParent: { msg: unknown; target: unknown }[] = [];
  const written: string[] = [];
  const listeners: string[] = [];
  const sockets: unknown[] = [];
  const port = { onmessage: null as null | ((e: { data: unknown }) => void), postMessage: (m: unknown) => posted.push(m), close() {} };
  const heap = new Uint8Array(HEAP_BYTES);
  const target = { addEventListener: (type: string) => listeners.push(type), removeEventListener() {} };
  const document = { hidden: false, ...target };
  const context: Record<string, any> = {
    LibraryManager: { library: lib },
    mergeInto: (into: Record<string, unknown>, source: Record<string, unknown>) => Object.assign(into, source),
    autoAddDeps: () => {},
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    UTF8ToString: (ptr: number) => new TextDecoder().decode(heap.subarray(ptr, heap.indexOf(0, ptr))),
    TextEncoder,
    TextDecoder,
    WebSocket: function (url: string) {
      sockets.push(url);
    },
    performance,
    document,
    ...target,
    navigator: opts.clipboard === false ? {} : {
      clipboard: { writeText: (text: string) => (opts.clipboard === "refuses" ? Promise.reject(new Error("NotAllowedError")) : (written.push(text), Promise.resolve())) },
    },
    __nfRoom: { ready: Promise.resolve({ port, protocol: 1, nonce: "0123456789abcdef0123456789abcdef" }) },
  };
  context.globalThis = context;
  context.window = context;
  context.parent = opts.framed === false ? context : { postMessage: (msg: unknown, t: unknown) => toParent.push({ msg, target: t }) };
  vm.createContext(context);
  vm.runInContext(jslib(), context, { filename: "NimbleMultiplayer.jslib" });
  context.NFMP = lib.$NFMP;
  const fn = (name: string) => {
    assert.equal(typeof lib[name], "function", `${name} is in the library`);
    return (...args: unknown[]) => vm.runInContext(`(${name})`, Object.assign(context, { [name]: lib[name] }))(...args);
  };
  const cstr = (at: number, s: string) => heap.set(new TextEncoder().encode(s + "\0"), at);
  cstr(16, "unity/2.0.0");
  assert.equal(lib.NFMP_Init?.length, 1, "NFMP_Init takes only the sdk (no direct flag:)");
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
  return { fn, cstr, heap, posted, toParent, written, listeners, sockets, fromParent, poll, sendText, context };
}

// ----------: no socket of the game's own ----------

test("the .jslib has no socket of its own: no WebSocket, no direct mode, no ticket, no nfmp:socket notice, no NFMP_SocketOpen", () => {
  const c = code();
  assert.doesNotMatch(c, /WebSocket/, "no WebSocket");
  assert.doesNotMatch(c, /direct/i, "no direct mode");
  assert.doesNotMatch(c, /nf:room:ticket/, "no ticket handling");
  assert.doesNotMatch(c, /nfmp:socket/, "no socket notices");
  assert.doesNotMatch(c, /NFMP_SocketOpen/, "no socket state for C#");
});

test("everything goes over the game ↔ shell port: a 'direct' welcome and a ticket from the page open nothing, and every message and frame the game sends is posted on the port", async () => {
  const j = await load();
  j.fromParent({ type: "nf:room:welcome", protocol: 1, transport: "direct", you: { pid: "PLAYERAAAAAAAAAAAAAA" } });
  j.fromParent({ type: "nf:room:ticket", protocol: 1, requestId: "t1", url: "wss://rooms.test/r/r_1", protocols: ["nf-mp-v1", "ticket"], expiresAt: 1 });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(j.sockets, [], "no WebSocket was made");
  assert.deepEqual([j.poll().text?.type, j.poll().text?.type], ["nf:room:welcome", "nf:room:ticket"], "both reach C# as messages, in order");
  const sent = [
    { type: "nf:mp:req", protocol: 1, id: "req-1", op: "init", args: {} },
    { type: "nf:room:state", protocol: 1, scope: "shared", patch: { a: 1 }, hostOnly: true },
    { type: "nf:room:send", protocol: 1, event: "tap", data: { n: 1 } },
    { type: "nf:room:ping", protocol: 1, t: 1 },
    { type: "nf:room:resync", protocol: 1, requestId: "r1" },
    { type: "nf:room:leave", protocol: 1 },
  ];
  for (const msg of sent) assert.equal(j.sendText(msg), 1, `${msg.type} sent`);
  j.heap.set([2, 1, 1, 0, 1, 0, 0, 0, 9], 8192);
  assert.equal(j.fn("NFMP_Send")(8192, 0, 9), 1, "a frame sent");
  assert.deepEqual(plain(j.posted.slice(-7, -1)), sent, "every message on the port, as sent");
  const frame = j.posted.at(-1);
  assert.ok(frame instanceof Object && Object.prototype.toString.call(frame) === "[object ArrayBuffer]", "the frame on the port as an ArrayBuffer");
  assert.deepEqual([...new Uint8Array(frame as ArrayBuffer)], [2, 1, 1, 0, 1, 0, 0, 0, 9]);
});

test("the C# Unity layer has no direct path: no DirectTransport, no IRoomSocket, no socket state or ticket retry", () => {
  for (const { f, text } of runtimeCs()) {
    for (const word of ["DirectTransport", "IRoomSocket", "SocketOpen", "SocketConnecting", "nf:room:ticket", "nfmp:socket", "\"direct\""])
      assert.ok(!text.includes(word), `${f.slice(multiplayer.length)} names ${word}`);
  }
});

// ---------- loaded and copy (b) ----------

test("(b): NFMP_Loaded tells the page once: {type: nimble-loaded} to the parent, and nothing when the game isn't framed", async () => {
  const j = await load();
  j.fn("NFMP_Loaded")();
  j.fn("NFMP_Loaded")();
  assert.deepEqual(plain(j.toParent), [{ msg: { type: "nimble-loaded" }, target: "*" }]);
  const alone = await load({ framed: false });
  alone.fn("NFMP_Loaded")();
  assert.deepEqual(alone.toParent, []);
});

test("NFMP_Copy writes the text to the frame's clipboard and gives 1; with no clipboard it gives 0 (C# then asks the page); the .jslib listens for pointerup itself", async () => {
  const j = await load();
  assert.ok(j.listeners.includes("pointerup"), "a pointerup listener of its own (Unity handles the click a frame later, outside the gesture)");
  j.cstr(9000, "https://play.example.test/?room=K7QF");
  assert.equal(j.fn("NFMP_Copy")(9000), 1);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(j.written, ["https://play.example.test/?room=K7QF"]);
  const none = await load({ clipboard: false });
  none.cstr(9000, "https://play.example.test/?room=K7QF");
  assert.equal(none.fn("NFMP_Copy")(9000), 0);
});

test("NFMP_Copy gives a write's id; NFMP_CopyState says 0 while it waits, then 1 once written or -1 once refused, never written before the browser says so", async () => {
  const j = await load();
  j.cstr(9000, "https://play.example.test/?room=K7QF");
  const id = j.fn("NFMP_Copy")(9000) as number;
  assert.ok(id > 0, "an id");
  assert.equal(j.fn("NFMP_CopyState")(id), 0, "waiting until writeText settles");
  await new Promise((done) => setImmediate(done));
  assert.equal(j.fn("NFMP_CopyState")(id), 1, "written");
  const refused = await load({ clipboard: "refuses" });
  refused.cstr(9000, "https://play.example.test/?room=K7QF");
  const other = refused.fn("NFMP_Copy")(9000) as number;
  assert.ok(other > 0);
  await new Promise((done) => setImmediate(done));
  assert.equal(refused.fn("NFMP_CopyState")(other), -1, "a refused write is -1, so C# asks the page");
  assert.equal(refused.fn("NFMP_CopyState")(12345), -1, "an unknown id");
});

test("a refused write is tried again on a pointerup within 10 s only; a later pointerup writes nothing stale", async () => {
  let now = 1000;
  const j = await load();
  j.context.performance = { now: () => now };
  const writes: string[] = [];
  let refuse = true;
  j.context.navigator.clipboard.writeText = (text: string) => (refuse ? Promise.reject(new Error("NotAllowedError")) : (writes.push(text), Promise.resolve()));
  const up = () => j.context.NFMP.onPointerUp(); // the .jslib's own pointerup listener
  j.cstr(9000, "https://play.example.test/?room=K7QF");
  j.fn("NFMP_Copy")(9000);
  await new Promise((done) => setImmediate(done));
  refuse = false;
  now += 10_001;
  up();
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(writes, [], "no write of a link asked for more than 10 s ago");
  refuse = true;
  j.fn("NFMP_Copy")(9000);
  await new Promise((done) => setImmediate(done));
  refuse = false;
  now += 2_000;
  up();
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(writes, ["https://play.example.test/?room=K7QF"], "tried again inside the player's next gesture");
});

// ---------- the C# side of the package ----------

test("NimbleRoom.Stop() never shuts the transport Mp runs on (the page's one port), and its upgrade note says what a 1.x game gets on 2.0", () => {
  const room = runtimeCs().find((x) => x.f.endsWith("NimbleRoom.cs"))!.text;
  const stop = room.slice(room.indexOf("public static void Stop()"));
  const body = stop.slice(0, stop.indexOf("\n        }\n"));
  assert.match(body, /transport != MpPump\.Transport\) transport\.Shutdown\(\)/, "Shutdown only for a transport Mp doesn't share");
  assert.doesNotMatch(body, /transport\?\.Shutdown\(\)/, "no unconditional Shutdown");
  assert.match(room, /unity\/2\.0\.0/, "the upgrade note names what the page is told");
});

test("the WebGL transport says unity/2.0.0 and binds NFMP_Loaded and NFMP_Copy; the Unity layer runs the core's Mp on the pump through an IMpPort", () => {
  const all = runtimeCs();
  const webgl = all.find((x) => x.f.endsWith("WebGLTransport.cs"))!.text;
  assert.match(webgl, /Sdk\s*=\s*"unity\/2\.0\.0"/);
  for (const name of ["NFMP_Loaded", "NFMP_Copy"]) assert.ok(all.some((x) => x.text.includes(`extern`) && new RegExp(`extern[^;]*\\b${name}\\(`).test(x.text)), `a DllImport of ${name}`);
  assert.ok(all.some((x) => /:\s*[^{]*\bIMpPort\b/.test(x.text)), "a class of the Unity layer implements IMpPort");
  assert.ok(all.some((x) => /\bMp\.Receive\(/.test(x.text)) && all.some((x) => /\bMp\.Tick\(/.test(x.text)), "the pump hands Mp what arrives (Mp.Receive) and runs its timers (Mp.Tick)");
});

test("NimbleRoom stays one minor version as an [Obsolete] alias pointing at Mp and Room", () => {
  const text = readFileSync(join(unity, "Runtime/NimbleRoom.cs"), "utf8");
  assert.match(text, /\[Obsolete\("[^"]*\b(Mp|Room)\b[^"]*"\)\]\s*(\/\/\/[^\n]*\n\s*)*public static class NimbleRoom/);
});

test("the package and the core are 2.0.0, and the package lists the Friends' invite sample", () => {
  const pkg = JSON.parse(readFileSync(join(unity, "package.json"), "utf8"));
  const sdk = JSON.parse(readFileSync(join(multiplayer, "../js/package.json"), "utf8"));
  assert.equal(pkg.version, sdk.version);
  assert.ok(Array.isArray(pkg.samples) && pkg.samples.some((s: any) => s.path === "Samples~/FriendsInvite" && typeof s.displayName === "string"), "samples has Samples~/FriendsInvite");
  assert.ok(readFileSync(join(multiplayer, "../csharp/src/NimbleFox.Multiplayer.csproj"), "utf8").includes(`<Version>${sdk.version}</Version>`));
});

test("the Friends' invite sample draws its own menu on SDK 2.0 and uses nothing of 1.x", () => {
  const sample = readFileSync(join(unity, "Samples~/FriendsInvite/FriendsInvite.cs"), "utf8");
  for (const call of ["Mp.InitAsync", "Launch", "Mp.CreateRoomAsync", "Mp.JoinRoomAsync", "Room.Code", "Room.InviteUrl", "Room.CopyInviteAsync", "Room.ShareInviteAsync", "Room.SetReadyAsync", "Room.StartAsync", "Room.EndMatch", "Room.PlayAgainAsync", "Room.KickAsync", "Room.ReportAsync", "Room.Leave"])
    assert.ok(sample.includes(call), `the sample uses ${call}`);
  assert.doesNotMatch(sample, /NimbleRoom|\.Lobby\(|QuickPlay\(/, "no 1.x call");
});
