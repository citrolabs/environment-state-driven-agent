# Contributing

Start with the [architecture](docs/architecture.md) and [adapter guide](docs/adapters.md). Keep changes focused on one observable behavior.

1. Document the expected behavior or invariant and add a failing test.
2. Implement the smallest change that satisfies it. Keep provider JSON inside model adapters and browser-specific decisions in the browser layer.
3. Run `npm ci --ignore-scripts`, `npm run format` and `npm run check`.
4. For browser driver changes, run `npm run test:ego` on a machine with ego lite installed. It uses a local page and a deterministic visual policy. Disclose any checks you could not run.

Use English for code comments, tests, diagnostics and primary documentation. Explain invariants and failure modes. Write the product name as **ego lite** in prose. Use the English README as the source for translations. Keep the language switcher, commands and configuration examples in sync across all versions. Include each translated README in the package file list.

Tests must use generated data or local fixtures. Never commit private screenshots, replay directories, credentials or personal paths. Do not use paid APIs in the default test suite.

A pull request should state the behavior change, explain any compatibility or privacy impact and list the commands used to verify it.

## Release checks

In a Git checkout, stage the intended files and run `npm run check:release`. This local check compares the npm dry run with tracked files and looks for common credential formats, private paths and session artifacts. It reports categories only. Review the diff and commit history manually as well. A pattern check cannot identify every secret or verify the contents of a binary.

For an initial public snapshot, inspect contributor names and email addresses, verify that the history contains only the intended commits and test a clean install from the archive. Confirm that the security reporting channel is available before opening the repository to the public. Use [the benchmark plan](docs/benchmarks.md) when making performance claims.
