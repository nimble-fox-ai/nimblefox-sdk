// Tests: vectors waiting room.

import assert from "node:assert/strict";
import test from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { expandMessage, readVectors } from "./support/vectors.ts";
import { joinedRoom } from "./support/parent.ts";

const downs = readVectors("bridge.jsonl").filter((v) => v.slice === "waiting-room" && v.op === "control" && v.dir === "down");

test("down control vectors through the receive path: accepted ones taken, refused or unknown ones raise nothing and are counted", async () => {
  assert.ok(downs.length >= 40, `${downs.length} down vectors`);
  const failures: string[] = [];
  for (const v of downs) {
    const s = await joinedRoom(sdk.createNimble);
    const before = s.events.length;
    const dropped = s.nimble.debug.dropped;
    try {
      s.parent.port.postMessage(expandMessage(v.msg));
      await s.run(20);
      if (v.expect.action === "accept") {
        if (s.nimble.debug.dropped !== dropped) failures.push(`${v.id} (accept) ${v.note}: dropped by the SDK`);
      } else {
        const raised = s.events.slice(before).map((e) => e.name);
        if (raised.length) failures.push(`${v.id} (${v.expect.action}) ${v.note}: raised ${raised.join(",")}`);
        if (s.nimble.debug.dropped !== dropped + 1) failures.push(`${v.id} ${v.note}: debug.dropped ${dropped} -> ${s.nimble.debug.dropped}`);
      }
    } catch (e) {
      failures.push(`${v.id}: threw ${(e as Error).message}`);
    }
    if (s.parent.problems.length) failures.push(`${v.id}: the SDK sent ${s.parent.problems[0]}`);
  }
  assert.deepEqual(failures, []);
});
