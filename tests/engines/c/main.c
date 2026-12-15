// The C recipe of docs/engines.md, as a game: submit a score, read the rank, submit it again, send the ready signal.
#include <emscripten.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

EM_JS(void, nf_request, (int id, const char* target, const char* method, const char* args), {
  NimbleFoxBridge.request(id, UTF8ToString(target), UTF8ToString(method), UTF8ToString(args));
});
EM_JS(char*, nf_poll, (void), {
  const json = NimbleFoxBridge.poll();
  return json ? stringToNewUTF8(json) : 0;  // the caller frees it
});

static void on_message(const char* json) {
  // A real game uses a JSON library; the smoke test only needs the id, ok and the rank.
  if (!strstr(json, "\"ok\":true")) { printf("refused: %s\n", json); return; }
  if (strstr(json, "\"id\":1,")) {
    const char* rank = strstr(json, "\"rank\":");
    char args[64];
    snprintf(args, sizeof args, "[\"echo\", %d]", rank ? atoi(rank + 7) : -1);
    nf_request(2, "leaderboards", "submit", args);
  } else if (strstr(json, "\"id\":2,")) {
    nf_request(3, "", "loaded", "[]");
  }
}

static void frame(void) {
  for (char* json; (json = nf_poll()); free(json)) on_message(json);
}

int main(void) {
  nf_request(1, "leaderboards", "submit", "[\"best\", 4200]");
  emscripten_set_main_loop(frame, 0, 0);
  return 0;
}
