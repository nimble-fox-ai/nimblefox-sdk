// Tests: world ending cancelled.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createNimble } from "../src/multiplayer/nimble-multiplayer.ts";
import { joinedRoom, setup } from "./support/parent.ts";

test("bridge: nf:room:server world_ending_cancelled raises room.on(\"world_ending_cancelled\", {endsAt}), and the room plays on", async () => {
  const s = await joinedRoom(createNimble);
  const seen: unknown[] = [];
  s.nimble.room.on("world_ending_cancelled", (e: unknown) => seen.push(e));
  s.parent.send({ type: "nf:room:server", event: "world_ending", endsAt: 1_765_000_300_000, reason: "world_hours" });
  s.parent.send({ type: "nf:room:server", event: "world_ending_cancelled", endsAt: 1_765_000_300_000 });
  await s.run(100);
  assert.deepEqual(seen, [{ endsAt: 1_765_000_300_000 }]);
  assert.deepEqual(s.named("closed"), [], "nothing closed");
});

test("direct: the host's world_ending_cancelled frame raises world_ending_cancelled {endsAt}", async () => {
  const s = await setup(createNimble, { transport: "direct", random: () => 0.5 });
  const seen: unknown[] = [];
  s.nimble.room.on("world_ending_cancelled", (e: unknown) => seen.push(e));
  s.nimble.room.connect({ mode: "duel" });
  await s.run(50);
  s.parent.send({ type: "nf:room:status", state: "connecting" });
  await s.run(1000);
  const sock = s.net.sockets[0];
  assert.equal(sock?.readyState, 1, "the direct socket is open");
  sock.serverText({ type: "world_ending", endsAt: 1_765_000_300_000, reason: "world_hours" });
  sock.serverText({ type: "world_ending_cancelled", endsAt: 1_765_000_300_000 });
  await s.run(100);
  assert.deepEqual(seen, [{ endsAt: 1_765_000_300_000 }]);
  assert.deepEqual(s.named("closed"), []);
});
