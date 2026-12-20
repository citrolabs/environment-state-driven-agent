import {
  codex,
  sendMessage,
  runBrowser,
  openai,
  deepseek,
  browserEnvironment,
  EgoDriver,
} from 'environment-state-driven-agent';
import { runAgent, type Environment } from 'environment-state-driven-agent/core';

const gpt = openai({ apiKey: 'example', api: 'responses' });
const flash = deepseek({ apiKey: 'example', files: false });
void runBrowser({ goal: 'Read the title', model: gpt });
void runBrowser({ resume: 'abcdefabcdefabcd', model: flash });
void runAgent({
  goal: 'Find a label',
  model: gpt,
  environment: browserEnvironment(new EgoDriver({ journal: 'events.jsonl' })),
});
const counter: Environment = {
  instructions: 'Observe a counter',
  async observe() {
    return { text: '0' };
  },
  parse(text) {
    return [{ op: text }];
  },
  async execute() {
    return { status: 'done', steps: [], message: 'ok' };
  },
};
void runAgent({ goal: 'Read the value', environment: counter, model: async ({ text }) => ({ text }) });
// @ts-expect-error A new task requires a goal.
void runBrowser({ model: gpt });
// @ts-expect-error Chrome is deliberately not implemented.
void runBrowser({ goal: 'Read the title', model: gpt, browser: 'chrome' });

const subscription = codex({ model: 'gpt-6.3-astra', effort: 'low', timeoutMs: 60000 });
void subscription.check();
void runBrowser({ goal: 'Read the heading', model: subscription });
// @ts-expect-error A ChatGPT login does not accept an API key.
codex({ apiKey: 'wrong' });

void runBrowser({
  goal: 'Inspect page',
  model: subscription,
  listen: true,
  onReady({ send }) {
    const accepted: boolean = send('Read the price', { replace: true });
    void accepted;
  },
});
void sendMessage('abcdefabcdefabcd', 'Stop scrolling');
