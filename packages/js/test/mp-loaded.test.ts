// Tests: mp loaded.

import assert from "node:assert/strict";
import test from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { setup } from "./support/parent.ts";
import { FakeShell, ok, track } from "./support/shell.ts";

type Obj = Record<string, any>;

/** A Nimble with a shell on its port, and the messages its window posts to its parent. */
async function withParent(opts: Parameters<typeof setup>[1] = {}) {
  const s = await setup(sdk.createNimble, opts);
  const shell = new FakeShell(s);
  const posted: unknown[] = [];
  s.parent.global.parent = { postMessage: (msg: unknown, target: unknown) => void posted.push({ msg, target }) };
  return { s, shell, mp: s.nimble.mp as Obj, posted };
}
const loaded = (posted: unknown[]) => posted.filter((p) => (p as Obj).msg?.type === "nimble-loaded");

test("b: mp.init() resolving posts nimble-loaded to the parent once; a second init posts nothing more", async () => {
  const { s, mp, posted } = await withParent();
  assert.deepEqual(loaded(posted), [], "nothing before a call");
  const init = track(mp.init());
  await s.run(100);
  assert.equal(init.state, "resolved");
  assert.deepEqual(loaded(posted), [{ msg: { type: "nimble-loaded" }, target: "*" }]);
  await mp.init();
  await s.run(100);
  assert.equal(loaded(posted).length, 1);
});

test("b: an unavailable init (the shell's off, or no answer in 3 s) posts it too: the game still shows", async () => {
  const off = await withParent();
  off.shell.handlers.init = () => ok({ available: false, reason: "off" });
  void off.mp.init();
  await off.s.run(100);
  assert.equal(loaded(off.posted).length, 1, "off");
  const silent = await withParent();
  silent.shell.handlers.init = () => undefined;
  void silent.mp.init();
  await silent.s.run(3100, { frameMs: 100 });
  assert.equal(loaded(silent.posted).length, 1, "no answer");
});

test("b: mp.loaded() posts it at once, and init then posts nothing; a second mp.loaded() posts nothing", async () => {
  const { s, mp, posted } = await withParent();
  assert.equal(typeof mp.loaded, "function", "mp.loaded");
  mp.loaded();
  assert.equal(loaded(posted).length, 1, "at once");
  mp.loaded();
  void mp.init();
  await s.run(100);
  assert.equal(loaded(posted).length, 1, "once in all");
});

test("b: a window that isn't framed (no parent, or its parent is itself) is posted nothing, and init settles", async () => {
  for (const parentOf of [() => undefined, (g: Obj) => g]) {
    const s = await setup(sdk.createNimble, { noBridge: true });
    const posted: unknown[] = [];
    const global = s.parent.global;
    global.parent = parentOf(global);
    if (global.parent) global.postMessage = (msg: unknown) => void posted.push(msg);
    const init = track((s.nimble.mp as Obj).init());
    await s.run(3100, { frameMs: 100 });
    assert.equal(init.state, "resolved");
    assert.deepEqual(posted, []);
  }
});
