# Hosting rules

A published HTML5 game runs on Nimble Fox in a sandboxed frame. This page says what that frame allows, which files
a build may hold, and how big they may be. `npx nimblefox test` and `npx nimblefox deploy` check all of it before
anything is uploaded, and name each problem with its fix.

## The sandbox

- **Only the game's own files.** The game loads scripts, styles, pictures, sounds, fonts and data from its own
  version's folder only. Requests and sockets to any other host are blocked: CDNs, analytics, ads, your own backend,
  Firebase, Supabase, AI APIs and multiplayer services. Copy every file the game needs into the build, and talk to
  Nimble Fox's services through the SDK instead.
- **Relative paths.** Load files with paths relative to `index.html`, such as `assets/game.js`, never from the site's
  root, such as `/assets/game.js`. In Vite, set `base: './'`.
- **No storage of its own.** The frame has an opaque origin. Nimble Fox stands in for `localStorage` and
  `sessionStorage`; IndexedDB isn't available. See [Saves](saves.md).
- **No forms, pop-ups or other frames.** Forms don't submit: use click and Enter handlers. The game can't open
  windows or embed other frames.
- **Workers from blobs only.** `new Worker(URL.createObjectURL(blob))` works; a worker loaded from a file doesn't.
  Service workers aren't allowed, and a build may not contain `sw.js` or `service-worker.js`.
- **Single-threaded WebAssembly.** WebAssembly runs, but the frame isn't cross-origin isolated, so there is no
  `SharedArrayBuffer` and no threads. Export single-threaded builds.
- **Fonts built into the page** (`data:` URLs) load, as do pictures and sounds from `data:` and `blob:` URLs.
- **Keyboard players** reach the game with Tab and must be able to leave it: don't cancel Tab unless the game
  offers another way out, such as Esc.

## The ready signal

The game's frame takes no clicks, keys or focus until the game says its first screen can be played. The game says
so by posting one message to the page:

```ts
parent.postMessage({ type: "nimble-loaded" }, "*");
```

Or use the SDK, which sends it once per page however often you call it:

```ts
import { loaded } from "@nimblefox/sdk/loaded";
loaded();
```

- Each signal counts as a play. Send it once, when the first screen can be played. `mp.init()` from the
  multiplayer module sends it too, when it settles, and shares the once-per-page guard with `loaded()`.
- Without your own signal, Nimble Fox sends one about 3 seconds after the page loads.
- A game that loads a save first, or shows a loading screen, adds this tag to `index.html`, so Nimble Fox waits for
  the game's own signal:

  ```html
  <meta name="nimble-loaded" content="manual">
  ```

- For Unity WebGL uploads, Nimble Fox's player sends the signal itself once the game draws its first frame.
- `isFramed()` from `@nimblefox/sdk/loaded` says whether the game runs inside a page that frames it, as on Nimble
  Fox.

## A build

An HTML5 build is a folder with `index.html` at its root and the files it loads beside it. It is the only HTML file a
build takes.

| Files | Extensions |
| --- | --- |
| Scripts | `.js`, `.mjs` |
| Styles | `.css` |
| Data | `.json`, `.txt` |
| Pictures | `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg` |
| Sounds | `.mp3`, `.ogg`, `.wav` |
| Fonts | `.woff`, `.woff2`, `.ttf`, `.otf` |
| 3D models (glTF) | `.glb`, or `.gltf` with its `.bin` files |
| WebAssembly | `.wasm` |
| Godot packs | `.pck` |

Any other type is refused with `BUNDLE_FILE_TYPE`. Convert what you can: GIF, ICO, BMP and AVIF pictures to PNG or
WebP, `.svgz` to `.svg`, `.webm` and `.m4a` sound to `.mp3` or `.ogg`. Builds that need an Emscripten `.data` file
(`--preload-file`) can't be uploaded.

| Limit | Value |
| --- | --- |
| A file | 100 MiB |
| `index.html` | 4 MiB |
| The whole build | 128 MiB |
| Files | 2,048 |
| A path | English letters, digits, `_`, `-`, `.` and `/`; no empty, `.` or `..` part; unique ignoring case |

When you deploy from a project folder, the CLI leaves out the repository's own files, such as `README`,
`LICENSE`, `*.md`, `*.d.ts`, `package.json` and lockfiles.

## Engines

| Engine | The build folder |
| --- | --- |
| One HTML file, as many AI tools make | A folder holding that file, renamed `index.html` |
| Plain HTML, CSS and JavaScript | The folder that holds `index.html` |
| Vite, webpack or Parcel (Phaser, Three.js, PixiJS, Babylon.js, Kaplay and others) | The build output, usually `dist/` or `build/`. In Vite set `base: './'` first |
| Construct, GDevelop, GameMaker or another HTML5 export | The exported folder, unzipped |
| Godot 4 | A single-threaded web export (*Thread Support* off), `.pck` included. It uploads as it is |
| Unity WebGL | Uploaded differently: see [Unity](unity.md#publishing-a-unity-webgl-build) |

## Manifests

A build may hold up to three manifests next to `index.html`:

- `nimblefox.json`: the game's settings, [leaderboards](leaderboards.md) and
  [player services](players-and-achievements.md). See [Publishing](publishing.md#nimblefoxjson).
- `multiplayer.json`: the game's [multiplayer](multiplayer.md#multiplayerjson) modes.
- `nimblefox-store.json`: the items it [sells](store.md).
