// Tests: jslib.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const unity = fileURLToPath(new URL("..", import.meta.url));
const jslibPath = join(unity, "Plugins/WebGL/NimbleMultiplayer.jslib");
const jslib = () => {
  assert.ok(existsSync(jslibPath), "packages/unity/com.nimblefox.multiplayer/Plugins/WebGL/NimbleMultiplayer.jslib exists");
  return readFileSync(jslibPath, "utf8");
};
/** The source without comments, so a comment naming a forbidden call doesn't count, and a commented-out export doesn't either. */
const code = () => jslib().replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");

test("the .jslib merges NFMP_Init, NFMP_Send, NFMP_Poll, NFMP_Now, NFMP_Visibility and NFMP_Shutdown into LibraryManager.library", () => {
  const src = code();
  assert.match(src, /mergeInto\s*\(\s*LibraryManager\.library\s*,/);
  for (const name of ["NFMP_Init", "NFMP_Send", "NFMP_Poll", "NFMP_Now", "NFMP_Visibility", "NFMP_Shutdown"])
    assert.match(src, new RegExp(`\\b${name}\\s*:\\s*function\\b|\\b${name}\\s*\\(`), name);
});

test("the .jslib takes the port from __nfRoom and adds no window message listener (nor onmessage on window, self or globalThis)", () => {
  const src = code();
  assert.match(src, /__nfRoom/, "it reads __nfRoom");
  const bare = /(^|[^.\w$])addEventListener\s*\(\s*["'`]message["'`]/m;
  const global = /\b(window|self|globalThis|top|parent|document)\s*\.\s*addEventListener\s*\(\s*["'`]message["'`]/;
  const property = /\b(window|self|globalThis)\s*\.\s*onmessage\s*=|(^|[^.\w$])onmessage\s*=/m;
  assert.doesNotMatch(src, bare, "no bare addEventListener('message')");
  assert.doesNotMatch(src, global, "no window/self/globalThis addEventListener('message')");
  assert.doesNotMatch(src, property, "no window.onmessage");
});

test("delivery is pull-based: the .jslib calls no SendMessage and no dynCall/makeDynCall/wasmTable callback into C#", () => {
  const src = code();
  for (const forbidden of [/\bSendMessage\s*\(/, /\bdynCall\w*\s*\(/, /\{\{\{\s*makeDynCall/, /\bwasmTable\b/, /\bgetWasmTableEntry\b/])
    assert.doesNotMatch(src, forbidden, String(forbidden));
});

test("no C# file of the Unity layer calls SendMessage", () => {
  const runtime = join(unity, "Runtime");
  assert.ok(existsSync(runtime), "packages/unity/com.nimblefox.multiplayer/Runtime exists");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".cs")) files.push(path);
    }
  };
  walk(runtime);
  assert.ok(files.length > 0, "the Unity layer has C# files");
  for (const file of files) {
    const src = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(src, /\bSendMessage\s*\(|\bBroadcastMessage\s*\(|\bSendMessageUpwards\s*\(/, file);
  }
});
