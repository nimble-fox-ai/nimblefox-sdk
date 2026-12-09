// Hands JSON text between the package's C# (NimbleFoxStore) and the store that
// Nimble Fox's player gives every game, window.nimbleFox.store, version 1. The
// protocol is the player's, so fixes to it need no new build of the game.
mergeInto(LibraryManager.library, {
  // 1 in Nimble Fox's player inside a Nimble Fox page, which from then on
  // hands the page's answers, and each purchase as it happens, to the
  // NimbleFoxStore GameObject's OnStoreMessage; 0 anywhere else.
  NimbleFoxStoreConnect: function () {
    var nimbleFox = window.nimbleFox;
    var store = nimbleFox && nimbleFox.store;
    if (!store || store.version !== 1 || !store.available || !store.unity) return 0;
    return store.unity.connect(function (json) {
      SendMessage("NimbleFoxStore", "OnStoreMessage", json);
    }) ? 1 : 0;
  },
  NimbleFoxStoreSend: function (json) {
    var store = window.nimbleFox && window.nimbleFox.store;
    if (store && store.unity) store.unity.send(UTF8ToString(json));
  },
});
