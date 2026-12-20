# Architecture

The user sets the goal. During an active task, the environment can trigger the next decision in two ways. After execution, it returns a fresh observation and a receipt. During inference, it can invalidate the current observation and supply a replacement before any action runs. In both cases, the model keeps the original goal and accepted conversation history.

```mermaid
flowchart LR
  U[User] -->|Goal| C[Core loop]
  E[Environment] -->|Initial observation| C
  E -->|State change during inference| C
  C -->|Task and history| M[Model adapter]
  M -->|Proposal| C
  C -->|Parsed batch| E
  E -->|Observation and receipt after execution| C
  C -.-> S[Local session and optional replay]
```

## Watching during inference

The [core](../src/core/inference.js) starts the model request and the environment watcher together. The browser uses two sampling intervals, both best effort. Capture time and scheduling can stretch them.

| Phase                         | Target interval | What the sample decides                                                         |
| ----------------------------- | --------------- | ------------------------------------------------------------------------------- |
| Model request in flight       | 250 ms          | Has the page, tab or viewport changed? Can recurring motion be learned locally? |
| Selecting a replacement frame | 100 ms          | Has the new view settled enough to send?                                        |

When the page changes, the watcher invalidates the old request before selecting a replacement. The first changed frame becomes the baseline for the next comparison. This lets ESDA begin a fresh decision without waiting for the old response. A late reply cannot trigger any input. A cancelled attempt still counts toward the request budget.

Ordinary pixel changes on the same page take a different path. A video can change on every sample while a nearby button stays put. The [executor](../src/browser/execute.js) waits for the proposed coordinates and checks the actual target before dispatch. The [sampling code](../src/browser/vision.js) bounds the settling period so a moving page cannot block observation indefinitely.

## From keyframes to streaming observations

Consider this hypothetical recording of a save operation.

```text
                         time ------------------------------------>

  Local frames    [ Save ] . . [ Saving... ] . . [ Saved ] . . [ Save ]
                     |                                            |
  Model input        A                                            B
                     |                                            |
  Proposal           +-- click 420 96                             +-- ?
                              |
  Browser                     +-- click sent
```

A and B look alike. The intermediate frames show a transition through _Saving..._ and _Saved_. With only the two keyframes, the outcome may remain ambiguous. A click receipt confirms dispatch. The intermediate images supply evidence about how the application responded.

If you build a recorder for your own deployment, you can retain each sampled frame before filtering. Use a shared monotonic clock for frame capture, keyframe selection, model request and cancellation, proposal, individual input dispatch and application feedback. Keeping proposals separate from actual inputs is essential. If a three-step plan stops after one click, only the click belongs in the executed trajectory.

This is a research direction for streaming GUI models. The existing [replay](../src/runtime/replay.js) saves selected observations and diagnostics. It does not archive the continuous sample stream or export training data.

## Responsibilities

| Module                 | Owns                                                                             | Stays outside                                     |
| ---------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------- |
| `src/core`             | Turn order, cancellation, retry policy, budgets, history and usage               | Browser commands, image processing, HTTP and disk |
| `src/models`           | Provider schemas, credentials in transit, uploads, response decoding and timings | Action execution and page state                   |
| `src/browser`          | Visual protocol, coordinate transforms, motion sampling and dispatch guards      | Provider fields and browser SDKs                  |
| `src/environments/ego` | Task ownership, active tab, screenshots, pointer and keyboard                    | Model credentials and the task prompt             |
| `src/runtime`          | Private sessions, local receipts, replay and composition                         | Model-specific JSON                               |

## Acceptance criteria

- In the [offline demo](../examples/offline.js), another truck takes bay A while a decision is pending. The watcher cancels that request. The same goal and an updated observation lead to one dispatch to B. A third request verifies the receipt. No browser, credentials or network are required.
- `esda doctor` checks local readiness without submitting tasks or revealing secrets. If the first observation fails, the CLI must not suggest resuming a session without a saved checkpoint.
- A text-only environment runs against the core without a browser. Only its parser can turn model output into actions. A rejected batch dispatches zero inputs. A truncated answer is never executed.
- A watch may cancel an in-flight decision. Cancelled input and late output never enter history. Requests still count, and undelivered feedback survives. The model may see older images but may only target the current one.
- Preserve every accepted message. After accepted turns 25, 40, 55 and so on, clear images from the earliest 15 remaining turns. Multiple images in a turn expire together. A separate payload limit can omit additional groups.
- OpenAI Responses, OpenAI Chat Completions and DeepSeek Chat Completions share an observation contract. Each adapter must correctly encode the current screenshot and history, reject refusals, and surface truncation, missing usage and transport errors. No credentials or provider error bodies enter events.
- Both built-in providers request non-reasoning operation on every turn. OpenAI defaults to [GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) with [effort `none`](https://developers.openai.com/api/docs/guides/reasoning) in both Responses and Chat Completions. DeepSeek sends [`thinking.type` set to `disabled`](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/). Never retry a rejected request with those settings removed.
- Browser actions are parsed atomically, then executed in order. The worker records intent and a receipt around each input. If a later step fails, retain the actual prefix. Never replay it automatically.
- Native screenshots remain unmarked. Only the model copy is resized and annotated. Guard page identity, viewport, time, global changes and local targets. A scroll origin specifies a region, so it has no point-target guard. One fresh decision after an overlay interruption may ignore the overlay signal on its first input only. Terminal answers skip pixel checks and retain ownership checks.
- Allow two consecutive navigation keys across redraws. Before a third, return a fresh observation and discard the remaining steps. Include the executed prefix and skipped suffix in the next model request. Check pixels on entry and again against the model image when switching to another input. Check ownership, page identity, navigation entry, viewport and freshness before every press. Passive observations never authorize the next target.
- New browser tasks use a private directory. Resume restores history and cumulative budgets, requires explicit verification after an unconfirmed input and checks the active page. Success removes recovery content. Only opt-in replays contain unredacted proposals and screenshots.
- A Chrome adapter is reserved. Selecting it fails before reading credentials, opening a session or launching a browser.

## Budgets

The default maximum is 500 model attempts, 1,250 dispatched inputs and 30 minutes of active wall time across resumptions. A shorter run can stop earlier. Cancelled requests, transport retries and corrections consume attempts. Up to two transport retries and three syntax corrections are allowed. Two consecutive invalid plans reduce the next proposal to one action until accepted. A successful HTTP response alone never counts as a successful task.
