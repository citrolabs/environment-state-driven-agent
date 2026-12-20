# Architecture

The environment adapter tracks the state of the task. The core delivers selected state updates to the agent. The model decides how to act on the input it receives. It can make that decision without issuing a command to check for changes.

```mermaid
sequenceDiagram
  participant E as Environment
  participant A as Environment adapter
  participant C as ESDA core
  participant M as Model
  C->>A: Request initial state
  A->>C: Available bays A and B
  C->>M: Goal and available bays
  Note over A,M: The first request is still in flight
  E->>A: Another truck takes bay A
  A->>C: Invalidate the pending decision
  C-->>M: Cancel the first request
  A->>C: Only B is free
  C->>M: Same goal, updated state
  M->>C: Dispatch to B
  C->>A: Validate and execute
  A->>E: Dispatch once
  A->>C: Receipt and updated state
  C->>M: Assignment to B confirmed
  M->>C: Done
```

In the [offline demo](../examples/offline.js), the truck arriving at A is an external event. It triggers the second request before the agent has sent a single action. The receipt for the dispatch to B then triggers the third request. These two paths can coexist in one task.

## Live user instructions

A trusted caller can send a clarification or replace the goal through the same controller in any environment. Interrupt inference and pending retries, discard late proposals, and check for new instructions before each browser input. Preserve confirmed inputs and observe again. Clarifications join the latest user message in order. A replacement clears the previous goal and conversation, keeping the browser, journal and cumulative budgets. Reject updates during handoff and after shutdown.

## Watching during inference

The [core loop](../src/core/loop.js) calls the adapter’s `observe()` method to get the initial state. While a model request is pending, the core can run the adapter’s optional `watch()` method. The adapter can listen for events or sample the environment. It decides which changes make the current decision obsolete.

The adapter calls `invalidate()` to signal a change. The [core](../src/core/inference.js) aborts the pending request immediately. Once the adapter supplies a fresh observation, the core starts a **new request** with the original goal, accepted history and any outstanding feedback. Each call receives a fixed snapshot. Updates arrive in subsequent calls. Even if the cancelled request returns late, its reply cannot cause an action or enter the conversation. Cancelled attempts count toward the request budget.

The browser adapter uses two sampling intervals. Both are best effort. Capture time and scheduling can stretch them.

| Phase                         | Target interval | What the browser adapter checks                                                 |
| ----------------------------- | --------------- | ------------------------------------------------------------------------------- |
| Model request in flight       | 250 ms          | Has the page, tab or viewport changed? Can recurring motion be learned locally? |
| Selecting a replacement frame | 100 ms          | Has the new view settled enough to send?                                        |

The browser adapter keeps monitoring samples local. A redirect can invalidate a pending request. The first changed frame provides a baseline for the next comparison, and the adapter selects a replacement screenshot for the next request. With `--no-watch`, the browser skips this monitoring during inference. Initial screenshots, post-action updates and preflight checks still run.

Ordinary pixel changes on the same page take a different path. A video can change on every sample while a nearby button stays put. The [executor](../src/browser/execute.js) waits for the proposed coordinates and checks the actual target before dispatch. The [sampling code](../src/browser/vision.js) bounds the settling period so a moving page cannot block observation indefinitely.

## Delivery after a decision

The browser adapter owns capture timing. After an input batch it selects a fresh frame using the normal settling policy. A standalone `idle` sends no input. Sampling starts immediately and targets 100 ms intervals. Once a change from the last model view settles, the adapter returns the latest frame.

An idle turn starts with a 500 ms budget. Consecutive `unchanged` results raise that budget to 1 second and then 2 seconds. Input, a detected change or replacement of the observation resets it. A capture in progress may finish after the deadline. An `unchanged` result means no change reached the threshold. The adapter still returns the latest frame so the model can spot smaller updates.

## From keyframes to streaming observations

ESDA approximates streaming through discrete requests. Each model call receives a fixed input, so the adapter selects what to send and when to start another call. This keeps the browser loop compatible with a model that takes a sequence of turns.

In a native streaming design, the model would receive the complete observable state at each time step. For the browser, that means each sampled view, including intervals with no input or visible change. The model could learn which transitions warrant action. Capture, input validation and dispatch would remain outside the model.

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

The model receives A and B. Both show _Save_. A click receipt confirms that the browser received the input. Only the local sequence contains _Saving..._ and _Saved_, so the model cannot use that confirmation unless the adapter includes it in an update.

If you build a recorder for your own deployment, you can retain each sampled frame before filtering. Use a shared monotonic clock for frame capture, keyframe selection, model request and cancellation, proposal, individual input dispatch and application feedback. Keeping proposals separate from actual inputs is essential. If a three-step plan stops after one click, only the click belongs in the executed trajectory.

The unchanged intervals matter too. They show how long the application took to respond and what happened while the agent sent no further input. A pause during inference is not necessarily a deliberate choice to stay idle. Keep request timings and explicit `idle` decisions separate when preparing training examples.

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

- In the [offline demo](../examples/offline.js), another truck takes bay A while a decision is pending. The adapter signals a change and the core cancels that request. The same goal and an updated observation lead to one dispatch to B. A third request verifies the receipt. No browser, credentials or network are required.
- `esda doctor` checks local readiness without submitting tasks or revealing secrets. If the first observation fails, the CLI must not suggest resuming a session without a saved checkpoint.
- A text-only environment runs against the core without a browser. Only its parser can turn model output into actions. A rejected batch dispatches zero inputs. A truncated answer is never executed.
- An adapter can invalidate a pending decision without a model action. The discarded observation and any late response stay out of history. Requests still count, and undelivered feedback survives. The model may see older images but may only target the current one.
- Preserve every accepted message. After accepted turns 25, 40, 55 and so on, clear images from the earliest 15 remaining turns. Multiple images in a turn expire together. A separate payload limit can omit additional groups.
- OpenAI Responses, OpenAI Chat Completions and DeepSeek Chat Completions share an observation contract. Each adapter must correctly encode the current screenshot and history, reject refusals, and surface truncation, missing usage and transport errors. No credentials or provider error bodies enter events.
- Codex and OpenAI use GPT-6.3 Astra with low reasoning by default. Explicit GPT-6.1 Terra and custom OpenAI selections default to none. DeepSeek disables thinking by default. Reject incompatible settings before transmitting content and never change effort on retry.
- A 60-second deadline covers one model attempt including uploads or Codex startup. The core can retry timeouts twice with fresh observations. Cancellation and permanent errors never become timeout retries.
- The CLI prints a single cumulative summary on completion, pause or interruption, including a browser takeover. Keep the original error and exit code. Count confirmed inputs even if the driver fails before returning its batch receipt. Only include usage and cost reported for each request, including earlier runs of the same session.
- The experimental provider `codex` requires ChatGPT login. Each decision uses a fresh, tool-free ephemeral Codex thread. Verify these settings before sending task data. Only inject history accepted by ESDA. Discard replies after rerouting or cancellation. Require confirmation of zero reasoning tokens only for `none`. Never switch to API keys.
- A model cannot schedule screenshots or fixed delays. Only a standalone, argument-free `idle` can yield the turn. It uses a request and zero inputs. The next decision receives the adapter’s selected frame and the idle outcome.
- Each prompt example represents a complete, separate reply. Keep corrections in the latest user message and the system instructions fixed. Show an example for the invalid command without echoing rejected values.
- After a rejected batch, the browser can capture one fresh frame immediately. No input needs time to settle. The corrected plan still requires normal preflight checks.
- When a target changes and the scene remains stable, return the fresh check directly for a new decision. Never infer the kind of control from the shape of a change. Keep settling after broad changes and check the replacement plan before dispatch.
- Browser actions are parsed atomically, then executed in order. The worker records intent and a receipt around each input. If a later step fails, retain the actual prefix. Never replay it automatically.
- Draw a pink pointer and four cyan crosshairs on the final model grid. Place one in each quadrant using the image as the random seed. Labels identify the centers in model pixels. Identical content and pointer positions must produce identical bytes for uploads and replay.
- Native screenshots remain unmarked. Only the model copy is resized and annotated. Guard page identity, viewport, time, global changes and local targets. A scroll origin specifies a region, so it has no point-target guard. Terminal answers skip pixel checks and retain ownership checks.
- Keyboard inputs have no point target. A repaint at the previous click must not block `type` or `press` on its own. At batch entry, check all proposed pointer targets even if the first step is a keystroke. Recheck each pointer target before dispatch.
- Resolve `back` before logging input intent. Prefer same-tab history, then the immediate source verified by task ownership, tab label and target identity. Confirm activation before taking the replacement screenshot. Without a destination, report `back_unavailable` and resume decisions with zero inputs sent.
- Replay distinguishes a completed action from an interrupted execution and an unconfirmed dispatch. A successful model response alone cannot show a successful execution.
- Every proposed input uses the same decision frame. Check the fraction of pixels that changed across the scene and at each point target. A change of at least 20% in either comparison calls for a fresh decision. A visual change alone never counts toward the three-failure handoff. Session limits still apply. Prior decisions, repeated gestures and the shape of a change do not grant exceptions.
- Check page identity, control, navigation entry, viewport and freshness before every input. At most two consecutive navigation keys can run in a batch. The second receives the same checks as the first. Return the confirmed prefix and skipped suffix to the model.
- New browser tasks use a private directory. Resume restores history and cumulative budgets, requires explicit verification after an unconfirmed input and checks the active page. Success removes recovery content. Only opt-in replays contain unredacted proposals and screenshots.
- A Chrome adapter is reserved. Selecting it fails before reading credentials, opening a session or launching a browser.

## Budgets

The default maximum is 500 model attempts, 1,250 dispatched inputs and 30 minutes of active wall time across resumptions. A shorter run can stop earlier. Cancelled requests, transport retries and corrections consume attempts. Up to two transport retries and three syntax corrections are allowed. Two consecutive invalid plans reduce the next proposal to one action until accepted. A successful HTTP response alone never counts as a successful task.
