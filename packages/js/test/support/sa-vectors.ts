// Test support: runs spectator-action scenarios from protocol/vectors/mp-spectator-actions.jsonl.

import { setup } from "./parent.ts";

type Obj = Record<string, any>;
export type Outcome = { up: Obj[]; results: Record<string, Obj>; events: unknown[][] };

export async function runSaScenario(createNimble: (o: any) => any, v: Obj, welcome: Obj, eventNames: { room: string[]; mp: string[] }): Promise<Outcome> {
  const s = await setup(createNimble, { autoWelcome: false } as any);
  const { mp, room } = s.nimble;
  s.parent.global.parent = { postMessage: () => {} };
  s.parent.onMessage((msg) => {
    if (msg.type === "nf:room:init") s.parent.send(welcome);
  });

  const events: unknown[][] = [];
  for (const name of eventNames.room) room.on(name, (...args: unknown[]) => events.push([name, ...args.map(copy)]));
  for (const name of eventNames.mp) mp.on(name, (...args: unknown[]) => events.push([name, ...args.map(copy)]));

  const posted = () => s.parent.received.map((r) => r.msg);
  const requests = () => posted().filter((m) => m.type === "nf:mp:req");
  const withRequestId = () => posted().filter((m) => m.type !== "nf:mp:req" && typeof m.requestId === "string");
  const answered = new Set<number>();
  const settled: Record<string, { state: string; value?: unknown; error?: any }> = {};

  for (const step of v.steps as Obj[]) {
    if (step.call) {
      const [target, ...path] = (step.call as string).split(".");
      let fn: any = target === "mp" ? mp : room;
      let self: any = fn;
      for (const part of path) {
        self = fn;
        fn = fn?.[part];
      }
      if (typeof fn !== "function") throw new Error(`${step.call} isn't a function of the SDK`);
      let ret: any;
      let thrown: unknown;
      try {
        ret = fn.apply(self, step.args);
      } catch (e) {
        thrown = e;
      }
      if (step.as) {
        const t = (settled[step.as] = { state: "pending" } as { state: string; value?: unknown; error?: any });
        if (thrown !== undefined) Object.assign(t, { state: "error", error: thrown });
        else if (ret && typeof ret.then === "function") ret.then((value: unknown) => Object.assign(t, { state: "ok", value }), (error: unknown) => Object.assign(t, { state: "error", error }));
        else Object.assign(t, { state: "ok", value: ret });
      } else if (thrown !== undefined) throw thrown;
      await s.run(20);
    } else if (step.get) {
      const [target, ...path] = (step.get as string).split(".");
      let value: any = target === "mp" ? mp : room;
      for (const part of path) value = value?.[part];
      settled[step.as] = { state: "ok", value };
      await s.run(20);
    } else if (step.answer) {
      const all = requests();
      const to = [...all.keys()].reverse().find((i) => !answered.has(i))!;
      answered.add(to);
      s.parent.send({ type: "nf:mp:res", id: all[to]!.id, ...step.answer });
      await s.run(20);
    } else if (step.down) {
      const msg = { ...step.down };
      if (step.requestIdOf !== undefined) msg.requestId = withRequestId()[step.requestIdOf]?.requestId;
      s.parent.send(msg);
      await s.run(20);
    } else if (step.wait !== undefined) {
      await s.run(step.wait, { frameMs: 100 });
    }
  }
  await s.run(20);

  const results: Record<string, Obj> = {};
  for (const [label, t] of Object.entries(settled)) {
    if (t.state === "pending") results[label] = { pending: true };
    else if (t.state === "ok") results[label] = t.value === undefined ? { ok: true } : { ok: true, value: copy(t.value) };
    else results[label] = { error: copy(t.error) as Obj };
  }
  const up = posted()
    .filter((m) => m.type !== "nf:room:init" && m.type !== "nf:room:ping")
    .map((m) => (m.type === "nf:mp:req" ? { ...m, id: "*" } : typeof m.requestId === "string" ? { ...m, requestId: "*" } : m));
  return { up: copy(up) as Obj[], results, events };
}

/** An event's argument or a call's value as JSON (a NimbleError as the vectors write errors). */
function copy(v: unknown): unknown {
  if (v instanceof Error && "code" in v) {
    const e = v as Obj;
    const out: Obj = { code: e.code, retryable: e.retryable };
    for (const k of ["retryAfterMs", "allowed", "field", "reason"]) if (e[k] !== undefined) out[k] = e[k];
    return out;
  }
  if (v instanceof Error) return { code: `not a NimbleError: ${v.message}` };
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}
