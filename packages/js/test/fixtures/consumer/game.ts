// A game's use of the package as npm installs it: every part through the main entry and its own entry.
import { achievements, data, leaderboards, loaded, mp, NimbleError, player, room, saves, store, type MpSession, type Purchase } from "@nimblefox/sdk";
import { room as sameRoom } from "@nimblefox/sdk/multiplayer";
import { leaderboards as boards } from "@nimblefox/sdk/leaderboards";
import { saves as sameSaves } from "@nimblefox/sdk/player";
import { store as sameStore } from "@nimblefox/sdk/store";
import { loaded as sameLoaded } from "@nimblefox/sdk/loaded";

export async function start(): Promise<void> {
  const session: MpSession = await mp.init();
  if (session.available) {
    room.on("event", ({ type, data: body }) => console.log(type, body));
    await mp.quickPlay({ mode: "duel" }).catch((error: unknown) => {
      if (error instanceof NimbleError) console.log(error.code, error.retryable);
    });
  }
  const me = await player.get();
  const progress = (await saves.load<{ level: number }>()) ?? { level: 1 };
  saves.save(progress, { progress: progress.level });
  await data.set("settings", { volume: 0.5 });
  const unlocked: boolean = (await achievements.unlock("first-win")).unlocked;
  const { rank } = await leaderboards.submit("best", 10, { meta: { level: progress.level } });
  const top = await boards.get("best", { scope: "week", count: 5 });
  store.onPurchase((purchase: Purchase) => sameStore.confirm(purchase.order));
  console.log(me.name, unlocked, rank, top.entries.length, sameRoom === room, sameSaves.status);
  loaded();
  sameLoaded();
}
