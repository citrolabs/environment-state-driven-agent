# Adapter guide

[Home](../README.md) · [Architecture](architecture.md) · [Public types](../src/index.d.ts)

The environment adapter decides when the state has changed enough to require a new decision. The core delivers the update to the model, which proposes actions. The adapter validates and executes them. The model and environment receive no direct reference to each other.

## Add a model

A model is an async function. The runtime passes the same instructions on each turn, the original goal, accepted history, current text and frames, a cancellation signal and a timing record. These inputs form a snapshot for one decision. If the adapter invalidates it, the core cancels the call and supplies fresh input in a new call.

```js
import { setTimeout as delay } from 'node:timers/promises';

const model = async ({ text, signal }) => {
  const state = JSON.parse(text);
  if (state.assigned) return { text: 'done' };
  const [bay] = state.free;
  await delay(500, undefined, { signal });
  return { text: 'dispatch ' + bay };
};
```

See [the runnable example](../examples/offline.js) for the matching environment. An observation such as `{"free":["A","B"]}` lets the model choose A. If another truck takes A while the model is deciding, the environment adapter calls `invalidate()` and returns a replacement observation containing `{"free":["B"]}`. The next decision uses that observation and the same goal.

- Return `{ text, truncated?, usage? }`. Count each token once. If usage is unavailable, omit it. Mark partial outputs as truncated even when the visible prefix looks valid.
- Respect the signal and never retry an action yourself. Throw an error with `retry: true` for a transient transport failure. Only include public, fixed error messages.
- Provide a stable `route` identifier without keys for resumable tasks. A provider or endpoint switch must not silently forward previous screenshots to a new destination.
- A model can implement `prefetch(frame, signal)` and `close()`. Scope caches to one invocation. Release any remote files on close. Use a fresh adapter instance for a new run.
- [OpenAI](../src/models/openai.js) normalizes Responses or Chat Completions. [DeepSeek](../src/models/deepseek.js) adds its chat fields and optional file store. [Codex](../src/models/codex.js) uses the local app server with ChatGPT sign-in. Their shared encoder budgets images by turn.

All three SDK adapters accept `model`, `effort` and `timeoutMs`. Use `codex()` with no key or `openai({ apiKey, model: 'gpt-6.3-astra', effort: 'low' })`. [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) accepts `low`, `medium`, `high`, `xhigh` and `max`. [Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) also accepts `none`. [DeepSeek](https://api-docs.deepseek.com/guides/thinking_mode/) uses `none`, `low`, `high` or `max`. An omitted effort or `auto` selects `low` for Astra and `none` otherwise. A 60,000 ms deadline covers one decision. A timeout or transient connection failure can trigger up to two retries through the core. User cancellation and provider rejections of unsupported settings do not retry.

## Send live instructions

Both `runAgent` and `runBrowser` call `onReady` with a session-specific handle. An outer voice model can pass the user's finalized utterance directly to `send`. Forward only trusted instructions. Streaming partial transcripts would interrupt decisions on each revision.

```js
import { codex, runBrowser } from 'environment-state-driven-agent';

let control;
const running = runBrowser({
  goal: 'Read the heading and the first paragraph.',
  url: 'https://example.com',
  model: codex(),
  onReady(handle) {
    control = handle;
  },
});

// Call from a trusted final-transcript handler while the task is running.
function onFinalTranscript(text, replace = false) {
  return control?.send(text, { replace }) ?? false;
}
```

`send` returns whether the update was queued. It returns false for empty text or a closed session. Use `{ replace: true }` to start a fresh conversation with a new goal on the current page. Replacement discards earlier queued instructions, history and pending feedback. A normal clarification preserves them. Both paths preserve session counters and the input journal. The next decision uses a new observation. Already dispatched inputs may still take effect.

When implementing an environment, check `context.interrupt.aborted` just before each input in `execute`. Stop the batch and return the confirmed steps. The task's `context.signal` remains active. The ego lite worker uses a per-call stop marker to preserve outstanding receipts. A custom adapter that ignores the interrupt may finish its current batch.

### From a separate local process

The CLI listens by default on macOS and Linux. An SDK host can opt in with `runBrowser({ …, listen: true })`. Use the ID from the `session` event and check `event.listening`. The sender needs no model key or browser connection.

```js
import { sendMessage } from 'environment-state-driven-agent';

await sendMessage(sessionId, 'Read only the heading.');
await sendMessage(sessionId, 'Count the visible links.', { replace: true });
```

Supply the same `directory` as the running task if you set a custom session root. The local socket requires a private session directory owned by the current user and a path of at most 103 bytes. One JSON message can contain up to 64 KiB including framing. The acknowledgement confirms queuing, not execution. Paused and finished sessions reject live messages. Use `--resume` for a paused task.

## Add an environment

Implement the [Environment interface](../src/index.d.ts) and pass it to `runAgent`. The core calls `observe()` to obtain a snapshot when needed. The agent receives the state as text, images or both. Monitoring is optional. Implement `watch()` if the environment can change in a way that calls for another decision while a request is still pending.

| Method                                | Contract                                                                                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `observe(context)`                    | Return current text, images or both. Additional fields stay local to the environment                                                               |
| `parse(text, observation, options)`   | Validate the full proposal synchronously. Throw `InvalidPlan` with a safe correction on failure                                                    |
| `execute(plan, observation, context)` | Recheck the state, dispatch in order and return a receipt. `steps` lists the completed prefix                                                      |
| `isInput(action)`                     | Optional classification for the input budget. By default every action counts                                                                       |
| `plannedInputs(plan)`                 | Optional upper bound on inputs that can actually run. Use it when a deterministic rule cuts a batch short. Actual charges still follow the receipt |
| `watch(context)`                      | Optional. Monitor the state during inference and signal when the current input becomes obsolete                                                    |
| `pause(context)`                      | Optional handoff to a person                                                                                                                       |
| `finish(context)`                     | Optional cleanup. Return a new observation if state changed before finalization                                                                    |

Return `{ status: 'done', message, steps: [] }` when the task has actually finished. Return `ask` or `blocked` with a message to pause. Other receipts carry a new observation and optional feedback. A proposal without an execution receipt is never proof of delivery.

### Delivering a state update

The core starts `watch()` alongside a pending model call. The agent can receive the update without requesting a check or executing a tool.

1. Listen for an event or compare samples locally. If the model finishes first, stop monitoring when `ended` aborts and return `{ status: 'quiet' }`.
2. If a change invalidates the model’s input, call `invalidate()` immediately. The core aborts the old request. Finish preparing the replacement state even if `ended` fires during this step. Respect the task’s `signal` throughout.
3. Return `{ status: 'stale', observation }`. If you omit `observation`, the core calls `observe()` to obtain a fresh snapshot. The model receives that snapshot on the next call.

## Add a browser driver

Reuse `browserEnvironment(driver)` to retain the [action protocol](actions.md), WebP preprocessing, coordinate mapping and feedback. A driver implements `call(operation, context)` and optionally `watch(context)`. The browser layer uses viewport PNGs. Only the marked WebP copy goes to the model.

1. Bind a fresh task space on `start`. On `resume`, verify the saved binding and current ownership. Never silently claim an unrelated tab.
2. Provide a fresh viewport observation for `observe`. Use monotonic frame IDs and stable page identity. Return the selected frames in chronological order, with the current view last. The driver controls the capture schedule.
3. On `execute`, handle a standalone `idle` locally without dispatching input. Sample until a change settles or the sampling budget expires. For input actions, enforce preflight checks before dispatch. The [shared executor](../src/browser/execute.js) works with capture, clock, receipt and dispatch callbacks. Return the committed prefix even if the next action cannot run.
4. Append an intent before each input and an acknowledgement after it. The [ego lite worker](../src/environments/ego/worker.js) records these separately so a crash cannot silently replay an uncertain input.
5. On `pause`, hand control back. On `finish`, release only tabs created by the task and respect the keep option.

Forward `idleStreak` to the executor so consecutive unchanged idle turns can back off. A request to `observe` with `correction: true` follows a rejected batch. Because no action ran, a single fresh frame is sufficient. Apply the same [visual checks](actions.md#visual-checks) to every proposal, including a repeated one.

In a source checkout, run the contract tests in `test/browser.test.js` and `test/tab-worker.test.js`. For custom drivers with their own persistence format, use `runAgent` directly. The bundled `runBrowser` session store expects a creation event and the receipt journal format demonstrated by the default driver.
