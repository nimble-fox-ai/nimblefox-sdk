// The engine bridge: the SDK as JSON text, for a game engine that compiles to the web and can call one JS function
// (Godot's JavaScriptBridge, Unity's .jslib). The engine never touches JS objects: it names a part of the SDK or a
// handle, a method and JSON arguments, and gets JSON answers and events through the one function it connected.
//
//   NimbleFoxBridge.attach((json) => engine.receive(json));
//   NimbleFoxBridge.request(1, "leaderboards", "submit", '["best", 4200]');
//   // → {"id":1,"ok":true,"value":{"rank":3,"best":4200,"isBest":true}}
//   NimbleFoxBridge.request(2, "mp", "createRoom", '[{"mode":"duel"}]');
//   // → {"id":2,"ok":true,"value":{"$handle":"#1","props":{"code":"K7QF",…}}}
//   NimbleFoxBridge.listen(1, "#1", "message");   // → {"sub":1,"args":[…]} per event
//   NimbleFoxBridge.listen(2, "store", "onPurchase"); // an event with a method of its own
//
// An object with methods (a room) crosses as {"$handle":"#n","props":{…its plain fields}}; bytes cross as
// {"$bytes":"<base64>"} both ways. A method that takes a function argument can't be called through the bridge.
// The names avoid call, connect, on and emit, which Godot's objects already have.
//
// An engine that can't be called from JS (GameMaker, a Python web build) never attaches: it calls poll() each frame,
// which takes the oldest waiting answer or event, or "" when there is none.

type Obj = Record<string, unknown>;
type Send = (json: string) => void;

export type Bridge = {
  attach(send: Send): void;
  poll(): string;
  request(id: number, target: string, method: string, argsJson: string): void;
  listen(sub: number, target: string, event: string): void;
  unlisten(sub: number): void;
  release(handle: string): void;
};

const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null;

function hasMethods(v: Obj): boolean {
  if (Array.isArray(v) || v instanceof Uint8Array || v instanceof ArrayBuffer) return false;
  // Every realm's Object.prototype (the one whose own prototype is null) is a plain object's, not methods of its own.
  for (let p: object | null = v; p && (p === v || Object.getPrototypeOf(p) !== null); p = Object.getPrototypeOf(p)) {
    for (const key of Object.getOwnPropertyNames(p)) {
      if (key === "constructor") continue;
      const d = Object.getOwnPropertyDescriptor(p, key);
      if (d && typeof d.value === "function") return true;
    }
  }
  return false;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Makes a bridge over `sdk`, an object whose fields are the SDK's parts (mp, leaderboards, saves, …). */
export function createBridge(sdk: Obj): Bridge {
  let send: Send | undefined;
  let nextHandle = 1;
  const handles = new Map<string, Obj>();
  const handleOf = new Map<Obj, string>();
  const subs = new Map<number, () => void>();
  // Until an engine attaches, answers and events wait here for poll(); past the cap the oldest go.
  const waiting: string[] = [];
  const deliver = (json: string) => {
    if (send) return send(json);
    waiting.push(json);
    if (waiting.length > 1000) waiting.shift();
  };

  const post = (message: Obj) => {
    let json: string;
    try {
      json = JSON.stringify(message);
    } catch {
      // A value JSON can't hold (a cycle, a BigInt) is answered as an error rather than lost.
      if (!("id" in message)) return;
      json = JSON.stringify({ id: message.id, ok: false, error: { code: "BAD_VALUE", message: "The answer can't be sent as JSON.", retryable: false } });
    }
    deliver(json);
  };

  function out(v: unknown, depth = 0): unknown {
    if (v === undefined || typeof v === "function") return null;
    if (!isObject(v)) return v;
    if (v instanceof Uint8Array) return { $bytes: toBase64(v) };
    if (v instanceof ArrayBuffer) return { $bytes: toBase64(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) return { $bytes: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    if (Array.isArray(v)) return v.map((x) => out(x, depth + 1));
    if (hasMethods(v)) {
      let id = handleOf.get(v);
      if (!id) {
        id = `#${nextHandle++}`;
        handles.set(id, v);
        handleOf.set(v, id);
      }
      if (depth > 0) return { $handle: id };
      const props: Obj = {};
      for (const key of Object.keys(v)) {
        const field = v[key];
        if (typeof field !== "function") props[key] = out(field, depth + 1);
      }
      return { $handle: id, props };
    }
    const plain: Obj = {};
    for (const key of Object.keys(v)) plain[key] = out(v[key], depth + 1);
    return plain;
  }

  function into(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(into);
    if (!isObject(v)) return v;
    if (typeof v.$bytes === "string" && Object.keys(v).length === 1) return fromBase64(v.$bytes);
    if (typeof v.$handle === "string" && handles.has(v.$handle)) return handles.get(v.$handle);
    const plain: Obj = {};
    for (const key of Object.keys(v)) plain[key] = into(v[key]);
    return plain;
  }

  function resolve(target: string): Obj {
    if (target.startsWith("#")) {
      const h = handles.get(target);
      if (!h) throw Object.assign(new Error(`No handle ${target}: it was released or never made.`), { code: "BAD_HANDLE" });
      return h;
    }
    let at: unknown = sdk;
    for (const part of target.split(".").filter(Boolean)) at = isObject(at) ? at[part] : undefined;
    if (!isObject(at)) throw Object.assign(new Error(`The SDK has no ${target}.`), { code: "UNKNOWN_TARGET" });
    return at;
  }

  function failure(error: unknown): Obj {
    const e = isObject(error) ? error : {};
    const code = typeof e.code === "string" ? e.code : error instanceof TypeError ? "BAD_REQUEST" : "ERROR";
    const result: Obj = {
      code,
      message: typeof e.message === "string" ? e.message : String(error),
      retryable: e.retryable === true,
    };
    if (typeof e.retryAfterMs === "number") result.retryAfterMs = e.retryAfterMs;
    return result;
  }

  return Object.freeze({
    attach(fn: Send) {
      send = fn;
      for (const json of waiting.splice(0)) fn(json);
    },

    poll() {
      return waiting.shift() ?? "";
    },

    request(id: number, target: string, method: string, argsJson: string) {
      let value: unknown;
      try {
        const self = resolve(target);
        const member = self[method];
        if (typeof member === "function") {
          const args = argsJson ? into(JSON.parse(argsJson)) : [];
          if (!Array.isArray(args)) throw new TypeError("The arguments are a JSON array.");
          value = (member as (...a: unknown[]) => unknown).apply(self, args);
        } else if (method in self) {
          value = member;
        } else {
          throw Object.assign(new Error(`${target} has no ${method}.`), { code: "UNKNOWN_METHOD" });
        }
      } catch (error) {
        post({ id, ok: false, error: failure(error) });
        return;
      }
      Promise.resolve(value).then(
        (v) => post({ id, ok: true, value: out(v) }),
        (error) => post({ id, ok: false, error: failure(error) }),
      );
    },

    listen(sub: number, target: string, event: string) {
      try {
        const self = resolve(target);
        const listener = (...args: unknown[]) => post({ sub, args: args.map((a) => out(a)) });
        // An event is either on(event, …)'s, or a method of its own such as store.onPurchase(…).
        const own = /^on[A-Z]/.test(event) && typeof self[event] === "function";
        if (!own && typeof self.on !== "function") throw Object.assign(new Error(`${target} has no events.`), { code: "UNKNOWN_METHOD" });
        const stop = own
          ? (self[event] as (l: (...a: unknown[]) => void) => unknown).call(self, listener)
          : (self.on as (e: string, l: (...a: unknown[]) => void) => unknown).call(self, event, listener);
        subs.get(sub)?.();
        subs.set(sub, typeof stop === "function" ? (stop as () => void) : () => {});
      } catch (error) {
        post({ sub, error: failure(error) });
      }
    },

    unlisten(sub: number) {
      subs.get(sub)?.();
      subs.delete(sub);
    },

    release(handle: string) {
      const h = handles.get(handle);
      if (!h) return;
      handles.delete(handle);
      handleOf.delete(h);
    },
  });
}
