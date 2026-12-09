// nimblefox.global.js: the whole SDK as globalThis.NimbleFoxSDK, with the engine bridge as globalThis.NimbleFoxBridge,
// in a classic script, for an engine that loads JS by evaluating it (Godot's JavaScriptBridge.eval).
import { createBridge } from "./bridge.ts";
import { achievements, data, isFramed, leaderboards, loaded, mp, net, player, room, saves, social, store, SDK_VERSION } from "./index.ts";

const g = globalThis as unknown as { NimbleFoxSDK?: unknown; NimbleFoxBridge?: unknown };
if (!g.NimbleFoxSDK) {
  const sdk = Object.freeze({ mp, room, net, social, player, saves, data, achievements, leaderboards, store, loaded, isFramed, version: SDK_VERSION });
  g.NimbleFoxSDK = sdk;
  g.NimbleFoxBridge = createBridge(sdk);
}
