// A game without a bundler that copied dist/nimblefox.js and its typings beside its own files.
import { leaderboards, mp, player, room } from "../../../dist/nimblefox.js";
import { mp as onlyMp } from "../../../dist/nimble-multiplayer.js";
import { saves } from "../../../dist/nimble-player.js";

export async function start(): Promise<void> {
  const session = await mp.init();
  const seat = session.available ? await onlyMp.createRoom({ mode: "duel" }) : undefined;
  console.log(seat?.code, room.isHost, (await player.get()).guest, saves.status);
  await leaderboards.submit("best", 1);
}
