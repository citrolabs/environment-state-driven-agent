<h1 align="center">Environment State Driven Agent</h1>

<p align="center">
  <strong>What if the environment itself could trigger the next decision?</strong>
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

**ESDA is a general-purpose framework for building agents that respond to changes in their environment.** Browser automation is the first example.

In a typical agent loop, a user message or a tool result starts the next model call. With ESDA, the agent can keep observing its environment while the model thinks. **A change in state can trigger a new decision before the current answer arrives.**

> **The user sets the goal. The environment triggers a decision. The model chooses the action. Tools carry it out.**

```text
 … [1] [2] [3] …
  Observe state   ━━━━━━ State changes ━━━━━━▶  Model decides
        ▲                                             ┃
        ┃                                             ┃
        ┃                                             ▼
  Updated state   ◀━━━━━━ Action result ━━━━━━    Tools act
```

The [core loop](src/core/loop.js) connects a model to an [environment adapter](docs/adapters.md#add-an-environment) through `runAgent`. The adapter defines what the agent can observe, which changes call for a new decision, and how to validate and execute actions. Observations can be text, images, or both. In the [offline demo](examples/offline.js), a truck takes the loading bay the model is considering. That change alone triggers a new decision. Only one dispatch goes through.

## How the loop works in a browser

The `runBrowser` helper uses the same loop to operate a browser from screenshots alone. Suppose the page redirects while the model is deciding where to click. ESDA cancels the old request and sends a fresh screenshot with the same goal and conversation history. [The next decision starts without waiting for the old answer.](docs/architecture.md#watching-during-inference)

If a banner animates on the same page, the request can continue. ESDA checks the proposed click target just before sending the input.

Tool results still matter. After a batch of actions, the model sees which steps ran and what the screen looks like now. It can then decide whether to continue or finish.

To generate [training data for streaming GUI models](#what-happens-between-two-screenshots), you can deploy ESDA on your own infrastructure and build a local recorder that aligns screen frames with keyboard and mouse events.

> [!NOTE]
> **ESDA is still experimental.** On long tasks, ESDA keeps the conversation text but removes older screenshots from the model’s context. The agent may then miss details that appeared only in those images, such as a price it saw several pages earlier. On tasks that require complex reasoning, it may repeat ineffective actions or draw the wrong conclusions.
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

For the browser example, install [ego lite](https://github.com/citrolabs/ego-lite), finish browser setup, and check that `ego-browser skill` prints the guide.

See [platform support and Windows setup](docs/platforms.md) for the distinction between the core and the browser adapter.

Create a private copy of [config.example.json](config.example.json). If you already have `config.local.json`, edit it directly.

```sh
(umask 077 && cp -n config.example.json config.local.json)
```

Open **`config.local.json`** in a text editor. Choose one provider and paste its API key between the empty quotes in its section. Leave the other key blank.

```json
{
  "defaultProvider": "deepseek",
  "deepseek": {
    "model": "deepseek-flash",
    "apiKey": ""
  },
  "openai": {
    "model": "gpt-6.1-terra",
    "apiKey": ""
  }
}
```

- **DeepSeek** — Keep `defaultProvider` set to `"deepseek"` and fill in `deepseek.apiKey`. The model is `deepseek-flash`.
- **OpenAI** — Change `defaultProvider` to `"openai"` and fill in `openai.apiKey`. The model is `gpt-6.1-terra`.

Save the file. Both adapters request reasoning off. Git ignores this local file, which stores keys in plaintext. Keep the example file empty of credentials.

### 3. Run your first browser task

Run `doctor` to check Node.js, browser dependencies, the `ego-browser` executable and the format of any configured key for your selected provider. This command runs locally without opening a browser or calling a model. If you skipped key setup, the CLI will prompt for a key when you start a task.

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

**DeepSeek**

```sh
npm start -- --provider deepseek --rounds 20 --url https://example.com "Return only the main heading as written."
```

**OpenAI**

```sh
npm start -- --provider openai --rounds 20 --url https://example.com "Return only the main heading as written."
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

The model can reassess without repeating the click. It can return `done` with an answer or `ask` to hand control to a person. For [navigation keys](docs/actions.md#navigation-keys), ESDA allows two consecutive presses before requiring a fresh decision for a third.

- **Page identity.** Navigation, a tab switch or a viewport change can invalidate an in-flight decision. A cancelled turn stays out of the conversation.
- **Motion.** Local comparisons identify recurring motion such as a video. Before dispatch, the driver checks the active page and the pixels around each click target.
- **Coordinates.** A pink cursor and coordinate label provide a reference on each model image. ESDA scales a private copy, then maps coordinates back to the original viewport.
- **History.** Accepted text stays in the conversation. At 25 accepted turns, the oldest 15 groups of images expire together. The next request includes the remaining 10 groups and the current observation.

See the [action reference](docs/actions.md) for scrolling, dragging, text entry and intermediate screenshots. [Chrome](src/environments/chrome/README.md) is reserved for a future driver.

## What happens between two screenshots?

Both screenshots show a **Save** button. In the frames between them, its label briefly changes to **Saved**. Those few frames tell the agent that the first click worked.

Your recorder could save each sampled frame before keyframe selection. A [shared timeline](docs/architecture.md#from-keyframes-to-streaming-observations) would show what the model proposed, which actions the browser received, and how the screen changed. A **streaming GUI model** trained on these sequences could learn when to act, when to wait, and how to tell whether an action worked.

The built-in `--replay` option saves selected screenshots, replies, execution checks, and timings for debugging. Recording the full frame sequence and exporting training data require a custom implementation.

## Advanced configuration

| Provider | Default model                                                                  | Environment variable | Reasoning setting                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DeepSeek | `deepseek-flash`                                                               | `DEEPSEEK_API_KEY`   | [`thinking.type = "disabled"`](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)                                                              |
| OpenAI   | [`gpt-6.1-terra`](https://developers.openai.com/api/docs/models/gpt-6.1-terra) | `OPENAI_API_KEY`     | [`reasoning.effort = "none"` for Responses, `reasoning_effort = "none"` for Chat Completions](https://developers.openai.com/api/docs/guides/reasoning) |

- The CLI reads `config.local.json` from the ESDA installation directory. Use `--config PATH` to select another file.
- The selected provider’s environment variable takes priority over its local key. If neither is set, the CLI prompts for a key without echoing it.
- To change models, edit the provider’s `model` or pass `--model ID` for one run. Choose a vision model that accepts the setting above. If the endpoint rejects it, ESDA will not retry with reasoning enabled.
- OpenAI uses Responses by default. Use `--api chat` for Chat Completions. A custom endpoint specified with `--provider openai --api chat --base-url https://your-host.example/v1` receives the API key, task and screenshots. Only use endpoints you trust.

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
| `--rounds N`       | Shorten this run within the cumulative budget                                        |
| `--inline-images`  | Send DeepSeek images inline instead of uploading temporary files                     |
| `--directory PATH` | Change the local session root from `~/.esda`                                         |
| `--help`           | List all options, including motion and inference monitoring controls                 |

A task allows **500 model attempts, 1,250 inputs and 30 active minutes** across resumptions. Retries and cancellations count. A pause exits with code 2. The CLI reports elapsed time, usage, cache hits when available and an estimated DeepSeek Flash cost for requests with pricing data.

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
