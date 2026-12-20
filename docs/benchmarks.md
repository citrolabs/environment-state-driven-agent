# Benchmark plan

How soon after an external change does the core send the updated state to the model, and how often does the agent act on obsolete input? This is a proposed evaluation. No comparative performance results are claimed.

## Baseline

Run `npm run demo` as a correctness check. Expect three requests, one cancellation and one dispatch to bay B. The scripted delays make the sequence observable. They do not measure model latency.

For a browser comparison, run the same synthetic task with the browser adapter’s monitoring during inference enabled and disabled (`--no-watch`). Keep preflight checks enabled in both conditions. Use a controlled local page and a scripted model with a fixed response delay. Reset page and session state for every trial.

| Scenario                          | Expected behavior                           | Record                                                    |
| --------------------------------- | ------------------------------------------- | --------------------------------------------------------- |
| No change                         | One valid action                            | Sampling overhead and completion time                     |
| Redirect during inference         | Only the destination can receive input      | Change to next request, cancellations and obsolete inputs |
| Animation beside a stable target  | A valid click can proceed                   | Incorrect interruptions and retries                       |
| Target moves before input         | Recheck before acting                       | Wrong-target clicks and recovery time                     |
| Evidence across 25 accepted turns | Verify facts after the first image eviction | Correct answers and unsupported claims                    |

## Reporting

Use a shared monotonic clock. Record the change at the fixture, the adapter’s first detection, the next model request, each dispatched input and the verified outcome. For local timing, distinguish detection delay from the delay between detection and the next request. An aborted request can still incur charges.

Alternate conditions and run at least 30 trials per scenario and condition. Report task success, stale inputs, sample count, failures and median and p95 latency. Include the revision, platform, Node.js version, viewport, fixture settings and model delay. Report timeouts separately so they remain visible. Keep live-provider results separate from scripted runs.

Publish only aggregate measurements and synthetic fixtures. Keep keys, private screenshots, session logs and replays out of reports.
