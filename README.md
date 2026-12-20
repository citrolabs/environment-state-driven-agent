<h1 align="center">Environment State Driven Agent</h1>

<p align="center">
  <strong>Let the environment drive the agent.</strong>
</p>

<p align="center">
  <strong>English</strong> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/actions.md">Actions</a> ·
  <a href="docs/adapters.md">Adapters</a>
</p>

In a typical tool-calling loop, a user instruction, a tool result, or a predefined event triggers a model call. The agent typically initiates observations by calling a tool. For example, a browser agent can miss a “Saved” message that appears and disappears between two screenshot requests.

In ESDA, the [environment adapter](docs/adapters.md#add-an-environment) tracks state and pushes updates to the agent without waiting for it to ask. A change alone can trigger the next decision.

**Every input can be understood as a change in the state of the environment.** Our goal is to move from discrete events to a continuous stream of time slices that the environment sends to the agent. Each slice is the full observable state of the environment at that instant, even when no event fires.

> **The environment keeps evolving. The agent keeps adapting.**

```text
    [1] [2] [3] …
 Adapter tracks state ────── State update ──────▶  Agent receives state
          ▲                                                  │
          │                                                  ▼
     Environment      ◀─────── Tools act ──────── Agent chooses an action
```

ESDA is a general-purpose agent framework. Browser automation is its first application. [Try the core loop offline](examples/offline.js).

## From quasi-streaming to native streaming

A model trained for native streaming could receive [every frame in sequence](#what-happens-between-two-screenshots), including stretches when nothing changes. The model itself would learn what to pay attention to, when to act, and what to do.

Most language models today learn to interact one turn at a time, with a fixed input for each response. ESDA’s quasi-streaming loop adapts continuous input to that pattern.

**Environment monitoring and model inference run in parallel.** By default, `runBrowser` keeps sampling the screen at short intervals while the model works. The adapter compares frames locally and sends only selected keyframes, such as a stable view after a significant change.

Some changes also invalidate a pending decision. If the page redirects or the viewport changes size, the [core loop](src/core/loop.js) can cancel the request and start a new one with the latest view, the original goal, and the conversation history.

## The browser agent

**ESDA’s browser agent works end to end, from the rendered screen to mouse and keyboard actions.** Screenshots are its only source of page content. The next screenshot shows the result of each action batch.

### Why use vision alone?

When you move from a desktop spreadsheet to one in a browser, you already know how to select a range. You drag across the cells and check the highlight. You can do that without knowing how the software represents a cell.

One spreadsheet might give each cell its own HTML element in the DOM. Another might draw the entire grid on a single canvas. A desktop application might expose a tree of native controls. If the agent relies on these intermediate representations, each one can require a separate harness to read state and execute actions, plus training to use it.

**The screen is the interface all three share.** Inspired by Rich Sutton’s [The Bitter Lesson](https://www.cs.utexas.edu/~eunsol/courses/data/bitter_lesson.pdf), we want to train one model on sequences of screenshots and actions across applications. The test is whether it can learn to select cells in one spreadsheet and apply that skill in another it has never seen.

### How the loop works in a browser

You ask the agent to download a report. The page says **Generating report**. While the model is deciding what to do, the site automatically redirects to the download page. **The redirect alone [triggers the next model call](docs/architecture.md#watching-during-inference).** The agent has yet to send its first input. With the new screenshot, it can go straight to **Download**.

```text
                     Environment
                          │
       Sample continuously and detect changes
         Check frame validity and stability
                          │
                          ▼
                 Push the new state
                          │
                          ▼
                        Agent
                          │
            ┌─────────────┼─────────────┐
            ▼             ▼             ▼
         Action         Idle          Done
            │             │
            ▼             │
       Run actions        │
            │             │
            └──────┬──────┘
                   ▼
              Environment
```

If the report is still being generated when the model replies, it can return `idle` alone. The browser receives no input. The adapter keeps sampling and sends a fresh view when a change settles or the sampling window ends.

A rotating banner on the same page usually leaves the request uninterrupted. The adapter checks the proposed click target just before dispatch. After a batch, the next model call includes a fresh screenshot and a receipt showing which steps ran and which were skipped.

> [!NOTE]
> **ESDA is still experimental.** On long tasks, ESDA keeps the conversation text but removes older screenshots from the model’s context. The agent may then lose details that appeared only in those images, such as a price on an earlier page. On tasks that require complex reasoning, it may repeat ineffective actions or draw the wrong conclusions.
>
> Before ESDA is ready for commercial deployment, we need to improve how it retains information and recovers from errors. We also need to verify that it works reliably and safely under real-world conditions.

## Quick start

### 1. Install the dependencies

Install [Node.js](https://nodejs.org/) 22.18 or later. Open a terminal in the project folder containing `package.json` and run the following command.

```sh
npm ci --ignore-scripts
```

Run `npm run demo` to try the loop with a scripted model. It needs no browser, API key or network connection. Watch the pending request for bay A get cancelled before the truck is sent to bay B.

### 2. Set up the browser and choose a model

> [!TIP]
> For interactive browser tasks, we recommend **DeepSeek Flash**, followed by **GPT-6.1 Terra**. In our ESDA runs so far, Flash responded fastest, reducing the chance that the page would change before the agent could act.

For the browser example, install [ego lite](https://github.com/citrolabs/ego-lite), finish browser setup, and check that `ego-browser skill` prints the guide.

See [platform support and Windows setup](docs/platforms.md) for the distinction between the core and the browser adapter.

**Use your ChatGPT plan through Codex (experimental).** If you’ve [signed in with ChatGPT](https://learn.chatgpt.com/docs/auth) in Codex, you can skip API key setup. To use Terra, run `npm start -- doctor --provider codex --model gpt-6.1-terra` and add the same two flags to the first browser task in step 3. Codex defaults to GPT-6.3 Astra with `low` reasoning effort. See [setup and app server requirements](docs/platforms.md#codex-with-chatgpt-sign-in).

**Use an API key.** Create a private copy of [config.example.json](config.example.json). If you already have `config.local.json`, edit it directly.

```sh
(umask 077 && cp -n config.example.json config.local.json)
```

Open **`config.local.json`** in a text editor. Choose one provider and paste its API key between the empty quotes in its section. Leave the other key blank.

```json
{
  "defaultProvider": "deepseek",
  "deepseek": {
    "model": "deepseek-flash",
    "effort": "none",
    "timeoutMs": 60000,
    "apiKey": ""
  },
  "openai": {
    "model": "gpt-6.3-astra",
    "effort": "auto",
    "timeoutMs": 60000,
    "apiKey": ""
  },
  "codex": {
    "model": "gpt-6.3-astra",
    "effort": "auto",
    "timeoutMs": 60000
  }
}
```

- **DeepSeek** — Keep `defaultProvider` set to `"deepseek"` and fill in `deepseek.apiKey`. The model is `deepseek-flash`.
- **OpenAI** — Change `defaultProvider` to `"openai"` and fill in `openai.apiKey`. To use Terra, set `openai.model` to `"gpt-6.1-terra"` and leave `effort` on `"auto"`.

Save the file. Git ignores this local file, which stores keys in plaintext. Keep the example file empty of credentials.

### 3. Run your first browser task

Run `doctor` to check Node.js, browser dependencies, the `ego-browser` executable and the format of any configured key for your selected provider. This command runs without opening a browser or calling a model. For API providers, the CLI prompts for a missing key when you start a task.

```sh
npm start -- doctor
```

The examples below allow up to 20 model requests per run, including retries and cancellations. A request can produce several actions. The run ends as soon as the task is complete.

Use your default provider to read a test page. The provider will receive the task and screenshots.

```sh
npm start -- --rounds 20 --url https://example.com "Return only the main heading as written."
```

The terminal prints the model, a session ID and round timings. ego lite opens [example.com](https://example.com/). On success, look for **Example Domain** and the elapsed time in the terminal. The task tab closes automatically.

To select a provider for one run, use the command that matches your key. This leaves your saved default unchanged.

**DeepSeek Flash**

```sh
npm start -- --provider deepseek --model deepseek-flash --rounds 20 --url https://example.com "Return only the main heading as written."
```

**GPT-6.1 Terra (OpenAI API)**

```sh
npm start -- --provider openai --model gpt-6.1-terra --rounds 20 --url https://example.com "Return only the main heading as written."
```

For your own task, replace the quoted text and change or omit `--url https://example.com`.

## From one decision to several actions

OpenAI or DeepSeek can express a search in one line of [DSL](docs/actions.md). [ego lite](https://github.com/citrolabs/ego-lite) checks each step and executes it in order. Grouping these three actions saves two model round trips.

```text
click 420 96 || type mechanical keyboard || press Enter
```

If the click opens a new tab, the remaining steps stop. The next model request includes the new screenshot and a receipt. The step number points back to the original text in the proposal.

```text
Executed 1/3 · click 420 96
Skipped · type (step 2) || press Enter
```

The model can reassess without repeating the click. It can return `done` with an answer or `ask` to hand control to a person. After two consecutive [navigation keys](docs/actions.md#navigation-keys), ESDA sends a fresh screenshot so the model can decide whether to press a third.

- **Page identity.** Navigation, a tab switch or a viewport change can invalidate an in-flight decision. A cancelled turn stays out of the conversation.
- **Motion.** Local comparisons identify recurring motion such as a video. Before dispatch, the driver checks the active page and the pixels around each click target.
- **Coordinates.** A pink cursor and four cyan crosshairs provide spatial references. Each crosshair is labeled with its center coordinates on the model image. ESDA scales a private copy, then maps coordinates back to the original viewport.
- **History.** Accepted text stays in the conversation. At 25 accepted turns, the oldest 15 groups of images expire together. The next request includes the remaining 10 groups and the current observation.

See the [action reference](docs/actions.md) for scrolling, dragging, text entry and how the adapter checks each input before dispatch. [Chrome](src/environments/chrome/README.md) is reserved for a future driver.

## What happens between two screenshots?

Imagine the model receives two screenshots. Both show **Save**. Between them, the button cycles through **Save → Saving… → Saved → Save**. The receipt confirms that the click was sent. Only the intermediate frames show that the save succeeded.

On your own deployment, you could build a local recorder to preserve every sampled frame before keyframe selection. Align the frames, model decisions, actual keyboard and mouse inputs, and execution feedback on a [shared timeline](docs/architecture.md#from-keyframes-to-streaming-observations).

These sequences could supply training data for a **native streaming GUI model**. In this example, the model could learn to hold off while saving, recognize the brief confirmation and avoid submitting again when the button returns to its original state.

The built-in `--replay` option saves selected screenshots, replies, execution checks, and timings for debugging. Recording the full frame sequence and exporting training data require a custom implementation.

## Advanced configuration

| Provider                                              | Default model                                                                  | Credentials        | Reasoning setting                                                                                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| DeepSeek                                              | `deepseek-flash`                                                               | `DEEPSEEK_API_KEY` | [`thinking.type = "disabled"`](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)                                                            |
| OpenAI                                                | [`gpt-6.3-astra`](https://developers.openai.com/api/docs/models/gpt-6.3-astra) | `OPENAI_API_KEY`   | [`reasoning.effort = "low"` for Responses, `reasoning_effort = "low"` for Chat Completions](https://developers.openai.com/api/docs/guides/reasoning) |
| [Codex](docs/platforms.md#codex-with-chatgpt-sign-in) | `gpt-6.3-astra`                                                                | ChatGPT login      | `low`                                                                                                                                                |

- The CLI reads `config.local.json` from the ESDA installation directory. Use `--config PATH` to select another file.
- The selected provider’s environment variable takes priority over its local key. If neither is set, the CLI prompts for a key without echoing it.
- Change `model`, `effort` and `timeoutMs` per provider or use `--model`, `--effort` and `--timeout-ms`. With `auto`, Astra uses `low` and Terra uses `none`. An attempt times out after 60 seconds by default. ESDA can retry twice with a fresh observation.
- OpenAI uses Responses by default. Use `--api chat` for Chat Completions. A custom endpoint specified with `--provider openai --api chat --base-url https://your-host.example/v1` receives the API key, task and screenshots. Only use endpoints you trust.

## Change a running task

In a second terminal on macOS or Linux, replace `SESSION_ID` with the ID printed at startup. The first command adds a clarification. The second replaces the goal and clears the model history.

```sh
npm start -- --steer SESSION_ID "Take smaller steps."
npm start -- --steer SESSION_ID --replace "Stop moving. Describe the current view."
```

ESDA cancels the pending decision and checks for updates before each browser input. Sent inputs and session budgets still count. A [voice client](docs/adapters.md#send-live-instructions) can send a final transcript through `onReady` or `sendMessage`.

## Pause, resume and inspect

```sh
npm start -- --keep --replay --rounds 20 "Find the main heading on example.com."
npm start -- --resume SESSION_ID --keep --replay "I have completed the manual step."
```

Run the second command only for a paused task. Reuse the same provider, endpoint and model. Resuming explicitly returns control to the agent. If input delivery was interrupted, check the page before using `--verified`.

| Option             | Effect                                                                               |
| ------------------ | ------------------------------------------------------------------------------------ |
| `--keep`           | Keep the result tab after success                                                    |
| `--replay`         | Write an offline HTML timeline with exact model images, proposals, checks and timing |
| `--single`         | Limit the model to one action per turn                                               |
| `--no-watch`       | Disable browser sampling during inference. Checks before input still run             |
| `--rounds N`       | Shorten this run within the cumulative budget                                        |
| `--inline-images`  | Send DeepSeek images inline instead of uploading temporary files                     |
| `--directory PATH` | Change the local session root from `~/.esda`                                         |
| `--help`           | List all CLI options                                                                 |

A task allows **500 model attempts, 1,250 inputs and 30 active minutes** across resumptions. Retries and cancellations count. A pause exits with code 2. The CLI prints cumulative active time, confirmed inputs, token usage, cache hits and estimated DeepSeek Flash cost, even after a takeover, cancellation or error. The summary shows how many requests supplied usage and pricing data.

## JavaScript SDK

The package exports ES modules and TypeScript declarations. This example works from the repository itself. Use a fresh model adapter per task. The SDK reads its options directly and ignores CLI configuration.

```js
import { openai, runBrowser } from 'environment-state-driven-agent';

const result = await runBrowser({
  goal: 'Read the page heading and report it.',
  url: 'https://example.com',
  model: openai({ apiKey: process.env.OPENAI_API_KEY }),
  rounds: 20,
});

console.log(result.status, result.message);
```

Swap the model for `deepseek({ apiKey: process.env.DEEPSEEK_API_KEY })` or pass a custom environment to [`runAgent`](docs/adapters.md). The [core entry point](src/core/loop.js) can run without loading the image stack.

## Data and safety

Screenshots, accepted proposals, user text and feedback go to the selected model provider. OpenAI receives inline WebP images. DeepSeek uploads distinct images once per run by default, requests one-hour expiration and attempts deletion on exit. The adapter never forwards a model key to the browser worker.

Local recovery data is plaintext and is removed after success. Replays are opt-in, persist after success and may contain sensitive text, screenshots and rejected replies. Keep them private. Read the [security notes](SECURITY.md) before using real accounts.

## Offline demo and development

The [offline demo](examples/offline.js) ends with `3 requests · 1 input`. The first request is cancelled, the second sends the truck to bay B, and the third confirms the assignment.

```sh
npm run demo
```

```sh
npm run check
npm run test:ego
```

The first command checks formatting, lint, public types, offline tests and the demo. The optional second command drives a real local browser against a loopback page using a deterministic visual policy. It needs ego lite and no API key.

[Roadmap](docs/roadmap.md) · [Benchmark plan](docs/benchmarks.md) · [Changelog](CHANGELOG.md)

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
