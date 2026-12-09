// Test support: parent.

import { decodeFrame, validateControl } from "./protocol.ts";
import { FakeClock, settle } from "./clock.ts";
import { asBytes, parseUpFrame, toArrayBuffer, unbatch, type UpFrame } from "./codec.ts";

export const PID_A = "PLAYERAAAAAAAAAAAAAA";
export const PID_B = "PLAYERBBBBBBBBBBBBBB";
export const PID_C = "PLAYERCCCCCCCCCCCCCC";

export type Msg = Record<string, any> & { type: string };

export function card(pid: string, slot: number, extra: Record<string, unknown> = {}) {
  const names: Record<string, string> = { [PID_A]: "Ada", [PID_B]: "Bo", [PID_C]: "Cy" };
  return { pid, slot, name: names[pid] ?? "Player", color: slot % 12, you: false, guest: false, ...extra };
}

export const LIMITS_DEFAULT = { maxMessageBytes: 16384, maxMessagesPerSecond: 60, maxInputHz: 60, tickHz: 20, maxPlayers: 8 };

type Listener = (event: { data: unknown; ports: unknown[] }) => void;

/** One end of an in-memory MessagePort pair: structured clone with transfer, delivery on the fake clock. */
export class PortEnd {
  other!: PortEnd;
  closed = false;
  #queue: unknown[] = [];
  #started = false;
  #listeners: Listener[] = [];
  #onmessage: Listener | null = null;
  #lastAt = 0;
  readonly clock: FakeClock;
  readonly latency: () => number;

  constructor(clock: FakeClock, latency: () => number) {
    this.clock = clock;
    this.latency = latency;
  }

  postMessage(data: unknown, transfer?: unknown[] | { transfer?: unknown[] }) {
    if (this.closed) return;
    const list = Array.isArray(transfer) ? transfer : (transfer?.transfer ?? []);
    const copy = structuredClone(data, { transfer: list as any[] });
    const to = this.other;
    // A port is one FIFO: a message never overtakes an earlier one, whatever the simulated latency.
    const at = Math.max(this.#lastAt, this.clock.now() + this.latency());
    this.#lastAt = at;
    this.clock.setTimeout(() => to.#receive(copy), at - this.clock.now());
  }

  #receive(data: unknown) {
    if (this.closed) return;
    if (!this.#started) {
      this.#queue.push(data);
      return;
    }
    const event = { data, ports: [] };
    this.#onmessage?.(event);
    for (const l of [...this.#listeners]) l(event);
  }

  get onmessage() {
    return this.#onmessage;
  }

  set onmessage(fn: Listener | null) {
    this.#onmessage = fn;
    if (fn) this.start();
  }

  addEventListener(type: string, fn: Listener) {
    if (type === "message") this.#listeners.push(fn);
  }

  removeEventListener(type: string, fn: Listener) {
    if (type === "message") this.#listeners = this.#listeners.filter((l) => l !== fn);
  }

  start() {
    if (this.#started) return;
    this.#started = true;
    const queued = this.#queue;
    this.#queue = [];
    for (const data of queued) this.#receive(data);
  }

  close() {
    this.closed = true;
  }
}

export function portPair(clock: FakeClock, latency: () => number = () => 0): [PortEnd, PortEnd] {
  const a = new PortEnd(clock, latency);
  const b = new PortEnd(clock, latency);
  a.other = b;
  b.other = a;
  return [a, b];
}

/** A global object for `createNimble({global})` that records every listener added to it. */
export function fakeGlobal(extra: Record<string, unknown> = {}) {
  const added: string[] = [];
  const g: Record<string, any> = {
    addEventListener(type: string) {
      added.push(type);
    },
    removeEventListener() {},
    postMessage() {
      added.push("<postMessage>");
    },
    ...extra,
  };
  return { global: g, added };
}

export type ParentOptions = {
  transport?: "bridge" | "direct";
  limits?: Partial<typeof LIMITS_DEFAULT>;
  /** Port latency each way, ms (default 0). */
  latency?: () => number;
  /** Answer `nf:room:init` with `welcome` (default true). */
  autoWelcome?: boolean;
  /** Answer `nf:room:ping` with `pong`, the server's clock being local + `serverOffset` (default true). */
  autoPong?: boolean;
  serverOffset?: number;
  you?: Record<string, unknown>;
  /** Answer `nf:room:ticket` requests (default true; settable later as `answerTickets`). */
  answerTickets?: boolean;
};

/** The parent page's side of the bridge, as the game sees it on its port. */
export class FakeParent {
  readonly port: PortEnd;
  readonly gamePort: PortEnd;
  readonly global: Record<string, any>;
  readonly added: string[];
  readonly received: { at: number; msg: Msg }[] = [];
  readonly frames: { at: number; frame: UpFrame }[] = [];
  readonly problems: string[] = [];
  readonly tickets: string[] = [];
  /** The roomScript's hello nonce, handed to the game with the port (the port message carries none). */
  readonly nonce: string;
  serverOffset: number;
  autoPong: boolean;
  answerTickets: boolean;
  #handlers: ((msg: Msg) => void)[] = [];
  #frameHandlers: ((frame: UpFrame) => void)[] = [];
  #resolve!: (v: unknown) => void;
  #reject!: (e: unknown) => void;

  readonly clock: FakeClock;
  readonly opts: ParentOptions;

  constructor(clock: FakeClock, opts: ParentOptions = {}) {
    this.clock = clock;
    this.opts = opts;
    [this.port, this.gamePort] = portPair(clock, opts.latency);
    this.serverOffset = opts.serverOffset ?? 50_000;
    this.autoPong = opts.autoPong ?? true;
    this.answerTickets = opts.answerTickets ?? true;
    this.nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    const ready = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    ready.catch(() => {});
    const g = fakeGlobal({ __nfRoom: { ready } });
    this.global = g.global;
    this.added = g.added;
    this.port.onmessage = ({ data }) => this.#onGameMessage(data);
  }

  /** Hands the port to the game (step 4, as the roomScript does with the first port after its hello), with its hello's nonce. */
  attach() {
    this.#resolve({ port: this.gamePort, protocol: 1, nonce: this.nonce });
  }

  refuse() {
    this.#reject(new Error("no port"));
  }

  #onGameMessage(data: unknown) {
    const at = this.clock.now();
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      if (!(data instanceof ArrayBuffer)) this.problems.push("a data frame was posted as a view, not an ArrayBuffer");
      const bytes = asBytes(data);
      const verdict = decodeFrame(bytes, { direction: "up" });
      if (!verdict.ok) this.problems.push(`up frame refused (${verdict.code}): ${Buffer.from(bytes).toString("hex").slice(0, 80)}`);
      else {
        const frame = parseUpFrame(bytes);
        this.frames.push({ at, frame });
        for (const h of this.#frameHandlers) h(frame);
      }
      return;
    }
    const msg = data as Msg;
    const verdict = validateControl(msg, { direction: "up" });
    if (verdict.action !== "accept") this.problems.push(`up message ${JSON.stringify(verdict)}: ${JSON.stringify(msg).slice(0, 200)}`);
    this.received.push({ at, msg });
    if (msg?.type === "nf:room:init" && (this.opts.autoWelcome ?? true)) this.welcome();
    if (msg?.type === "nf:room:ping" && this.autoPong && (this.opts.transport ?? "bridge") === "bridge") {
      const serverTime = this.clock.now() + this.serverOffset;
      this.send({ type: "nf:room:pong", t: msg.t, serverTime, rttMs: 0 });
    }
    if (msg?.type === "nf:room:ticket" && this.answerTickets) this.answerTicket(msg);
    for (const h of this.#handlers) h(msg);
  }

  /** Answers a `nf:room:ticket` request with a fresh ticket for the room's socket. */
  answerTicket(msg: Msg) {
    const ticket = `tk${this.tickets.length + 1}xxxxxxxxxxxxxxxxxxxx`;
    this.tickets.push(ticket);
    this.send({
      type: "nf:room:ticket",
      requestId: msg.requestId,
      url: "wss://g-testlabel.rooms.example/r/room1",
      protocols: ["nf-mp-v1", ticket],
      expiresAt: Math.floor((this.clock.now() + this.serverOffset) / 1000) + 60,
    });
  }

  onMessage(fn: (msg: Msg) => void) {
    this.#handlers.push(fn);
  }

  onFrame(fn: (frame: UpFrame) => void) {
    this.#frameHandlers.push(fn);
  }

  send(msg: Record<string, unknown>) {
    this.port.postMessage({ protocol: 1, ...msg });
  }

  sendFrame(bytes: Uint8Array) {
    const buf = toArrayBuffer(bytes);
    this.port.postMessage(buf, [buf]);
  }

  welcome(extra: Record<string, unknown> = {}) {
    this.send({
      type: "nf:room:welcome",
      you: card(PID_A, 0, { you: true, ...(this.opts.you ?? {}) }),
      limits: { ...LIMITS_DEFAULT, ...(this.opts.limits ?? {}) },
      features: { chatBubbles: false, emotes: ["wave"], spectating: false },
      transport: this.opts.transport ?? "bridge",
      ...extra,
    });
  }

  messages(type?: string): Msg[] {
    return this.received.map((r) => r.msg).filter((m) => type === undefined || m.type === type);
  }

  /** Control messages that count against the room's message rate (sdk-js/). */
  counted(): { at: number; msg: Msg }[] {
    return this.received.filter((r) => r.msg.type?.startsWith("nf:room:") && !["nf:room:ping", "nf:room:init", "nf:room:lobby", "nf:room:ticket"].includes(r.msg.type));
  }
}

export function joinedMessage(opts: { you?: string; seat?: number; players?: ReturnType<typeof card>[]; hostPid?: string; serverTime?: number; shared?: Record<string, unknown>; revs?: Record<string, number>; states?: Record<string, unknown>; private?: unknown; mode?: string } = {}) {
  const you = opts.you ?? PID_A;
  const players = opts.players ?? [card(PID_A, 0, { you: you === PID_A }), card(PID_B, 1, { you: you === PID_B })];
  return {
    type: "nf:room:joined",
    protocol: 1,
    room: { id: "room1", mode: opts.mode ?? "duel", region: "ams", spectator: false, hostPid: opts.hostPid ?? PID_A },
    you: { pid: you, seat: opts.seat ?? players.find((p) => p.pid === you)?.slot ?? 0 },
    players,
    serverTime: opts.serverTime ?? 0,
    shared: opts.shared ?? {},
    revs: opts.revs ?? {},
    states: opts.states ?? {},
    ...(opts.private !== undefined ? { private: opts.private } : {}),
  };
}

// ---- direct mode ---------------------------------------------------------------------------------------------------

type SocketEvent = { data?: unknown; code?: number; reason?: string; wasClean?: boolean };

export class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  readonly sentText: { at: number; msg: Msg }[] = [];
  readonly sentFrames: { at: number; frame: UpFrame }[] = [];
  readonly openedAt: number;
  closedBy?: "client" | "server";
  closeCode?: number;
  closedAt?: number;
  onopen: ((e: SocketEvent) => void) | null = null;
  onmessage: ((e: SocketEvent) => void) | null = null;
  onclose: ((e: SocketEvent) => void) | null = null;
  onerror: ((e: SocketEvent) => void) | null = null;
  #listeners = new Map<string, ((e: SocketEvent) => void)[]>();

  readonly net: FakeNet;
  readonly url: string;
  readonly protocols: string[];

  constructor(net: FakeNet, url: string, protocols: string[]) {
    this.net = net;
    this.url = url;
    this.protocols = protocols;
    this.openedAt = net.clock.now();
  }

  addEventListener(type: string, fn: (e: SocketEvent) => void) {
    if (!this.#listeners.has(type)) this.#listeners.set(type, []);
    this.#listeners.get(type)!.push(fn);
  }

  removeEventListener(type: string, fn: (e: SocketEvent) => void) {
    this.#listeners.set(type, (this.#listeners.get(type) ?? []).filter((l) => l !== fn));
  }

  #fire(type: "open" | "message" | "close" | "error", e: SocketEvent) {
    (this as any)[`on${type}`]?.(e);
    for (const l of [...(this.#listeners.get(type) ?? [])]) l(e);
  }

  send(data: unknown) {
    if (this.readyState !== 1) throw new Error("InvalidStateError: send on a socket that isn't open");
    const at = this.net.clock.now();
    if (typeof data === "string") {
      const msg = JSON.parse(data) as Msg;
      const verdict = validateControl(msg, { direction: "up" });
      if (verdict.action !== "accept") this.net.problems.push(`socket text ${JSON.stringify(verdict)}: ${data.slice(0, 200)}`);
      this.sentText.push({ at, msg });
      this.net.room?.onText(this, msg);
      return;
    }
    for (const f of unbatch(data)) {
      const verdict = decodeFrame(f, { direction: "up" });
      if (!verdict.ok) this.net.problems.push(`socket frame refused (${verdict.code})`);
      const frame = parseUpFrame(f);
      this.sentFrames.push({ at, frame });
      this.net.room?.onFrame(this, frame);
    }
  }

  close(code?: number, reason?: string) {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.closedBy = "client";
    this.closeCode = code ?? 1005;
    this.closedAt = this.net.clock.now();
    this.net.clock.setTimeout(() => {
      this.readyState = 3;
      this.#fire("close", { code: this.closeCode, reason: reason ?? "", wasClean: true });
    }, 1);
  }

  // ---- the server's side ----
  accept() {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    this.#fire("open", {});
  }

  serverText(msg: Record<string, unknown>) {
    if (this.readyState !== 1) return;
    this.#fire("message", { data: JSON.stringify({ protocol: 1, ...msg }) });
  }

  serverBinary(bytes: Uint8Array) {
    if (this.readyState !== 1) return;
    this.#fire("message", { data: toArrayBuffer(bytes) });
  }

  /** The server closes the socket with `code` and the close frame's `reason` (the room's reason for 4000). */
  drop(code: number, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closedBy = "server";
    this.closeCode = code;
    this.closedAt = this.net.clock.now();
    this.#fire("close", { code, reason, wasClean: code !== 1006 });
  }
}

/** The room behind direct-mode sockets: admits each socket, answers pings, keeps shared state. */
export class DirectRoom {
  shared: Record<string, unknown> = {};
  revs: Record<string, number> = {};
  answerPings = true;
  admit = true;

  readonly net: FakeNet;

  constructor(net: FakeNet) {
    this.net = net;
  }

  onOpen(s: FakeSocket) {
    if (!this.admit) return;
    s.accept();
    s.serverText(joinedMessage({ shared: { ...this.shared }, revs: { ...this.revs }, serverTime: this.net.clock.now() + 50_000 }));
  }

  onText(s: FakeSocket, msg: Msg) {
    if (msg.type === "nf:room:ping" && this.answerPings) s.serverText({ type: "nf:room:pong", t: msg.t, serverTime: this.net.clock.now() + 50_000, rttMs: 0 });
  }

  onFrame(_s: FakeSocket, _f: UpFrame) {}

  write(key: string, value: unknown) {
    this.shared[key] = value;
    this.revs[key] = (this.revs[key] ?? 0) + 1;
    const live = this.net.live();
    if (live) live.serverText({ type: "nf:room:state", scope: "shared", from: "server", patch: { [key]: value }, revs: { [key]: this.revs[key] } });
  }
}

export class FakeNet {
  readonly sockets: FakeSocket[] = [];
  readonly problems: string[] = [];
  room?: DirectRoom;
  /** How long after `new WebSocket` the room admits it (ms); undefined: the test opens it by hand. */
  openAfter: number | undefined = 5;
  readonly WebSocket: any;

  readonly clock: FakeClock;

  constructor(clock: FakeClock) {
    this.clock = clock;
    const net = this;
    this.WebSocket = class extends FakeSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(net, url, typeof protocols === "string" ? [protocols] : [...(protocols ?? [])]);
        net.sockets.push(this);
        if (net.openAfter !== undefined) net.clock.setTimeout(() => net.room?.onOpen(this), net.openAfter);
      }
    };
  }

  live(): FakeSocket | undefined {
    return this.sockets.filter((s) => s.readyState === 1).at(-1);
  }
}

// ---- one SDK instance in its surroundings --------------------------------------------------------------------------

export type Setup = {
  clock: FakeClock;
  parent: FakeParent;
  net: FakeNet;
  nimble: any;
  events: { at: number; name: string; args: unknown[] }[];
  /** Advances the clock in frames of `frameMs`, pumping the SDK after each. */
  run(ms: number, opts?: { frameMs?: number; each?: () => void }): Promise<void>;
  named(name: string): unknown[][];
};

export const EVENTS = ["ready", "solo", "join", "leave", "host", "connection", "status", "paused", "overlay", "closed", "shared", "state", "event", "timer", "error"];

export async function setup(createNimble: (o: any) => any, opts: ParentOptions & { random?: () => number; attach?: boolean; noBridge?: boolean; clock?: FakeClock } = {}): Promise<Setup> {
  const clock = opts.clock ?? new FakeClock();
  const parent = new FakeParent(clock, opts);
  const net = new FakeNet(clock);
  net.room = new DirectRoom(net);
  const global = opts.noBridge ? fakeGlobal().global : parent.global;
  const nimble = createNimble({ global, clock: { now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout }, random: opts.random ?? (() => 0.5), WebSocket: net.WebSocket, pump: "manual" });
  const events: Setup["events"] = [];
  for (const name of EVENTS) nimble.room.on(name, (...args: unknown[]) => events.push({ at: clock.now(), name, args }));
  if (opts.attach ?? true) parent.attach();
  const s: Setup = {
    clock,
    parent,
    net,
    nimble,
    events,
    async run(ms, o = {}) {
      const frame = o.frameMs ?? 16;
      for (let done = 0; done < ms; ) {
        const step = Math.min(frame, ms - done);
        await clock.advance(step);
        done += step;
        nimble.pump();
        o.each?.();
        await settle(1);
      }
    },
    named(name) {
      return events.filter((e) => e.name === name).map((e) => e.args);
    },
  };
  return s;
}

/** connect() and a joined room (bridge mode), with player A as host. */
export async function joinedRoom(createNimble: (o: any) => any, opts: ParentOptions & { joined?: Parameters<typeof joinedMessage>[0]; clock?: FakeClock; random?: () => number; connect?: Record<string, unknown> } = {}) {
  const s = await setup(createNimble, opts);
  s.nimble.room.connect({ mode: "duel", ...(opts.connect ?? {}) });
  await s.run(50);
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + (opts.serverOffset ?? 50_000), ...(opts.joined ?? {}) }));
  await s.run(50);
  return s;
}
