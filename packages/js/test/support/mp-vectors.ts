// Test support: mp vectors.

import { setup } from "./parent.ts";

type Obj = Record<string, any>;
export type Outcome = { up: Obj[]; results: Record<string, Obj>; events: unknown[][]; room?: Obj; loaded: number };

/** JSON with null and absent keys left out, as the vectors compare. */
export function plain(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") {
    const out: Obj = {};
    for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) out[k] = plain(x);
    return out;
  }
  return v;
}

export async function runScenario(createNimble: (o: any) => any, v: Obj, welcome: Obj, eventNames: { room: string[]; mp: string[] }): Promise<Outcome> {
  const s = await setup(createNimble, { autoWelcome: false } as any);
  const { mp, room } = s.nimble;
  const g = s.parent.global;
  let loaded = 0;
  g.parent = { postMessage: (msg: Obj) => void (msg?.type === "nimble-loaded" && loaded++) };
  if (v.clipboard) g.navigator = { clipboard: { writeText: v.clipboard === "refuses" ? async () => { throw new Error("NotAllowedError"); } : async () => {} } };
  s.parent.onMessage((msg) => {
    if (msg.type === "nf:room:init") s.parent.send(welcome);
  });

  const events: unknown[][] = [];
  for (const name of eventNames.room) room.on(name, (...args: unknown[]) => events.push([name, ...args.map(copy)]));
  for (const name of eventNames.mp) mp.on(name, (...args: unknown[]) => events.push([name, ...args.map(copy)]));

  const requests = () => s.parent.received.map((r) => r.msg).filter((m) => m.type === "nf:mp:req");
  const answered = new Map<number, Obj>();
  const callOf = new Map<string, number>(); // a call's label → its request's index
  const results: Record<string, Obj> = {};
  const settled: Record<string, { state: string; value?: unknown; error?: any }> = {};

  for (const step of v.steps as Obj[]) {
    if (step.call) {
      const before = requests().length;
      const [target, ...path] = (step.call as string).split(".");
      let fn: any = target === "mp" ? mp : room;
      let self: any = fn;
      for (const part of path) {
        self = fn;
        fn = fn?.[part];
      }
      const ret = fn.apply(self, step.args);
      if (step.as) {
        const t = (settled[step.as] = { state: "pending" } as { state: string; value?: unknown; error?: any });
        if (ret && typeof ret.then === "function") ret.then((value: unknown) => Object.assign(t, { state: "ok", value }), (error: unknown) => Object.assign(t, { state: "error", error }));
        else Object.assign(t, { state: "ok", value: ret });
      }
      await s.run(20);
      if (step.as && requests().length > before) callOf.set(step.as, before);
    } else if (step.answer) {
      const all = requests();
      const to = step.to ?? [...all.keys()].reverse().find((i) => !answered.has(i));
      answered.set(to, step.answer);
      s.parent.send({ type: "nf:mp:res", id: all[to]!.id, ...step.answer });
      await s.run(20);
    } else if (step.down) {
      const msg = { ...step.down };
      if (step.idOf !== undefined) msg.id = requests()[step.idOf]!.id;
      s.parent.send(msg);
      await s.run(20);
    } else if (step.wait !== undefined) {
      await s.run(step.wait, { frameMs: 100 });
    }
  }
  await s.run(20);

  for (const [label, t] of Object.entries(settled)) {
    if (t.state === "pending") results[label] = { pending: true };
    else if (t.state === "ok") results[label] = t.value === undefined ? { ok: true } : { ok: true, value: copy(t.value) };
    else {
      const e = t.error;
      const index = callOf.get(label);
      const answer = index !== undefined ? answered.get(index) : undefined;
      const error: Obj = { code: e.code, retryable: e.retryable };
      for (const k of ["retryAfterMs", "allowed", "field", "reason"]) if (e[k] !== undefined) error[k] = e[k];
      if (answer?.error?.message !== undefined) error.message = e.message;
      results[label] = { error };
    }
  }
  const up = s.parent.received
    .map((r) => r.msg)
    .filter((m) => m.type !== "nf:room:init" && m.type !== "nf:room:ping")
    .map((m) => (m.type === "nf:mp:req" ? { ...m, id: "*" } : m));
  const out: Outcome = { up: copy(up) as Obj[], results, events, loaded };
  if (v.room) out.room = copy({ code: room.code, inviteUrl: room.inviteUrl, isHost: room.isHost, players: room.players }) as Obj;
  return out;
}

/** An event's argument or a call's value as JSON (a NimbleError as the vectors write errors). */
function copy(v: unknown): unknown {
  if (v instanceof Error && "code" in v) {
    const e = v as Obj;
    const out: Obj = { code: e.code, retryable: e.retryable };
    for (const k of ["retryAfterMs", "allowed", "field", "reason"]) if (e[k] !== undefined) out[k] = e[k];
    return out;
  }
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}
