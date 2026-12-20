# Changelog

## Unreleased

- A distant video or animation can trigger one fresh decision about a standalone click. If the model chooses the same point again and the target stays unchanged, the browser can proceed despite further changes elsewhere.
- The browser adapter chooses when to capture and deliver frames. A standalone `idle` yields the turn without sending input. Sampling starts immediately with a 500 ms budget, increasing to 1 second and then 2 seconds on consecutive unchanged turns. The `wait` and `screenshot` commands have been removed.

### 0.1.0 experimental preview

- Agents receive text or images from an environment adapter. When the adapter detects a relevant change, ESDA can cancel a pending model request and deliver the updated state before any action runs.
- Use OpenAI or DeepSeek with reasoning disabled. The first browser adapter drives ego lite from screenshots.
- Inspect execution receipts, resume interrupted tasks from saved checkpoints and optionally keep a local replay.
- Try the loop with `npm run demo` and check local browser setup with `npm start -- doctor`.

See the [roadmap](docs/roadmap.md) for limitations and planned work.
