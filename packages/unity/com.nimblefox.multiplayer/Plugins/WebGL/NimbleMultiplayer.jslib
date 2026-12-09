// NimbleMultiplayer.jslib: the WebGL side of the Unity package (packages/unity/com.nimblefox.multiplayer/).
// Pull-based: everything that arrives waits in one JS queue until C# polls it (NFMP_Poll); nothing calls into C#.
// - Bridge mode: the room's MessagePort comes from __nfRoom.ready (the page's room script); this file sets the
//   port's own handler and posts nf:room:init with the hello's nonce. It adds no window message listener.
// - No socket of its own: the page holds the game's one room connection, so every
//   frame and message goes over the port.
// - NFMP_Loaded tells the page the game has shown (nimble-loaded, once); NFMP_Copy starts a write of the frame's
//   clipboard and gives its id, and NFMP_CopyState says whether the browser wrote it: C# says copied only
//   then, and asks the page otherwise. Unity handles a click a frame after it, outside the player's gesture, so a
//   write the browser refuses is made again from this file's own pointerup listener, inside the player's next gesture,
//   but only within 10 s of the call, so a later tap never writes a stale link.
// - Sends copy out of the wasm heap on every call (it may grow): a fresh ArrayBuffer of exactly the frame, transferred.
// - While the page is hidden the queue keeps every reliable frame and control message and, of the latest-wins frames,
//   only the newest per channel; its bytes never pass 2,000,000: a message that would drops everything queued and
//   marks one resync, which C# gets first. globalThis.__nfmpStats() reports {queuedBytes, peakQueuedBytes,
//   overflows}.
// Quoted property names keep Closure from renaming what crosses to the page.
var NimbleMultiplayerLibrary = {
  $NFMP: {
    maxHiddenBytes: 2000000,
    state: null,

    reset: function () {
      NFMP.state = { port: null, started: false, loaded: false, listening: false, copyText: null, copyAt: 0, copies: {}, copySeq: 0, queue: [], head: 0, queuedBytes: 0, peakQueuedBytes: 0, overflows: 0, resync: false, latest: {}, encoder: new TextEncoder(), decoder: new TextDecoder() };
    },

    hidden: function () {
      return typeof document !== 'undefined' && !!document['hidden'];
    },

    // kind: 1 a frame, 2 a control message (UTF-8 of its JSON).
    push: function (kind, bytes) {
      var s = NFMP.state;
      var latest = kind === 1 && bytes.length >= 4 && (bytes[1] & 2) ? bytes[2] | (bytes[3] << 8) : -1;
      var entry = { kind: kind, bytes: bytes, latest: latest, dropped: false };
      if (NFMP.hidden()) {
        var old = latest >= 0 ? s.latest[latest] : undefined;
        if (old && !old.dropped) {
          old.dropped = true;
          s.queuedBytes -= old.bytes.length;
        }
        if (s.queuedBytes + bytes.length > NFMP.maxHiddenBytes) {
          s.queue = [];
          s.head = 0;
          s.queuedBytes = 0;
          s.latest = {};
          s.resync = true;
          s.overflows++;
        }
      }
      if (latest >= 0) s.latest[latest] = entry;
      s.queue.push(entry);
      s.queuedBytes += bytes.length;
      if (s.queuedBytes > s.peakQueuedBytes) s.peakQueuedBytes = s.queuedBytes;
    },

    pushText: function (text) {
      NFMP.push(2, NFMP.state.encoder.encode(text));
    },

    // Writes the clipboard and records the outcome under id (none for a retry); a refused write waits for the player's
    // next pointerup within 10 s (copyText), once.
    copy: function (text, id) {
      var s = NFMP.state;
      if (id) {
        s.copyText = text;
        s.copyAt = performance.now();
      } else s.copyText = null;
      var settle = function (state) {
        if (id && s.copies[id] === 0) s.copies[id] = state;
      };
      try {
        navigator['clipboard']['writeText'](text).then(
          function () {
            if (s.copyText === text) s.copyText = null;
            settle(1);
          },
          function () {
            settle(-1);
          }
        );
      } catch (e) {
        settle(-1); // refused at once: the pointerup listener tries again
      }
    },

    onPointerUp: function () {
      var s = NFMP.state;
      if (s && s.copyText !== null && performance.now() - s.copyAt <= 10000) NFMP.copy(s.copyText, 0);
      else if (s) s.copyText = null;
    },

    fromPort: function (data) {
      if (data instanceof ArrayBuffer) return NFMP.push(1, new Uint8Array(data));
      if (ArrayBuffer.isView(data)) return NFMP.push(1, new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)));
      if (!data || typeof data !== 'object') return;
      var text;
      try {
        text = JSON.stringify(data);
      } catch (e) {
        return;
      }
      if (typeof text !== 'string') return;
      NFMP.pushText(text);
    },
  },

  NFMP_Init: function (sdkPtr) {
    if (!NFMP.state) NFMP.reset();
    var s = NFMP.state;
    globalThis['__nfmpStats'] = function () {
      return { 'queuedBytes': s.queuedBytes, 'peakQueuedBytes': s.peakQueuedBytes, 'overflows': s.overflows };
    };
    if (!s.listening && typeof addEventListener === 'function') {
      s.listening = true;
      addEventListener('pointerup', NFMP.onPointerUp, true);
    }
    if (s.started) return 1;
    var room = globalThis['__nfRoom'];
    if (!room || !room['ready']) return 0;
    s.started = true;
    var sdk = UTF8ToString(sdkPtr);
    room['ready'].then(function (r) {
      if (NFMP.state !== s) return;
      s.port = r['port'];
      s.port.onmessage = function (e) {
        NFMP.fromPort(e.data);
      };
      s.port.postMessage({ 'type': 'nf:room:init', 'protocol': r['protocol'], 'sdk': sdk, 'nonce': r['nonce'] });
    });
    return 1;
  },

  NFMP_Send: function (ptr, offset, count) {
    var s = NFMP.state;
    if (!s) return 0;
    var start = ptr + offset;
    if (!s.port) return 0;
    var frame = HEAPU8.slice(start, start + count);
    s.port.postMessage(frame.buffer, [frame.buffer]);
    return 1;
  },

  NFMP_SendText: function (ptr, offset, count) {
    var s = NFMP.state;
    if (!s) return 0;
    var text = s.decoder.decode(HEAPU8.slice(ptr + offset, ptr + offset + count));
    var msg;
    try {
      msg = JSON.parse(text);
    } catch (e) {
      return 0;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return 0;
    if (!s.port) return 0;
    s.port.postMessage(msg);
    return 1;
  },

  NFMP_Poll: function (bufPtr, bufLen, kindPtr) {
    var s = NFMP.state;
    HEAP32[kindPtr >> 2] = 0;
    if (!s) return 0;
    if (s.resync) {
      s.resync = false;
      HEAP32[kindPtr >> 2] = 3;
      return 0;
    }
    while (s.head < s.queue.length) {
      var e = s.queue[s.head];
      if (e.dropped) {
        s.queue[s.head++] = null;
        continue;
      }
      var n = e.bytes.length;
      if (n > bufLen) return -n;
      HEAPU8.set(e.bytes, bufPtr);
      s.queue[s.head++] = null;
      s.queuedBytes -= n;
      if (e.latest >= 0 && s.latest[e.latest] === e) delete s.latest[e.latest];
      if (s.head >= 1024 && s.head * 2 >= s.queue.length) {
        s.queue = s.queue.slice(s.head);
        s.head = 0;
      }
      HEAP32[kindPtr >> 2] = e.kind;
      return n;
    }
    if (s.head > 0) {
      s.queue = [];
      s.head = 0;
    }
    return 0;
  },

  // nimble-loaded to the page, once per load; nothing when the game isn't framed.
  NFMP_Loaded: function () {
    if (!NFMP.state) NFMP.reset();
    var s = NFMP.state;
    if (s.loaded) return;
    s.loaded = true;
    var p = typeof parent !== 'undefined' ? parent : null;
    if (p && p !== window && typeof p.postMessage === 'function') p.postMessage({ 'type': 'nimble-loaded' }, '*');
  },

  // The write's id for NFMP_CopyState; 0: the frame has no clipboard (C# asks the page).
  NFMP_Copy: function (textPtr) {
    if (!NFMP.state) NFMP.reset();
    var s = NFMP.state;
    var clipboard = typeof navigator !== 'undefined' ? navigator['clipboard'] : null;
    if (!clipboard || typeof clipboard['writeText'] !== 'function') return 0;
    var id = ++s.copySeq;
    s.copies[id] = 0;
    NFMP.copy(UTF8ToString(textPtr), id);
    return id;
  },

  // 0: the write waits; 1: written; -1: refused, or an id it doesn't know. A settled write is forgotten once read.
  NFMP_CopyState: function (id) {
    var s = NFMP.state;
    var state = s && s.copies.hasOwnProperty(id) ? s.copies[id] : -1;
    if (state !== 0 && s) delete s.copies[id];
    return state;
  },

  NFMP_Now: function () {
    return performance.now();
  },

  NFMP_Visibility: function () {
    return NFMP.hidden() ? 0 : 1;
  },

  NFMP_Shutdown: function () {
    var s = NFMP.state;
    if (!s) return;
    if (s.port) s.port.close();
    s.port = null;
  },
};

autoAddDeps(NimbleMultiplayerLibrary, '$NFMP');
mergeInto(LibraryManager.library, NimbleMultiplayerLibrary);
