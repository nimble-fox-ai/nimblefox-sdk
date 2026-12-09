// Hands text between the package's C# (NimbleFoxPlatform) and the Nimble Fox JS SDK's engine bridge,
// globalThis.NimbleFoxBridge, which NimbleFoxPlatform.jspre puts in the build. The bridge's JSON answers and events
// reach the NimbleFoxPlatform GameObject's OnMessage as one tab-separated line, so C# needs no JSON reader for them:
//   A <id> <ok 1|0> <code> <retryable 1|0> <retryAfterMs> <message> <value as JSON>
//   E <sub> <the event's arguments as a JSON array>
//   X <sub> <why it can't be heard>
mergeInto(LibraryManager.library, {
  // 1 once the bridge is there and answers to C#; 0 when the .jspre is missing.
  NimbleFoxPlatformConnect: function () {
    var bridge = globalThis.NimbleFoxBridge;
    if (!bridge) return 0;
    var clean = function (text) {
      return String(text == null ? "" : text).replace(/[\t\r\n]/g, " ");
    };
    bridge.attach(function (json) {
      var m = JSON.parse(json);
      var line;
      if ("id" in m) {
        var e = m.error || {};
        line = ["A", m.id, m.ok ? 1 : 0, clean(e.code), e.retryable ? 1 : 0, e.retryAfterMs || 0, clean(e.message), m.ok ? JSON.stringify(m.value === undefined ? null : m.value) : "null"].join("\t");
      } else if (m.error) {
        line = ["X", m.sub, clean(m.error.message)].join("\t");
      } else {
        line = ["E", m.sub, JSON.stringify(m.args || [])].join("\t");
      }
      SendMessage("NimbleFoxPlatform", "OnMessage", line);
    });
    return 1;
  },
  NimbleFoxPlatformRequest: function (id, target, method, args) {
    globalThis.NimbleFoxBridge.request(id, UTF8ToString(target), UTF8ToString(method), UTF8ToString(args));
  },
  NimbleFoxPlatformListen: function (sub, target, event) {
    globalThis.NimbleFoxBridge.listen(sub, UTF8ToString(target), UTF8ToString(event));
  },
  NimbleFoxPlatformUnlisten: function (sub) {
    globalThis.NimbleFoxBridge.unlisten(sub);
  },
});
