import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { codex } from 'environment-state-driven-agent';

const frame = { width: 720, height: 400, webp: Buffer.from('current') };
const input = {
  goal: 'Find the rectangle',
  instructions: 'Use the latest screenshot.',
  text: 'Executed 1/1',
  frames: [frame],
};

function server(overrides = {}) {
  const calls = new Map();
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill() {
      this.killed = true;
      this.stdout.end();
    },
  });
  const write = (packet) => child.stdout.write(JSON.stringify(packet) + '\n');
  const notify = (method, params) => write({ method, params });
  child.stdin.on('data', (data) => {
    const { method, id, params } = JSON.parse(data);
    calls.set(method, params);
    if (method === 'initialized') return;
    let result = {};
    if (method === 'account/read') result = { account: { type: overrides.auth ?? 'chatgpt' } };
    if (method === 'thread/start')
      result = {
        thread: { id: 't', ephemeral: true },
        model: 'gpt-6.3-astra',
        modelProvider: 'openai',
        isolatedDynamicTools: true,
        reasoningEffort: 'low',
        ...overrides.thread,
      };
    if (overrides.reject === method) return write({ id, error: { message: 'PRIVATE' } });
    write({ id, result });
    if (method !== 'turn/start') return;
    if (overrides.hold) return overrides.hold();
    if (overrides.reroute) notify('model/rerouted', {});
    notify('item/completed', { item: { type: 'agentMessage', text: 'click 100 80' } });
    if (!overrides.missing)
      notify('thread/tokenUsage/updated', {
        tokenUsage: {
          last: {
            totalTokens: 84,
            inputTokens: 76,
            outputTokens: 8,
            cachedInputTokens: 32,
            reasoningOutputTokens: overrides.reasoning ?? 0,
          },
        },
      });
    notify('turn/completed', { turn: { status: overrides.status ?? 'completed', error: overrides.error } });
  });
  const model = codex({
    model: overrides.model,
    timeoutMs: overrides.timeoutMs,
    effort: overrides.effort,
    spawn(_binary, args, { env }) {
      assert.deepEqual(args, ['app-server', '--stdio']);
      assert.ok(!Object.keys(env).some((k) => /KEY|TOKEN/.test(k)));
      return child;
    },
  });
  return { calls, child, model };
}

test('Codex doctor verifies an isolated subscription thread without a model call', async () => {
  const { model, calls, child } = server();
  await model.check();
  assert.equal(calls.has('turn/start'), false);
  assert.ok(child.killed);
});

test('Codex preserves the goal, historical image, reply, receipt and latest frame on Astra low', async () => {
  const { model, calls, child } = server({ reasoning: 3 });
  const history = [{ text: '', frames: [{ ...frame, webp: Buffer.from('old') }], reply: 'idle' }];
  const reply = await model({ ...input, history });
  assert.deepEqual(reply, { text: 'click 100 80', usage: { total: 84, input: 76, output: 8, cached: 32 } });
  const start = calls.get('thread/start');
  assert.equal(start.model, 'gpt-6.3-astra');
  assert.equal(start.allowProviderModelFallback, false);
  assert.equal(start.config.model_reasoning_effort, 'low');
  assert.equal(start.baseInstructions, input.instructions);
  assert.equal(start.isolatedDynamicTools, true);
  assert.equal(start.ephemeral, true);
  assert.deepEqual(start.dynamicTools, []);
  assert.deepEqual(start.environments, []);
  const [user, assistant] = calls.get('thread/inject_items').items;
  assert.equal(user.content[0].text, 'Task: ' + input.goal);
  assert.equal(user.content.at(-1).image_url, 'data:image/webp;base64,b2xk');
  assert.deepEqual(assistant.content, [{ type: 'output_text', text: 'idle' }]);
  const turn = calls.get('turn/start');
  assert.equal(turn.effort, 'low');
  assert.equal(turn.input[0].text, input.text);
  assert.deepEqual(turn.input.at(-1), {
    type: 'image',
    url: 'data:image/webp;base64,Y3VycmVudA==',
    detail: 'high',
  });
  assert.ok(child.killed);
});

test('Codex blocks alternate authentication, model, tools or effort before sending task content', async () => {
  for (const config of [
    { auth: 'apiKey' },
    { thread: { model: 'another' } },
    { thread: { modelProvider: 'proxy' } },
    { thread: { reasoningEffort: 'medium' } },
    { thread: { reasoningEffort: 'none' } },
    { thread: { isolatedDynamicTools: false } },
    { thread: { thread: { id: 't', ephemeral: false } } },
  ]) {
    const { model, calls, child } = server(config);
    await assert.rejects(model(input), /ChatGPT|Codex/);
    assert.doesNotMatch(JSON.stringify([...calls]), /Find the rectangle|data:image/);
    assert.ok(child.killed);
  }
});

test('Codex never returns an action after rerouting or an incomplete turn', async () => {
  for (const config of [{ reroute: true }, { status: 'failed' }, { reject: 'turn/start' }]) {
    const { model, calls, child } = server(config);
    await assert.rejects(model(input), (error) => {
      assert.doesNotMatch(error.message, /PRIVATE/);
      return true;
    });
    assert.equal(calls.has('thread/inject_items'), false);
    assert.equal(calls.get('turn/start').input[0].text, 'Task: ' + input.goal + '\n' + input.text);
    assert.ok(child.killed);
  }
});

test('an explicit Terra selection keeps the original session route and requires zero reasoning tokens', async () => {
  const modelId = 'gpt-6.1-terra';
  const terra = { model: modelId, thread: { model: modelId, reasoningEffort: 'none' } };
  const { model, calls } = server(terra);
  assert.equal(model.route, 'codex://chatgpt#gpt-6.1-terra');
  assert.equal((await model(input)).text, 'click 100 80');
  assert.equal(calls.get('thread/start').model, modelId);
  assert.equal(calls.get('thread/start').config.model_reasoning_effort, 'none');
  assert.equal(calls.get('turn/start').effort, 'none');
  for (const config of [{ reasoning: 3 }, { missing: true }]) {
    const attempt = server({ ...terra, ...config });
    await assert.rejects(attempt.model(input), (error) => {
      if (config.reasoning) assert.equal(error.usage.total, 84);
      return /zero reasoning tokens/.test(error.message);
    });
  }
});

test('invalidating the current observation terminates its Codex process', async () => {
  const cancel = new AbortController();
  const { model, child } = server({ hold: () => cancel.abort() });
  await assert.rejects(model({ ...input, signal: cancel.signal }), { name: 'AbortError' });
  assert.ok(child.killed);
});

test('Codex respects an explicit effort and releases the process on a retryable timeout', async () => {
  const { model, calls, child } = server({
    effort: 'medium',
    thread: { reasoningEffort: 'medium' },
    timeoutMs: 25,
    hold() {},
  });
  const timer = setTimeout(() => child.stdout.end(), 500);
  try {
    await assert.rejects(model(input), (e) => e.kind === 'timeout' && e.retry);
    assert.equal(calls.get('turn/start').effort, 'medium');
    assert.ok(child.killed);
    assert.throws(() => codex({ effort: 'none' }), /effort/);
  } finally {
    clearTimeout(timer);
  }
});

test('only transient Codex HTTP failures enter the shared retry path', async () => {
  for (const httpStatusCode of [401, 408, 429, 503]) {
    const { model } = server({
      status: 'failed',
      error: { message: 'PRIVATE', codexErrorInfo: { httpConnectionFailed: { httpStatusCode } } },
    });
    await assert.rejects(model(input), (error) => {
      assert.equal(error.retry, httpStatusCode !== 401);
      assert.doesNotMatch(error.message, /PRIVATE/);
      return true;
    });
  }
});
