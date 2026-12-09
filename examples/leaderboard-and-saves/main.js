// A single-player game that keeps the player's progress with saves and posts each round's score to a leaderboard
// that nimblefox.json declares ("best"). Both work offline too: saves run in memory, and the board says it isn't here.
import { leaderboards, loaded, saves } from "./nimblefox.js";

const $ = (id) => document.getElementById(id);
const ROUND_MS = 10_000;
let score = 0;
let endsAt = 0;

// The save is the player's own JSON: on their Nimble Fox account when signed in, on this device otherwise.
let progress = { best: 0, rounds: 0 };
let canSave = true;
try {
  progress = (await saves.load()) ?? progress; // null: no save yet
} catch (error) {
  canSave = false; // never write a fresh save over progress that couldn't be read
  $("saved").textContent = `Your progress couldn't be loaded (${error.code}), so this visit won't save it.`;
}
showProgress();
loaded(); // the save is in and the first screen shows: let the player in (sent once per page)

const savedWords = { synced: "Progress saved to your account.", local: "Progress saved on this device.", waiting: "Saving…", blocked: "Progress isn't being saved." };
const showSaved = () => {
  $("saved").textContent = saves.local ? "Progress is kept for this page only: no Nimble Fox page is around the game." : savedWords[saves.status];
};
if (canSave) {
  saves.on("status", showSaved);
  showSaved();
}

function showProgress() {
  $("progress").textContent = progress.rounds ? `Your best: ${progress.best} · rounds played: ${progress.rounds}` : "Your first round!";
}

function moveTarget() {
  const field = $("field"), target = $("target");
  target.style.left = `${Math.random() * (field.clientWidth - target.offsetWidth)}px`;
  target.style.top = `${Math.random() * (field.clientHeight - target.offsetHeight)}px`;
}

$("start").addEventListener("click", () => {
  score = 0;
  endsAt = performance.now() + ROUND_MS;
  $("start").hidden = true;
  $("target").hidden = false;
  moveTarget();
  tick();
});

$("target").addEventListener("pointerdown", () => {
  score += 1;
  moveTarget();
});

function tick() {
  const left = endsAt - performance.now();
  if (left <= 0) return endRound();
  $("info").textContent = `${score} hits · ${(left / 1000).toFixed(1)} s`;
  requestAnimationFrame(tick);
}

async function endRound() {
  $("target").hidden = true;
  $("start").hidden = false;
  $("start").textContent = "Play again";
  progress = { best: Math.max(progress.best, score), rounds: progress.rounds + 1 };
  if (canSave) {
    saves.save(progress, { progress: progress.rounds }); // in the background; problems show in saves.status
    showSaved();
  }
  showProgress();
  $("info").textContent = `${score} hits.`;
  try {
    const { rank, isBest } = await leaderboards.submit("best", score);
    $("info").textContent = `${score} hits: ${isBest ? "a new best, " : ""}rank ${rank}.`;
  } catch (error) {
    $("info").textContent = `${score} hits (${boardTrouble(error)})`;
  }
  showBoard();
}

function boardTrouble(error) {
  if (error.code === "UNAVAILABLE" || error.code === "NO_ANSWER") return "leaderboards work on Nimble Fox and in npx nimblefox dev";
  if (error.code === "RATE_LIMITED") return "one score every 10 seconds";
  return `the leaderboard said ${error.code}`;
}

async function showBoard() {
  try {
    const { entries, me } = await leaderboards.get("best", { scope: "global", count: 10 });
    const rows = entries.map((entry) => {
      const li = document.createElement("li");
      li.value = entry.rank;
      li.textContent = `${entry.name}: ${entry.score}`;
      li.classList.toggle("you", entry.you);
      return li;
    });
    // This player's own row when they're outside the top 10.
    if (me && !entries.some((entry) => entry.you)) {
      const li = document.createElement("li");
      li.value = me.rank;
      li.className = "you";
      li.textContent = `${me.name}: ${me.score}`;
      rows.push(li);
    }
    $("board").replaceChildren(...rows);
    if (!rows.length) $("board").textContent = "No scores yet.";
  } catch (error) {
    $("board").textContent = `No board here: ${boardTrouble(error)}.`;
  }
}
showBoard();
