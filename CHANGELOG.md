# Changelog

## Unreleased

- The browser adapter chooses when to capture and deliver frames. A standalone `idle` yields the turn without sending input. The `wait` and `screenshot` commands have been removed.

### 0.1.0 experimental preview

- Agents receive text or images from an environment adapter. When the adapter detects a relevant change, ESDA can cancel a pending model request and deliver the updated state before any action runs.
- Use OpenAI or DeepSeek with reasoning disabled. The first browser adapter drives ego lite from screenshots.
- Inspect execution receipts, resume interrupted tasks from saved checkpoints and optionally keep a local replay.
- Try the loop with `npm run demo` and check local browser setup with `npm start -- doctor`.

See the [roadmap](docs/roadmap.md) for limitations and planned work.
