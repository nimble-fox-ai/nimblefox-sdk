# Hand-derived oracles

Most expectations come from the shared files in [`protocol/`](../../../../protocol/): the vectors, the codec goldens,
the `NFixed` vectors and the movement-twin goldens. Clock sync, prediction and lockstep have no shared vectors, so
their expectations are derived by hand inside the tests, without data files:

| Test file | Oracle | What it checks |
|---|---|---|
| `TimeTests.cs` | A simulated network: a virtual local clock, a true server clock at `local + Offset`, pings and pongs with chosen one-way delays, and the server stamping its time when it answers. The expected `ServerNow` is the true server time. | The clock-sync algorithm: a 5-ping burst, then one ping every 2 s; the minimum-RTT sample of the last 10; slewing at most 5 ms/s; jumps over 250 ms applied at once with `OnTimeJump`; the interpolation delay and its clamp. With symmetric delays the true offset is recoverable exactly, so those cases allow ±1 ms. |
| `TwinsTests.cs` (`NetPredictor` cases) | A test-only movement model (`Glider`: `x += v·dt`) stepped by the test itself; the expected `Current` after `Reconcile` is the server state stepped through the unacknowledged inputs. | Replay from `AckSeq`; blending a correction under 0.5 units over 100 ms; snapping above it. |
| `LockstepTests.cs` | A small deterministic `NFixed` simulation (`Arena`) stepped directly, frame by frame, with every seat's true inputs; its checksums at every 30th frame are what both sessions must report. A relay stand-in delivers inputs and checksums after a fixed number of frames. | 3,000 frames at 100 ms round trip (6 frames between peers at 60 fps), forced rollbacks, and `OnDesync` within 60 frames of an injected difference. |

`Arena`'s arithmetic uses the SDK's `NFixed`, whose exactness `NFixedTests.cs` checks against the shared vectors, so
a lockstep failure caused by `NFixed` shows up there first.
