# Browser actions

[Home](../README.md) · [Architecture](architecture.md)

Each action example represents one complete reply. Send only the contents of the block. Use one line per reply, with up to eight actions separated by `||`. Line breaks are reserved for the body of `type`, `done` or `ask`. Use lowercase verbs. Coordinates are integer pixels in the last model image with the origin at its top left. A 1280 × 720 image has valid coordinates from `0 0` through `1279 719`.

| Command                               | Meaning                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `click 210 75`                        | Click the target                                                                                              |
| `doubleclick 210 75`                  | Double-click the target                                                                                       |
| `rightclick 210 75`                   | Open a context menu                                                                                           |
| `hover 210 75`                        | Move the pointer                                                                                              |
| `drag 50 90 180 90`                   | Drag between two points                                                                                       |
| `scroll 400 300 down 350`             | Move to a scrollable region and show content below. Use `up` for content above. Distance is 1–3000 CSS pixels |
| `type travel notes`                   | Insert text at the current focus                                                                              |
| `press Enter`                         | Press one allowed key or chord                                                                                |
| `open https://example.com/`           | Navigate to a full HTTP(S) address without credentials                                                        |
| `back`                                | Go back in this tab, or return to the source tab at the start of history                                      |
| `idle`                                | Yield this turn without sending input. Use alone, with no arguments. The adapter supplies the next frame.     |
| `done The heading is Example Domain.` | Finish and return an answer                                                                                   |
| `ask Please sign in.`                 | Pause and hand control to a person                                                                            |

The pink cursor may be simulated. Four cyan crosshairs give additional position references, one per quadrant. Each label shows the center of its crosshair in model pixels. Identical screenshots reuse the same positions. Labels that would not fit on a very small image are omitted. The overlays appear only in the model image and its replay copy. Use the latest view to locate the actual page controls.

## Formatting and correction

The parser tolerates a single outer Markdown fence and surrounding whitespace. It can recover separate lines when each step is an unambiguous command. It never interprets lines in multiline text as additional actions. For example, a line containing `type "travel notes"` has an explicit end. A following command line can be recovered. Plain text after `type` can include lines that resemble commands, so use `||` to separate actions.

A malformed batch sends no input. The adapter can refresh the view immediately without waiting for an action to settle. The correction identifies the failing step, describes the expected syntax and provides one example using sample values. Choose the real arguments from the task and the latest image.

## Batch boundaries

All arguments are validated before dispatch. A batch has a 4,096-character ceiling. A truncated output cannot run. `open`, `back`, `idle`, `done` and `ask` must each stand alone.

```text
scroll 580 430 down 360 || scroll 580 430 down 360
```

The ego lite adapter returns one final screenshot for each input batch. It checks each step against the same view the model received. A changed navigation entry stops the remaining inputs even if the page looks identical. End a batch when you need to see the result before deciding what to do next.

The history holds images for up to 25 turns. Every time it reaches 25, ESDA removes the oldest 15 turns of images and keeps the text. An inline byte limit can omit older image groups from an individual request.

Input delivery is ordered. It cannot be rolled back. A later step can fail even after the entire batch passed the parser. Tab, Shift+Tab, Enter and a context menu require another decision before further inputs. A changed screen can interrupt a batch between inputs.

### Going back

Send `back` alone. The ego lite adapter prefers the previous history entry in the current tab. At the start of history, it can switch to the exact agent tab it followed this tab from. Both tabs stay open. Each step back follows one transition, even through nested tabs.

If neither destination is available, the adapter skips the action and supplies a fresh image. Choose another route. It never guesses from tab order. An unexpected change of ownership or an uncertain activation still stops input.

### Idle

If the task is still in progress and no input is appropriate, reply with `idle` alone. For example, a file upload may still be in progress. The adapter checks for changes against the last supplied frame, including changes that happened during inference. It returns a fresh frame once the screen settles or the local sampling budget expires. A timeout can return an unchanged or moving screen.

The first `idle` has a 500 ms sampling budget. After an unchanged result, consecutive idle turns get 1 second and then at most 2 seconds. A screen update or an input resets the budget. These limits exclude model latency and driver startup. A capture already in progress can overrun the budget.

An idle turn uses a model request and no browser inputs. The task remains active. This is separate from [automatic updates during inference](architecture.md#watching-during-inference). The model cannot specify a delay or request a capture. A batch containing a retired `wait` or `screenshot` command is rejected before dispatch.

### Visual checks

Before each input, the driver verifies task ownership, the active tab, navigation entry and viewport. It takes a fresh screenshot and compares it with the original decision frame. If capture and preparation take more than 500 ms, the driver retries once. This limit excludes model latency.

- **Scene.** Compare a thumbnail of the viewport. Exclude pixels with recurring motion in both frames. If none remain, use the full thumbnail.
- **Point.** For clicks, hover and both ends of a drag, also compare the original pixels in a 96 × 96 area around each point, clipped to the viewport. Check all proposed points before the first input, then each point again before use. A wheel coordinate selects a scrollable region. Keyboard input goes to the current focus. Neither has a point check.

A change of **20% or more** in either comparison stops dispatch. The model receives a fresh view and a receipt identifying the skipped steps. It can choose the same action again, subject to the same checks. Repeated visual changes can consume the session budget but do not trigger a handoff on their own.

This threshold favors continuity in an experimental agent. Small changes to labels, focus or the control under the pointer can pass unnoticed. Supervise consequential actions.

### Navigation keys

```text
click 420 300 || press ArrowDown || press PageDown
```

Use at most **two consecutive navigation keys**. Arrow keys, `Home`, `End`, `PageUp` and `PageDown` share this limit. Each key goes through the same [visual checks](#visual-checks).

A third consecutive key stops the batch before that key. ESDA returns the latest image and discards the rest of the plan. A different input resets the consecutive key count.

Use a sequence only when the next key is predictable. A new dialog on the same page could receive the remaining keys. With `--single`, ESDA supplies the model with a fresh screenshot after each action.

### Execution receipts

After a batch, ESDA sends the latest screenshot and a receipt in proposal order with the next model request. For a four-key proposal, the receipt can look like this.

```text
Executed 2/4 · press ArrowDown || press ArrowLeft
Skipped · press ArrowUp || press ArrowRight
Observation required after 2 consecutive navigation keys. Reassess using the latest image.
```

An executed input was dispatched. The model can check the screenshot for visible effects, though brief changes may be absent. A skipped step was never dispatched and will not run automatically. Coordinates refer to the original model image. The receipt identifies typed text and URLs by their step number in the previous proposal to avoid repeating private content.

## Text

For a single line containing quotes, backslashes or literal double pipes, use a complete JSON string.

```text
type "a || b" || press Enter
```

For multiline input, start the text immediately below `type`. Literal double pipes in unquoted text are escaped with a backslash.

```text
type
First paragraph.

The operator \|| means an alternative here.
```

The first newline introduces the body. An additional newline inserts a paragraph break. The terminal actions `done` and `ask` accept multiline Markdown and must be sent alone.

## Keys

`Enter`, `Tab`, `Shift+Tab`, `Escape`, `Space`, `Backspace`, `Delete`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `PageUp`, `PageDown`, `ControlOrMeta+A`. The select-all aliases `Cmd+A` and `Ctrl+A` are normalized to the platform chord.
