// nimblefox-services.global.js: the SDK's services without multiplayer and the store (player, saves, data,
// achievements, leaderboards, loaded) as globalThis.NimbleFoxSDK, with the engine bridge as globalThis.NimbleFoxBridge.
// The Unity platform package prepends it to the build (a .jspre): Unity games get multiplayer and the store in C#.
import { createBridge } from "./bridge.ts";
import { achievements, data, player, saves } from "./player.js";
import { leaderboards } from "./leaderboards.ts";
import { isFramed, loaded } from "./loaded.ts";

const g = globalThis as unknown as { NimbleFoxSDK?: unknown; NimbleFoxBridge?: unknown };
if (!g.NimbleFoxSDK) {
  const sdk = Object.freeze({ player, saves, data, achievements, leaderboards, loaded, isFramed });
  g.NimbleFoxSDK = sdk;
  g.NimbleFoxBridge = createBridge(sdk);
}
