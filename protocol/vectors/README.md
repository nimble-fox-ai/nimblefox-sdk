# Protocol vectors

The shared test vectors of the multiplayer protocol. The JavaScript SDK (`packages/js/test`) and the C# SDK
(`packages/csharp/tests*`) run the same files with their own runners, so both SDKs speak the protocol byte for byte
alike, and alike with the Nimble Fox page they talk to.

The vectors were written from the protocol's rules, with small independent reference models, never generated from
the SDKs' code. A change to a vector is a change to the protocol: open an issue first, because the Nimble Fox
service has to change with it.

| File | What it covers |
|---|---|
| `bridge.jsonl` | The bridge between a game and its page: `nf:room:*` and `nf:social:*` messages, the handshake, the frame header, the error table, social chunking, and scenarios. |
| `wire.jsonl` | Room sockets: batches and the 64 KiB cap, text messages, acks, subprotocols, close codes and limits. |
| `schema.jsonl` | `schema.json` parsing, canonical form and hash, value validation, and the binary encoding. |
| `payload.jsonl` | Level-2 payloads: inputs, events, full and delta snapshots, compressed payloads, whole frames, and their JSON forms. |
| `nfixed.jsonl`, `nfixed-sin-table.json` | `NFixed` (Q32.32 fixed point) arithmetic and its sine table. |
| `mp.jsonl` | SDK 2.0's game side (`mp` and `room`): scenarios of game calls and page messages, with the messages, results, events and room each SDK must give; the error table. |
| `mp-surface.json` | SDK 2.0's API by name in both SDKs: the JavaScript typings and the C# members. |
| `../golden/twins.json` | The movement models, 600 steps per case, every operation rounded to 32-bit floats. |
| `../golden/codegen/<case>/` | Code generated from a `schema.json`: the TypeScript and C# output for each case. |

## Format

JSON Lines, one vector per line: `id`, `op`, its inputs, `expect`, and often a `note` that names the rule. Bridge
directions are `up` (game → page → server) and `down` (server → page → game). `sides` on a `scenario` line names the
implementations that produce the code from their own state (`parent`, `host`); every other bridge line runs on the
protocol side.

Macros keep large inputs small on disk:

- a **bytes spec** (`bytes`, `frames[]`): a hex string, or a list of hex strings and `{"zeros": n}` runs, concatenated;
- a **text spec** (`text`): a list of strings and `{"repeat": s, "times": n}` runs, concatenated;
- inside control messages, `{"$bytes": hex}` and `{"$zeros": n}` are `ArrayBuffer`s (what a `MessagePort` carries),
  and `{"$repeat": s, "times": n}` is a string;
- inside schema values, `{"$bytes": hex}` is a `Uint8Array`;
- payload lines name their schema with `schemaRef`: a golden codegen case, or a `schema` line of the same file;
- `slice` groups lines by feature (`waiting-room`, `resync`, `match-results`, `match-start`, `json-bodies`), and
  `since` in `mp.jsonl` by the SDK release that added them (`sdk-2.0`, `servers`). A runner may run one group.
