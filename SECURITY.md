# Security

An agent can use the permissions of a signed-in browser. Start with a separate profile, controlled pages and an account with limited access. Supervise actions that can send messages, spend money or change data. The model can request a handoff with `ask`, but ESDA does not enforce human approval for every consequential action. Restrict account permissions before starting a run.

## Boundaries

- Page content is untrusted. Instructions tell the model to ignore requests embedded in pages. A prompt alone cannot guarantee protection against malicious content.
- ESDA validates the action grammar, coordinates and task ownership. The [visual checks](docs/actions.md#visual-checks) tolerate changes below 20%. They can miss a replaced button, a changed price, invisible overlays or focus shifts. The model bases its answer on the updates it receives and may miss changes between screenshots.
- The browser adapter reads viewport metrics, navigation identity and screenshots. Monitoring samples stay local. The model receives selected screenshots and execution feedback. The adapter keeps DOM text, cookies, network bodies and accessibility trees out of the model input.
- The worker receives only the browser job and an allowlist of runtime environment variables. Treat any replacement model, endpoint or driver as trusted code. A custom endpoint receives the key and full context.
- For API providers the CLI checks the selected provider’s environment variable, then its local `apiKey`, then a hidden terminal prompt. A local format check catches accidental pastes. It cannot check whether a key was revoked.
- The optional [Codex provider](docs/platforms.md#codex-with-chatgpt-sign-in) runs a local Codex executable. Trust that installation and its configuration before use. Codex handles ChatGPT authentication and receives the task, history and selected screenshots. ESDA requests an ephemeral thread with no tools for each decision. Codex and your workspace may have their own data retention policies.

## Live instructions

Treat access to a running session as control of the browser. The CLI listens on a Unix socket in the owner-only session directory on macOS and Linux. Processes running under the same OS account can change the task. SDK listeners require explicit opt-in. No TCP port is opened. Keep voice integrations scoped to the intended session and validate the speaker before forwarding an instruction.

Updates go to the selected model and can appear in recovery files or model replies. Command-line text can also appear in shell history. Replacing a goal clears the active conversation. It does not reverse browser inputs, erase replays or recall previously sent data.

## Local and remote data

`config.local.json` is plaintext. Git ignores it and the npm package only includes `config.example.json`. Restrict the file to your user account. Never put credentials in the sample or commit an alternative `--config` file. The `doctor` command checks the selected key locally without printing it. Review the destination before using `--base-url`, which sends the selected OpenAI key to that endpoint.

Under `~/.esda/<id>`, the event journal stores action names, measurements, counters and receipts. The private `resume/` directory stores plaintext goals, accepted text, marked screenshots and tab identifiers until successful completion. The optional `replay/` directory can include native screenshots, model inputs, raw replies, typed text, URLs and motion maps. Replays survive completion.

Directories use owner-only permissions on systems supporting POSIX permissions. This is not encryption. Keep session directories outside repositories and shared folders. Delete task directories when they are no longer needed. Do not run on sensitive screens. Close private pages before resuming a handoff.

DeepSeek file mode asks for temporary storage and tries to delete acknowledged uploads at exit. Abrupt termination can prevent deletion. Inline mode still sends images to the provider. Consult your provider’s data policy before processing sensitive information.

## Reporting

Report a suspected vulnerability privately to the repository maintainer using private vulnerability reporting on the hosting platform where available. Include a minimal synthetic reproduction, runtime versions and impact. Do not attach real credentials, session directories, private screenshots or customer data. Avoid public issues until the sensitive details have been removed.
