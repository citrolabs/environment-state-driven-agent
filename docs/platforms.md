# Platform support

[Quick start](../README.md#quick-start) · [Browser setup](https://github.com/citrolabs/ego-lite) · [Security](../SECURITY.md)

Use Node.js 22.18 or later. The source checkout includes development tools that require at least 22.18. Install dependencies with `npm ci --ignore-scripts`.

| Component             | What has been checked                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Core and offline demo | Tested locally on macOS. The Linux CI workflow runs the offline suite on Node.js 22.18 and 24. The core imports no browser libraries. |
| Browser with ego lite | The local browser smoke test targets macOS. Windows integration remains unverified. Use the offline demo on Linux.                    |
| Chrome                | Reserved for a future driver. Selecting it exits before a task starts.                                                                |

Check [ego lite](https://github.com/citrolabs/ego-lite) for browser downloads and current operating system requirements. Open a new terminal after installing its CLI. Run `ego-browser skill` to check that the guide is available.

## Local configuration

You can skip the file and use a provider environment variable or the hidden terminal prompt. To keep local defaults, copy the sample once from the repository root. Keep the copy private and leave both keys blank in the sample.

**macOS or a POSIX shell**

```sh
(umask 077 && cp -n config.example.json config.local.json)
```

**Windows PowerShell**

```powershell
if (-not (Test-Path -LiteralPath .\config.local.json)) {
    Copy-Item -LiteralPath .\config.example.json -Destination .\config.local.json
}
```

Edit `config.local.json` as described in the [quick start](../README.md#quick-start). On Windows, check that only your account and trusted administrators can read the file.

## Codex with ChatGPT sign-in

The experimental `codex` CLI provider uses your [ChatGPT login](https://learn.chatgpt.com/docs/auth) and Codex plan limits. On macOS ESDA prefers the Codex executable bundled with the ChatGPT desktop app when available. Otherwise it looks for `codex` on `PATH`. Use a trusted installation with support for isolated ephemeral threads and history injection in the [app server](https://learn.chatgpt.com/docs/app-server).

```sh
npm start -- doctor --provider codex
npm start -- --provider codex --rounds 20 --url https://example.com "Return only the main heading as written."
```

The check starts the local app server and verifies the login and thread settings without submitting a turn. Each live decision starts a fresh process and sends the task, accepted history and selected images to Codex. This adds startup time. ESDA checks that Codex confirms the selected model and reasoning effort before sending task data. The default is GPT-6.3 Astra with effort `low`. For GPT-6.1 Terra sessions, add `--model gpt-6.1-terra` when starting or resuming a task. Terra defaults to effort `none`, which requires confirmation of zero reasoning tokens. ESDA never falls back to an API key. The summary reports token usage without a per-request cost estimate.

To make this route your default, set `"defaultProvider": "codex"` in `config.local.json`. Leave the API key fields for the other providers.

## Check before a live run

```sh
npm start -- doctor
npm start -- doctor --provider openai
```

The first command uses your default provider. The second checks the OpenAI override. Both use the same configuration rules as a task, including `--config PATH`. Neither starts a task, launches a browser, submits screenshots or verifies credentials with a remote service.

- **Missing key**. An interactive run can prompt for it. For an unattended run, configure the selected provider first.
- **Invalid key format**. Correct the reported source. An environment variable takes precedence over the file.
- **Missing browser dependencies**. Install from the lockfile on the target machine. Avoid copying `node_modules` across platforms.
- **Missing executable**. Check that `ego-browser` is executable on your PATH. The diagnostic checks the file only. Use `npm run test:ego` for the optional live test with a local page.
- **No saved checkpoint**. A session ID alone cannot restore a task. Check the browser for side effects before starting a new task.

If the checks pass, return to the [first browser task](../README.md#3-run-your-first-browser-task). A live task sends data to the selected provider and may incur charges.
