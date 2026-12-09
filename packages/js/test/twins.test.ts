// Tests: twins.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import * as sdk from "../src/multiplayer/nimble-multiplayer.ts";
import { GOLDEN_DIR } from "./support/vectors.ts";
import { buildBundle, type Built } from "./support/bundle.ts";

const golden = JSON.parse(readFileSync(join(GOLDEN_DIR, "twins.json"), "utf8"));

let built: Built | undefined;
let buildError: unknown;
before(async () => {
  try {
    built = await buildBundle();
  } catch (e) {
    buildError = e;
  }
});
after(() => built?.dispose());

function bundle(): Record<string, any> {
  if (!built) throw buildError instanceof Error ? buildError : new Error(String(buildError));
  return built.module;
}

test("twins' parity (TS side): the golden file covers the four shipped twins, 600 steps each", () => {
  assert.deepEqual(Object.keys(golden.models).sort(), ["ArcadeCar", "Platformer2D", "TopDown2D", "Walker3D"]);
  assert.equal(golden.tolerance, 1e-4);
  for (const c of golden.cases) assert.equal(c.inputs.length, 600, c.id);
});

function check(c: any, step: (state: any, input: any) => any) {
  let state = { ...c.initial };
  const byStep = new Map<number, Record<string, number | boolean>>(c.checkpoints.map((p: any) => [p.step, p.state]));
  const off: string[] = [];
  for (let n = 1; n <= c.inputs.length && off.length <= 5; n++) {
    const input = Object.fromEntries(c.inputFields.map((f: string, i: number) => [f, c.inputs[n - 1][i]]));
    state = step(state, input);
    const want = byStep.get(n);
    if (!want) continue;
    for (const [k, w] of Object.entries(want)) {
      const got = state[k];
      if (typeof w === "boolean" ? got !== w : !(typeof got === "number" && Math.abs(got - w) <= golden.tolerance)) off.push(`step ${n} ${k}: ${got} vs ${w}`);
    }
  }
  assert.deepEqual(off, [], c.id);
}

for (const [side, get] of [["source", () => sdk as Record<string, any>], ["bundle", bundle]] as const) {
  for (const c of golden.cases) {
    test(`twins' parity (TS side, ${side}): ${c.model} ${c.id} within 1e-4 of the golden checkpoints over 600 steps`, () => {
      const m = get();
      check(c, (s, i) => m.MOVEMENT_MODELS[c.model].step(s, i, c.params, c.dt));
      const model = m.createMovementModel(c.model, c.params);
      check(c, (s, i) => model.step(s, i, c.dt));
    });
  }
}

test("twins' parity (TS side): each twin declares the golden file's parameters, state and input fields", () => {
  for (const [name, spec] of Object.entries<any>(golden.models)) {
    const model = (sdk as any).MOVEMENT_MODELS[name];
    assert.deepEqual([model.params, model.state, model.input], [spec.params, spec.state, spec.input], name);
  }
});
