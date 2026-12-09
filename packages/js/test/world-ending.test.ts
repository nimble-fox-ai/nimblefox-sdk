// Tests: world ending.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { card, joinedMessage, PID_A, PID_B, setup } from "./support/parent.ts";
import { FakeShell, ORIGIN, ok, track } from "./support/shell.ts";

type Obj = Record<string, any>;
const SERVER_INFO = {
  roomId: "srv-eu-1", code: "", mode: "world", access: "public", maxPlayers: 16, region: "fra", isHost: true, start: "auto",
  server: "eu-1", inviteUrl: `${ORIGIN}/?server=eu-1`,
};

async function onServer() {
  const s = await setup(sdk.createNimble);
  const shell = new FakeShell(s);
  const mp = s.nimble.mp as Obj;
  const room = s.nimble.room as Obj;
  const init = track(mp.init());
  await s.run(100);
  assert.equal(init.state, "resolved", "mp.init() resolves");
  shell.handlers.joinServer = (args) => {
    s.clock.setTimeout(() => {
      const msg = joinedMessage({ mode: "world", hostPid: PID_A, players: [card(PID_A, 0, { you: true }), card(PID_B, 1)], serverTime: s.clock.now() + 50_000 });
      s.parent.port.postMessage({ ...msg, room: { ...msg.room, id: SERVER_INFO.roomId }, server: { id: args.id, stateVersion: 1 } });
    }, 5);
    return ok({ ...SERVER_INFO, server: args.id });
  };
  const joined = track(mp.joinServer("eu-1"));
  await s.run(100);
  assert.equal(joined.state, "resolved", `joinServer resolves: ${joined.error}`);
  return { s, room };
}

test("nf:room:server world_ending raises room.on(\"world_ending\", {endsAt, reason}); the end closes the room \"world_resting\"", async () => {
  const t = await onServer();
  const seen: Obj[] = [];
  t.room.on("world_ending", (e: Obj) => seen.push(e));
  t.s.parent.send({ type: "nf:room:server", event: "world_ending", endsAt: 1_765_000_300_000, reason: "world_hours" });
  await t.s.run(100);
  assert.deepEqual(seen, [{ endsAt: 1_765_000_300_000, reason: "world_hours" }]);
  t.s.parent.send({ type: "nf:room:left", reason: "world_resting" });
  await t.s.run(100);
  assert.deepEqual(t.s.named("closed").at(-1), ["world_resting"]);
});
