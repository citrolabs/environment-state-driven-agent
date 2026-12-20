# Browser actions

[Home](../README.md) · [Architecture](architecture.md)

One reply is a batch of up to eight actions separated by `||`. Use lowercase verbs. Coordinates are integer pixels in the last model image with the origin at its top left. A 1280 × 720 image has valid coordinates from `0 0` through `1279 719`.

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
| `back`                                | Navigate to the previous entry                                                                                |
| `idle`                                | Yield this turn without sending input. Use alone, with no arguments. The adapter supplies the next frame.     |
| `done The heading is Example Domain.` | Finish and return an answer                                                                                   |
| `ask Please sign in.`                 | Pause and hand control to a person                                                                            |

## Batch boundaries

All arguments are validated before dispatch. A batch has a 4,096-character ceiling. A truncated output cannot run. `open`, `back`, `idle`, `done` and `ask` must each stand alone.

```text
scroll 580 430 down 360 || scroll 580 430 down 360
```

The browser adapter chooses when to sample and sends the final screenshot automatically. Stop the batch when the next step depends on the result. For repeated scrolls at the same point in the same direction, the adapter can reuse up to two changed, settled views that it already captured between inputs. Only the final image supplies coordinates for the next decision. A redirect between scrolls stops the batch even if the new page looks identical.

Model history retains at most 25 turns of images, each with up to two intermediate views and one final view. If a request would exceed the inline byte budget, older image groups are omitted first.

Input delivery is ordered. It cannot be rolled back. A later step can fail even after the entire batch passed the parser. Tab, Shift+Tab, Enter and a context menu require another decision before further inputs. A changed screen can interrupt a batch between inputs.

### Idle

If the task is still in progress and no input is appropriate, reply with `idle` alone. For example, a file upload may still be in progress. The adapter checks for changes against the last supplied frame, including changes that happened during inference. It returns a fresh frame once the screen settles or the local sampling budget expires. A timeout can return an unchanged or moving screen.

The first `idle` has a 500 ms sampling budget. After an unchanged result, consecutive idle turns get 1 second and then at most 2 seconds. A screen update or an input resets the budget. These limits exclude model latency and driver startup. A capture already in progress can overrun the budget.

An idle turn uses a model request and no browser inputs. The task remains active. This is separate from [automatic updates during inference](architecture.md#watching-during-inference). The model cannot specify a delay or request a capture. A batch containing a retired `wait` or `screenshot` command is rejected before dispatch.

### Click review

Suppose a video changes scene while the model is deciding whether to click a button beside it. If the driver blocks a standalone click because of changes away from the target, the model receives the new view and a receipt marking the click as skipped.

The model may propose the same standalone click on that view. The driver can then accept changes elsewhere if the page, viewport and target remain unchanged and the final check is fresh. A different point or a batch goes through ordinary checks. No input is replayed automatically.

### Navigation keys

```text
click 420 300 || press ArrowDown || press PageDown
```

Use at most **two consecutive navigation keys**. Arrow keys, `Home`, `End`, `PageUp` and `PageDown` share this limit. The first key gets the usual visual check. The second can follow through a redraw. Both keys require control of the active tab, the same page and navigation entry, an unchanged viewport and a fresh check.

A third consecutive key stops the batch before that key. ESDA returns the latest image and discards the rest of the plan. Other inputs end it and keep their usual checks. Before pressing Enter after navigation, for example, ESDA checks the screen against the model image.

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
