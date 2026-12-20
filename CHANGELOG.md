# Changelog

## Unreleased

- Send live clarifications or replace a goal with `--steer`, the SDK control handle or a local message from another process. A new instruction interrupts pending decisions and stops remaining browser inputs at the next dispatch check.

- OpenAI and the new Codex subscription adapter default to GPT-6.3 Astra with low reasoning. All three providers support per-model effort and request timeouts. The default timeout is 60 seconds with up to two retries.

- The CLI prints cumulative session time, confirmed inputs, token usage and available cost estimates even when a run ends with a takeover, cancellation or error.
- Model screenshots and their replay copies include four cyan coordinate references alongside the pink cursor. Native captures used for visual checks stay unmarked.
- At the start of a tab's history, `back` can return to its verified source tab. An unavailable destination gives the model a new decision without sending input. Replay flags interrupted and unconfirmed actions.
- The prompt separates complete replies into examples. Invalid commands receive step-specific corrections. The parser accepts an isolated Markdown wrapper and unambiguous action lines while preserving multiline text.
- The CLI catches misplaced options at the start of a quoted task before it reaches the model.
- The browser compares the scene and explicit point targets against the model's image before each input. A change of 20% or more triggers a new decision. Visual changes alone no longer cause a handoff after three attempts. Small but meaningful changes may pass.
- The ego lite driver returns one final screenshot per batch, including repeated scrolls. A rejected command gets a fresh frame without a settling delay.
- The browser adapter chooses when to capture and deliver frames. A standalone `idle` yields the turn without sending input. Sampling starts immediately with a 500 ms budget, increasing to 1 second and then 2 seconds on consecutive unchanged turns. The `wait` and `screenshot` commands have been removed.

### 0.1.0 experimental preview

- Agents receive text or images from an environment adapter. When the adapter detects a relevant change, ESDA can cancel a pending model request and deliver the updated state before any action runs.
- Use OpenAI or DeepSeek with reasoning disabled. The first browser adapter drives ego lite from screenshots.
- Inspect execution receipts, resume interrupted tasks from saved checkpoints and optionally keep a local replay.
- Try the loop with `npm run demo` and check local browser setup with `npm start -- doctor`.

See the [roadmap](docs/roadmap.md) for limitations and planned work.
