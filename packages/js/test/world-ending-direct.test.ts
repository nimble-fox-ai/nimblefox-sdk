// Tests: world ending direct.

import assert from "node:assert/strict";
import test from "node:test";
import { createNimble } from "../src/multiplayer/nimble-multiplayer.ts";
import { setup } from "./support/parent.ts";

test("direct: the host's world_ending frame raises world_ending {endsAt, reason}, and the 4000 world_resting close closes the room \"world_resting\"", async () => {
  const s = await setup(createNimble, { transport: "direct", random: () => 0.5 });
  const seen: unknown[] = [];
  s.nimble.room.on("world_ending", (e: unknown) => seen.push(e));
  s.nimble.room.connect({ mode: "duel" });
  await s.run(50);
  s.parent.send({ type: "nf:room:status", state: "connecting" });
  await s.run(1000);
  const sock = s.net.sockets[0];
  assert.equal(sock?.readyState, 1, "the direct socket is open");
  sock.serverText({ type: "world_ending", endsAt: 1_765_000_300_000, reason: "world_hours" });
  await s.run(100);
  assert.deepEqual(seen, [{ endsAt: 1_765_000_300_000, reason: "world_hours" }]);
  sock.drop(4000, "world_resting");
  await s.run(100);
  assert.deepEqual(s.named("closed").at(-1), ["world_resting"]);
});
