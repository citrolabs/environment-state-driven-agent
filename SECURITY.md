# Security

An agent can use the permissions of a signed-in browser. Start with a separate profile, controlled pages and an account with limited access. Supervise actions that can send messages, spend money or change data. The model can request a handoff with `ask`, but ESDA does not enforce human approval for every consequential action. Restrict account permissions before starting a run.

## Boundaries

- Page content is untrusted. Instructions tell the model to ignore requests embedded in pages. A prompt alone cannot guarantee protection against malicious content.
- ESDA validates the action grammar, coordinates and task ownership. Pixel checks can miss invisible overlays, very fast changes and focus shifts. The model bases its answer on the updates it receives and may miss changes between screenshots.
- The browser adapter reads viewport metrics, navigation identity and screenshots. Monitoring samples stay local. The model receives selected screenshots and execution feedback. A repeated scroll can include up to two intermediate views, even if those regions have left the screen by the end of the batch. It does not feed DOM text, cookies, network bodies or accessibility trees to a model.
- The worker receives only the browser job and an allowlist of runtime environment variables. Treat any replacement model, endpoint or driver as trusted code. A custom endpoint receives the key and full context.
- The CLI checks the selected provider’s environment variable, then its local `apiKey`, then a hidden terminal prompt. A local format check catches accidental pastes. It cannot check whether a key was revoked.

## Local and remote data

`config.local.json` is plaintext. Git ignores it and the npm package only includes `config.example.json`. Restrict the file to your user account. Never put credentials in the sample or commit an alternative `--config` file. The `doctor` command checks the selected key locally without printing it. Review the destination before using `--base-url`, which sends the selected OpenAI key to that endpoint.

Under `~/.esda/<id>`, the event journal stores action names, measurements, counters and receipts. The private `resume/` directory stores plaintext goals, accepted text and marked screenshots until successful completion. The optional `replay/` directory can include native screenshots, model inputs, raw replies, typed text, URLs and motion maps. Replays survive completion.

Directories use owner-only permissions on systems supporting POSIX permissions. This is not encryption. Keep session directories outside repositories and shared folders. Delete task directories when they are no longer needed. Do not run on sensitive screens. Close private pages before resuming a handoff.

DeepSeek file mode asks for temporary storage and tries to delete acknowledged uploads at exit. Abrupt termination can prevent deletion. Inline mode still sends images to the provider. Consult your provider’s data policy before processing sensitive information.

## Reporting

Report a suspected vulnerability privately to the repository maintainer using private vulnerability reporting on the hosting platform where available. Include a minimal synthetic reproduction, runtime versions and impact. Do not attach real credentials, session directories, private screenshots or customer data. Avoid public issues until the sensitive details have been removed.
