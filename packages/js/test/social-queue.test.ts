// Tests: social queue.

import assert from "node:assert/strict";
import test from "node:test";
import { createNimble, NimbleError } from "../src/multiplayer/nimble-multiplayer.ts";
import { joinedMessage, setup, type Msg, type Setup } from "./support/parent.ts";

const socials = (s: Setup) => s.parent.received.filter((r) => r.msg.type.startsWith("nf:social:"));
const settled = <T,>(p: Promise<T>) => {
  const box: { done: boolean; value?: T; error?: any } = { done: false };
  p.then((v) => Object.assign(box, { done: true, value: v }), (e) => Object.assign(box, { done: true, error: e }));
  return box;
};
const result = (s: Setup, m: Msg, body: Record<string, unknown>) => s.parent.send({ type: "nf:social:result", requestId: m.requestId, ...body });

test("social: calls made before the port is ready wait, then go out once, in call order, after nf:room:init", async () => {
  const s = await setup(createNimble, { attach: false });
  const a = settled(s.nimble.social.submitScore("best", 1234, { lap: 2 }));
  const b = settled(s.nimble.social.getLeaderboard("best"));
  const c = settled(s.nimble.social.getCounter("water"));
  await s.run(5000);
  assert.equal(s.parent.received.length, 0, "nothing can be sent without the port");
  s.parent.attach();
  await s.run(100);
  const types = s.parent.messages().map((m) => m.type);
  assert.deepEqual(types, ["nf:room:init", "nf:social:submit", "nf:social:leaderboard", "nf:social:counter"]);
  const [submit, board, counter] = s.parent.messages().slice(1);
  assert.deepEqual([submit.board, submit.score, submit.meta], ["best", 1234, { lap: 2 }]);
  assert.deepEqual([board.board, board.scope, board.count], ["best", "global", 10]);
  assert.equal(counter.counter, "water");
  for (const m of [submit, board, counter]) assert.match(m.requestId, /^[A-Za-z0-9_-]{1,64}$/);
  assert.equal(new Set([submit, board, counter].map((m) => m.requestId)).size, 3);
  result(s, submit, { ok: true, data: { rank: 3, best: 1234, isBest: true } });
  result(s, board, { ok: true, data: { entries: [] } });
  result(s, counter, { ok: false, code: "NOT_ALLOWED" });
  await s.run(50);
  assert.deepEqual(a.value, { rank: 3, best: 1234, isBest: true });
  assert.deepEqual(b.value, { entries: [] });
  assert.ok(c.error instanceof NimbleError && c.error.code === "NOT_ALLOWED", String(c.error));
  await s.run(30_000);
  assert.equal(socials(s).length, 3, "nothing is sent again after its result");
  assert.deepEqual(s.parent.problems, []);
});

test("social: showLeaderboard sends nf:social:show with no requestId; getLeaderboard takes scope and count", async () => {
  const s = await setup(createNimble);
  s.nimble.social.showLeaderboard("best");
  void s.nimble.social.getLeaderboard("best", "friends", 5);
  await s.run(50);
  const [show, board] = socials(s).map((r) => r.msg);
  assert.deepEqual([show.type, show.board, show.requestId], ["nf:social:show", "best", undefined]);
  assert.deepEqual([board.scope, board.count], ["friends", 5]);
});

test("a retryable result keeps the call queued; it is sent again with the same requestId after 0.25-10 s, and settles once", async () => {
  const s = await setup(createNimble);
  const p = settled(s.nimble.social.submitScore("best", 50));
  await s.run(50);
  const first = socials(s)[0];
  result(s, first.msg, { ok: false, code: "NETWORK" });
  await s.run(11_000);
  const sends = socials(s);
  assert.equal(sends.length, 2, "sent again once");
  assert.equal(sends[1].msg.requestId, first.msg.requestId, "the same requestId, so the platform can de-duplicate");
  const wait = sends[1].at - first.at;
  assert.ok(wait >= 250 && wait <= 10_100, `retried after ${wait} ms`);
  assert.equal(p.done, false);
  result(s, sends[1].msg, { ok: true, data: { rank: 1, best: 50, isBest: true } });
  await s.run(50);
  assert.deepEqual(p.value, { rank: 1, best: 50, isBest: true });
  result(s, sends[1].msg, { ok: true, data: { rank: 9, best: 50, isBest: false } }); // a duplicate answer
  await s.run(30_000);
  assert.deepEqual(p.value, { rank: 1, best: 50, isBest: true });
  assert.equal(socials(s).length, 2);
});

test("RATE_LIMITED with retryAfterMs is not sent again before retryAfterMs", async () => {
  const s = await setup(createNimble);
  void s.nimble.social.submitScore("best", 50);
  await s.run(50);
  const first = socials(s)[0];
  s.parent.send({ type: "nf:social:result", requestId: first.msg.requestId, ok: false, code: "RATE_LIMITED", retryAfterMs: 6000 });
  await s.run(20_000);
  const again = socials(s)[1];
  assert.ok(again, "sent again");
  assert.ok(again.at - first.at >= 6000, `sent again after ${again.at - first.at} ms`);
});

test("no answer within 10 s counts as TIMEOUT: the call is sent again with the same requestId", async () => {
  const s = await setup(createNimble);
  const p = settled(s.nimble.social.getCounter("water"));
  await s.run(50);
  const first = socials(s)[0];
  await s.run(9_000);
  assert.equal(socials(s).length, 1, "not before 10 s");
  await s.run(12_000);
  const sends = socials(s);
  assert.ok(sends.length >= 2, "sent again after the timeout");
  assert.equal(sends[1].msg.requestId, first.msg.requestId);
  assert.ok(sends[1].at - first.at >= 10_000);
  result(s, first.msg, { ok: true, data: { value: 12 } });
  await s.run(50);
  assert.deepEqual(p.value, { value: 12 });
});

test("calls made while offline queue, survive a minute of NETWORK answers, and each succeeds exactly once when back online", async () => {
  const s = await setup(createNimble);
  let online = false;
  const answered = new Map<string, number>();
  s.parent.onMessage((m) => {
    if (!m.type.startsWith("nf:social:") || !m.requestId) return;
    if (!online) return result(s, m, { ok: false, code: "NETWORK" });
    answered.set(m.requestId, (answered.get(m.requestId) ?? 0) + 1);
    result(s, m, { ok: true, data: { echo: m.requestId } });
  });
  const calls = [
    settled(s.nimble.social.submitScore("best", 10)),
    settled(s.nimble.social.submitScore("laps", 3)),
    settled(s.nimble.social.getLeaderboard("best", "week", 20)),
  ];
  await s.run(60_000);
  assert.ok(calls.every((c) => !c.done), "nothing settles while offline, and nothing throws");
  online = true;
  await s.run(15_000);
  assert.ok(calls.every((c) => c.done && !c.error), "every call resolved once back online");
  assert.equal(answered.size, 3);
  assert.ok([...answered.values()].every((n) => n === 1), "each was answered (sent while online) exactly once");
  const before = socials(s).length;
  await s.run(30_000);
  assert.equal(socials(s).length, before, "nothing more is sent");
});

test("social: addToCounter deltas are summed per counter and sent at most every 5 s; every call resolves with its batch's result", async () => {
  const s = await setup(createNimble);
  s.parent.onMessage((m) => {
    if (m.type === "nf:social:counter:add") result(s, m, { ok: true, data: { value: 100 + m.delta } });
  });
  const first = [1, 2, 3].map((d) => settled(s.nimble.social.addToCounter("water", d)));
  const other = settled(s.nimble.social.addToCounter("seeds", 4));
  await s.run(6000);
  const adds = () => s.parent.messages("nf:social:counter:add");
  assert.deepEqual(adds().map((m) => [m.counter, m.delta]).sort(), [["seeds", 4], ["water", 6]]);
  await s.run(50);
  assert.ok(first.every((c) => c.done && (c.value as any).value === 106));
  assert.equal((other.value as any).value, 104);
  const firstAt = s.parent.received.find((r) => r.msg.type === "nf:social:counter:add" && r.msg.counter === "water")!.at;
  void s.nimble.social.addToCounter("water", 1);
  await s.run(50);
  void s.nimble.social.addToCounter("water", 1);
  await s.run(6000);
  const water = s.parent.received.filter((r) => r.msg.type === "nf:social:counter:add" && r.msg.counter === "water");
  assert.equal(water.length, 2);
  assert.equal(water[1].msg.delta, 2);
  assert.ok(water[1].at - firstAt >= 5000, `two batches ${water[1].at - firstAt} ms apart`);
  assert.deepEqual(s.parent.problems, []);
});

test("a social call with a value that has no JSON (a BigInt) is refused with BAD_REQUEST, sends nothing, and doesn't block the lobby message or later calls", async () => {
  const s = await setup(createNimble, { attach: false });
  const bad = settled(s.nimble.social.submitScore("best", 1, { n: 1n }));
  s.nimble.room.connect({ mode: "duel" });
  const good = settled(s.nimble.social.getCounter("water"));
  s.parent.attach();
  await s.run(100);
  assert.deepEqual(s.parent.messages().map((m) => m.type), ["nf:room:init", "nf:room:lobby", "nf:social:counter"], "init, the lobby and the good call go out; the bad call doesn't");
  assert.equal(s.parent.messages("nf:room:lobby")[0].mode, "duel");
  assert.ok(bad.done && bad.error instanceof NimbleError && bad.error.code === "BAD_REQUEST", `the bad call: ${String(bad.error)}`);
  result(s, s.parent.messages("nf:social:counter")[0], { ok: true, data: { value: 7 } });
  s.parent.port.postMessage(joinedMessage({ serverTime: s.clock.now() + 50_000 }));
  await s.run(50);
  assert.deepEqual(good.value, { value: 7 });
  assert.equal(s.named("ready").length, 1, "the room still joins");
  // after welcome too: refused at once, not thrown, nothing sent
  const later = settled(s.nimble.social.submitScore("best", 2, { n: 2n }));
  await s.run(11_000);
  assert.ok(later.done && later.error instanceof NimbleError && later.error.code === "BAD_REQUEST", `after welcome: ${String(later.error)}`);
  assert.equal(s.parent.messages("nf:social:submit").length, 0);
  assert.deepEqual(s.parent.problems, []);
});
