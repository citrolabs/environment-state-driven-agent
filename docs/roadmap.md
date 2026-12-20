# Roadmap

ESDA is experimental. The priorities below describe work to investigate. They are subject to change.

## Next

- **Retain evidence on long tasks.** Measure what the agent forgets when older screenshots expire. Test whether it can retain specific observations such as a price, the page it came from and when the adapter captured it.
- **Recover from difficult decisions.** Track repeated ineffective actions and incorrect completion claims. Compare strategies for requesting fresh evidence while keeping the input budget bounded.
- **Measure responsiveness.** Run the [benchmark plan](benchmarks.md) against controlled changes during inference. Report stale inputs and task success alongside latency.
- **Verify platform support.** Exercise the browser lifecycle on Windows, including startup, handoff, resume and task isolation.

## Further exploration

- Add another environment outside the browser to test which decisions belong in the core.
- Implement a Chrome driver against the [adapter contract](adapters.md#add-a-browser-driver).
- Explore how a self-hosted recorder could align local observations, model requests and confirmed inputs for streaming GUI research. Full-sequence recording and dataset export would be explicit deployment choices.

For a focused contribution, describe one reproducible behavior and an acceptance test in a feature request. See [Contributing](../CONTRIBUTING.md).
