# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue:

- on GitHub, with **Report a vulnerability** on this repository's **Security** tab, or
- by email to support@nimblefox.ai, with "Security" in the subject.

Say what you found, how to reproduce it, and which version or commit you used. We'll confirm we've received your
report and keep you updated while we fix it. Please give us a reasonable time to fix the problem before you disclose
it.

## Scope

This repository, its published packages (`@nimblefox/sdk` on npm, the `NimbleFox.Multiplayer` .NET package and the Unity
packages) and the Nimble Fox service they talk to at https://nimblefox.ai are all in scope. Fixes go into the newest
release, so please check that the problem still happens with it.

When you test, use only your own games and accounts, and don't run denial-of-service or load tests.

## What the SDK can and can't protect

The SDK runs inside a game, in the player's browser, so anything it holds can be read and changed by that player.
Never put secrets, API keys or anything that must stay private in a game. Multiplayer games that need to be fair should
let the room's host or the room itself decide outcomes, as [the multiplayer guide](docs/multiplayer.md) describes.
