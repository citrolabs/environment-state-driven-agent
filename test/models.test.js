import test from 'node:test';
import assert from 'node:assert/strict';
import { openai } from '../src/models/openai.js';
import { deepseek } from '../src/models/deepseek.js';
import { runAgent } from '../src/core/loop.js';
import { browserEnvironment } from '../src/browser/environment.js';
import { screenshot } from './support.js';
import { parse } from '../src/browser/dsl.js';

const frame = { id: 3, width: 48, height: 32, webp: Buffer.from('current') };
const observation = {
  instructions: 'Act on the visible state.',
  goal: 'Find the answer',
  text: 'Check this page',
  frames: [frame],
  history: [{ text: 'First screen', frames: [{ ...frame, webp: Buffer.from('old') }], reply: 'press Enter' }],
};
const good = {
  status: 'completed',
  output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'done ok' }] }],
  usage: {
    input_tokens: 140,
    output_tokens: 12,
    total_tokens: 152,
    input_tokens_details: { cached_tokens: 80 },
  },
};
const chat = {
  choices: [{ message: { content: 'done ok' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 140, completion_tokens: 12, total_tokens: 152 },
};
const capture = (out, calls) => async (url, options) => {
  assert.equal(options.headers.authorization, 'Bearer fake');
  calls.push({ url, body: JSON.parse(options.body) });
  return Response.json(out);
};

test('Responses sends images, keeps history and reads nested output and usage', async () => {
  const calls = [];
  const model = openai({ apiKey: 'fake', fetch: capture(good, calls) });
  const result = await model(observation);
  const [{ url, body }] = calls;
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(body.store, false);
  assert.equal(body.instructions, observation.instructions);
  assert.equal(body.model, 'gpt-6.3-astra');
  assert.deepEqual(body.reasoning, { effort: 'low' });
  assert.equal(body.reasoning_effort, undefined);
  assert.deepEqual(
    body.input.map((m) => m.role),
    ['user', 'assistant', 'user'],
  );
  assert.equal(body.input[1].content, 'press Enter');
  assert.equal(body.input.at(-1).content.at(-1).type, 'input_image');
  assert.equal(body.input.at(-1).content.at(-1).image_url, 'data:image/webp;base64,Y3VycmVudA==');
  assert.equal(result.text, 'done ok');
  assert.deepEqual(result.usage, { input: 140, output: 12, total: 152, cached: 80 });
});

test('Chat Completions uses distinct OpenAI and DeepSeek request schemas', async () => {
  for (const provider of ['openai', 'deepseek']) {
    const calls = [];
    const options = { apiKey: 'fake', fetch: capture(chat, calls) };
    const model =
      provider === 'openai' ? openai({ ...options, api: 'chat' }) : deepseek({ ...options, files: false });
    const reply = await model(observation);
    const [{ url, body }] = calls;
    assert.equal(reply.text, 'done ok');
    assert.deepEqual(
      body.messages.map((m) => m.role),
      ['system', 'user', 'assistant', 'user'],
    );
    assert.equal(body.messages.at(-1).content.at(-1).type, 'image_url');
    assert.ok(body.messages.at(-1).content.at(-1).image_url.url.endsWith('Y3VycmVudA=='));
    if (provider === 'openai') {
      assert.equal(url, 'https://api.openai.com/v1/chat/completions');
      assert.equal(body.model, 'gpt-6.3-astra');
      assert.equal(body.reasoning_effort, 'low');
      assert.equal(body.reasoning, undefined);
      assert.equal(body.max_completion_tokens, 4096);
      assert.equal(body.thinking, undefined);
    } else {
      assert.equal(url, 'https://api.deepseek.com/chat/completions');
      assert.equal(body.reasoning_effort, undefined);
      assert.deepEqual(body.thinking, { type: 'disabled' });
      assert.equal(body.max_tokens, 4096);
    }
  }
});

test('file uploads share in-flight requests, keep order and delete only owned files', async () => {
  const sent = [],
    deleted = [],
    bytes = [];
  const model = deepseek({
    apiKey: 'fake',
    fetch: async (url, init) => {
      if (init.method === 'DELETE') {
        deleted.push(url.split('/').at(-1));
        return Response.json({ deleted: true });
      }
      if (url.endsWith('/files')) {
        assert.equal(init.body.get('purpose'), 'user_data');
        assert.equal(init.body.get('expires_after[seconds]'), '3600');
        const value = await init.body.get('file').text();
        bytes.push(value);
        return Response.json({ id: 'file-api-' + value });
      }
      sent.push(JSON.parse(init.body));
      return Response.json({ ...chat, usage: { ...chat.usage, prompt_cache_hit_tokens: 22 } });
    },
  });
  const network = {};
  const prefetch = model.prefetch(frame, new AbortController().signal);
  const result = await model({ ...observation, network });
  await prefetch;
  assert.equal(result.usage.cached, 22);
  assert.ok(result.usage.costNanoCny > 0);
  assert.equal(network.prefetched, 1);
  const next = {};
  await model({ ...observation, network: next });
  assert.equal(next.reused, 2);
  assert.equal(next.uploads, 0);
  assert.ok(sent.every(({ thinking }) => thinking.type === 'disabled'));
  assert.deepEqual(bytes.sort(), ['current', 'old']);
  assert.deepEqual(sent[0].messages[1].content.at(-1), { type: 'file', file_id: 'file-api-old' });
  assert.deepEqual(sent[0].messages.at(-1).content.at(-1), { type: 'file', file_id: 'file-api-current' });
  assert.deepEqual(await model.close(), { count: 2, failed: 0 });
  assert.deepEqual(deleted.sort(), ['file-api-current', 'file-api-old']);
});

test('model defaults, overrides and invalid combinations apply before sending a request', async () => {
  for (const api of ['responses', 'chat']) {
    for (const [model, effort, expected] of [
      ['gpt-6.1-terra', undefined, 'none'],
      ['gpt-6.3-astra', 'medium', 'medium'],
    ]) {
      const calls = [];
      const adapter = openai({
        apiKey: 'fake',
        api,
        model,
        effort,
        fetch: capture(api === 'chat' ? chat : good, calls),
      });
      await adapter(observation);
      const { body } = calls[0];
      assert.equal(api === 'chat' ? body.reasoning_effort : body.reasoning.effort, expected);
    }
  }
  assert.throws(() => openai({ apiKey: 'fake', model: 'gpt-6.3-astra', effort: 'none' }), /effort/);
  assert.throws(() => deepseek({ apiKey: 'fake', timeoutMs: 0 }), /timeoutMs/);
  const calls = [];
  const response = {
    choices: [{ finish_reason: 'stop', message: { content: 'done ok', reasoning_content: 'private' } }],
  };
  const reply = await deepseek({
    apiKey: 'fake',
    files: false,
    effort: 'low',
    fetch: capture(response, calls),
  })(observation);
  assert.deepEqual(calls[0].body.thinking, { type: 'enabled' });
  assert.equal(calls[0].body.reasoning_effort, 'low');
  assert.equal(reply.text, 'done ok');
  assert.doesNotMatch(JSON.stringify(reply), /private/);
});

test('one deadline includes uploads and marks only timeouts as retryable', async () => {
  const fetch = async (_, { signal }) =>
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(Error('missing cancellation')), 500);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(signal.reason);
        },
        { once: true },
      );
    });
  for (const build of [openai, deepseek]) {
    const adapter = build({ apiKey: 'fake', fetch, timeoutMs: 15 });
    await assert.rejects(adapter(observation), (e) => e.kind === 'timeout' && e.retry);
    const ac = new AbortController();
    const request = adapter({ ...observation, signal: ac.signal });
    ac.abort();
    await assert.rejects(request, (e) => e.name === 'AbortError' && !e.retry);
    await adapter.close?.();
  }
});

test('a model override keeps reasoning off and never retries a rejection with provider defaults', async () => {
  for (const api of ['responses', 'chat']) {
    const calls = [];
    const model = openai({
      apiKey: 'fake',
      model: 'vision-custom',
      api,
      fetch: async (_, init) => {
        calls.push(JSON.parse(init.body));
        return new Response(null, { status: 400 });
      },
    });
    await assert.rejects(model(observation), (e) => e.http === 400 && !e.retry);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].model, 'vision-custom');
    assert.equal(api === 'responses' ? calls[0].reasoning?.effort : calls[0].reasoning_effort, 'none');
  }
});

test('authentication, refusals and truncation cannot dispatch partial actions', async () => {
  const refuse = {
    ...good,
    output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'HIDDEN' }] }],
  };
  await assert.rejects(
    openai({ apiKey: 'fake', fetch: capture(refuse, []) })(observation),
    (e) => e.usage.total === 152 && !e.message.includes('HIDDEN'),
  );
  const limited = { ...good, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } };
  assert.equal((await openai({ apiKey: 'fake', fetch: capture(limited, []) })(observation)).truncated, true);
  for (const model of [
    openai({ apiKey: 'fake', fetch: async () => new Response('PRIVATE', { status: 401 }) }),
    deepseek({ apiKey: 'fake', fetch: async () => new Response('PRIVATE', { status: 401 }) }),
  ]) {
    await assert.rejects(
      model(observation),
      (e) => e.http === 401 && !e.retry && !e.message.includes('PRIVATE'),
    );
    await model.close?.();
  }
  assert.throws(() => openai({ apiKey: 'fake', baseURL: 'http://insecure.example/' }), /HTTPS/);
});

test('a real HTTP exchange against a loopback endpoint preserves the OpenAI request and timings', async (t) => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const received = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, body: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url.endsWith('/responses') ? good : chat));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  for (const api of ['responses', 'chat']) {
    const network = {};
    const model = openai({
      apiKey: 'local',
      api,
      baseURL: 'http://127.0.0.1:' + server.address().port + '/v1/',
    });
    const result = await model({ ...observation, network });
    assert.equal(result.text, 'done ok');
    assert.ok(network.requestBytes > 0 && network.responseBytes > 0);
    assert.equal(network.http, 200);
    assert.ok(network.totalMs >= network.headersMs);
  }
  assert.deepEqual(received[0].body.reasoning, { effort: 'low' });
  assert.equal(received[1].body.reasoning_effort, 'low');
  assert.deepEqual(
    received.map((r) => r.path),
    ['/v1/responses', '/v1/chat/completions'],
  );
});

test('payload limits discard whole historical image groups, never text or the latest image', async () => {
  const { encode } = await import('../src/models/messages.js');
  const previous = { ...frame, webp: Buffer.alloc(80, 23) };
  const input = { ...observation, history: [{ ...observation.history[0], frames: [previous, previous] }] };
  for (const responses of [false, true]) {
    const full = encode(input, {}, responses);
    const smaller = encode(input, {}, responses, Buffer.byteLength(full) - 1);
    assert.equal((smaller.match(/data:image/g) ?? []).length, 1);
    assert.match(smaller, /Y3VycmVudA==/);
    assert.match(smaller, /press Enter/);
    assert.match(smaller, /First screen/);
    assert.throws(() => encode(input, {}, responses, 20), /request size/);
  }
});
test('the DeepSeek wire format keeps pending feedback across consecutive cancelled observations', async () => {
  const requests = [];
  const proposals = ['click 12 23 || press Enter', 'invalid', 'click 44 55', 'click 66 77', 'done ok'];
  const model = deepseek({
    apiKey: 'fake',
    files: false,
    fetch: async (_url, { body }) => {
      const content = proposals[requests.length];
      requests.push(JSON.parse(body).messages);
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
    },
  });
  let id = 0;
  const fresh = () => [screenshot(++id)];
  const driver = {
    async call(op, { plan }) {
      if (op !== 'execute') return { frames: fresh() };
      if (plan[0].op === 'done') return { status: 'done', message: 'ok', steps: [] };
      return { status: 'partial', steps: ['click'], frames: fresh() };
    },
    async watch({ round, invalidate }) {
      if (round !== 3 && round !== 4) return { status: 'quiet' };
      invalidate();
      return { status: 'stale', frames: fresh() };
    },
  };
  const result = await runAgent({
    goal: 'Inspect the page',
    model,
    environment: browserEnvironment(driver),
    rounds: 5,
  });
  assert.equal(result.inputs, 1);
  assert.equal(result.status, 'done');
  const latest = requests.at(-1);
  assert.deepEqual(latest.slice(0, 3), requests[1].slice(0, 3));
  assert.deepEqual(latest[0], requests[0][0]);
  assert.match(latest[1].content[0].text, /Inspect the page/);
  assert.equal(latest[2].content, proposals[0]);
  assert.match(
    latest[3].content[0].text,
    /Executed 1\/2 · click 12 23\nSkipped · press Enter[\s\S]*No part of the rejected plan ran/,
  );
  assert.doesNotMatch(JSON.stringify(latest), /cancel|stale|click 44 55|click 66 77/i);
  assert.equal(latest.length, 4);
  for (const old of requests.slice(2, 4)) {
    assert.notDeepEqual(old.at(-1).content.at(-1), latest.at(-1).content.at(-1));
  }
});

test('both model adapters receive the exact navigation receipt, original proposal and new image', async () => {
  const proposal = 'press ArrowDown || press ArrowLeft || press ArrowUp || press ArrowRight';
  for (const api of ['deepseek', 'responses', 'chat']) {
    const requests = [],
      inputs = [];
    const options = {
      apiKey: 'fake',
      fetch: async (_url, { body }) => {
        const payload = JSON.parse(body);
        requests.push(payload.input ?? payload.messages);
        const text = requests.length === 1 ? proposal : 'done ok';
        return Response.json(
          api === 'responses'
            ? { ...good, output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }
            : { ...chat, choices: [{ message: { content: text }, finish_reason: 'stop' }] },
        );
      },
    };
    const model = api === 'deepseek' ? deepseek({ ...options, files: false }) : openai({ ...options, api });
    const environment = browserEnvironment({
      async call(op, { plan }) {
        if (op !== 'execute') return { frames: [screenshot(1)] };
        if (plan[0].op === 'done') return { status: 'done', message: 'ok', steps: [] };
        inputs.push(...plan.map((a) => a.args[0]));
        return { status: 'ok', steps: plan.map((a) => a.op), frames: [screenshot(2)] };
      },
    });
    const result = await runAgent({ goal: 'Navigate', model, environment, rounds: 2 });
    assert.equal(result.status, 'done');
    assert.deepEqual(inputs, ['ArrowDown', 'ArrowLeft']);
    assert.equal(result.inputs, 2);
    const latest = requests[1].at(-1).content;
    assert.equal(requests[1].at(-2).content, proposal);
    assert.match(
      latest[0].text,
      /Executed 2\/4 · press ArrowDown \|\| press ArrowLeft\nSkipped · press ArrowUp \|\| press ArrowRight/,
    );
    assert.match(latest[0].text, /Observation required after 2 consecutive navigation keys/);
    assert.notDeepEqual(latest.at(-1), requests[0].at(-1).content.at(-1));
  }
});

test('both providers receive the same timing policy with idle as the only way to yield', async () => {
  for (const single of [false, true]) {
    const { instructions } = browserEnvironment({}, { single });
    const calls = [];
    for (const model of [
      deepseek({ apiKey: 'fake', files: false, fetch: capture(chat, calls) }),
      openai({ apiKey: 'fake', fetch: capture(good, calls) }),
      openai({ apiKey: 'fake', api: 'chat', fetch: capture(chat, calls) }),
    ])
      await model({ ...observation, instructions });
    for (const { body } of calls) {
      const prompt = body.instructions ?? body.messages[0].content;
      assert.equal(prompt, instructions);
      assert.match(prompt, /fresh view after each batch/);
      assert.match(prompt, /four cyan crosshairs.*x,y.*center/i);
      assert.match(prompt, /references only.*never click/i);
      assert.match(prompt, /idle alone with no arguments/);
      assert.match(prompt, /Never append idle/i);
      assert.match(prompt, /already focused.*without another click/i);
      assert.match(prompt, /placeholder.*entered value/i);
      assert.doesNotMatch(prompt, /\bwait\b|\bscreenshot\b|milliseconds/i);
      assert.equal(prompt.includes('Combine predictable steps'), !single);
      if (!single) assert.match(prompt, /End the batch after Tab, Shift\+Tab, Enter or rightclick/);
      assert.match(prompt, /irreversible actions/);
      assert.match(prompt, /one line/i);
      assert.match(prompt, /rejected.*first required action/i);
      assert.match(prompt, /never separate actions with newlines/i);
      assert.match(prompt, /each block.*separate reply/i);
      assert.match(prompt, /only.*type.*done.*ask.*line breaks/i);
      const examples = [...prompt.matchAll(/```text\n([\s\S]*?)\n```/g)].map((m) => m[1]);
      assert.ok(examples.includes('open https://example.com/'));
      assert.ok(examples.includes('idle'));
      assert.equal(
        examples.some((e) => e.includes(' || ')),
        !single,
      );
      for (const example of examples) {
        const plan = parse(example, { width: 1280, height: 720 }, single ? 1 : 8);
        if (example.includes('\n')) {
          assert.equal(plan.length, 1);
          assert.ok(['type', 'ask', 'done'].includes(plan[0].op));
        }
      }
    }
  }
});

test('the latest user message carries a safe command example without changing the system prompt', async () => {
  for (const api of ['deepseek', 'responses', 'chat']) {
    const requests = [];
    const responses = ['click 15 10 || press PRIVATE', 'open invalid-url', 'done checked'];
    const options = {
      apiKey: 'fake',
      fetch: async (_url, { body }) => {
        const text = responses[requests.length];
        requests.push(JSON.parse(body));
        return Response.json(
          api === 'responses'
            ? { ...good, output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }
            : { ...chat, choices: [{ message: { content: text }, finish_reason: 'stop' }] },
        );
      },
    };
    const model = api === 'deepseek' ? deepseek({ ...options, files: false }) : openai({ ...options, api });
    const environment = browserEnvironment({
      async call(op, { plan }) {
        if (op !== 'execute') return { frames: [screenshot(1)] };
        assert.equal(plan[0].op, 'done');
        return { status: 'done', message: 'checked', steps: [] };
      },
    });
    const result = await runAgent({ goal: 'Visit a page', environment, model, rounds: 3 });
    assert.equal(result.inputs, 0);
    assert.equal(result.status, 'done');
    for (const request of requests) {
      assert.equal(request.instructions ?? request.messages[0].content, environment.instructions);
      assert.doesNotMatch(JSON.stringify(request), /PRIVATE|invalid-url/);
    }
    const last = (i) => (requests[i].input ?? requests[i].messages).at(-1).content[0].text;
    assert.match(last(1), /No part.*Step 2\..*press key[\s\S]*```text\npress Enter\n```/);
    assert.match(
      last(2),
      /Step 1\..*open url[\s\S]*```text\nopen https:\/\/example.com\/\n```\nReturn exactly one action\./,
    );
  }
});

test('the core retries a deadline with a fresh observation and no duplicate input', async () => {
  let frames = 0,
    calls = 0,
    inputs = 0;
  const model = openai({
    apiKey: 'fake',
    timeoutMs: 50,
    fetch: async (_, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.input[0].content[0].text, 'Task: Retry\nFrame ' + ++calls);
      if (calls === 1)
        await new Promise((_, reject) => {
          const timer = setTimeout(() => reject(Error('timeout not applied')), 500);
          init.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(init.signal.reason);
            },
            { once: true },
          );
        });
      return Response.json(good);
    },
  });
  const result = await runAgent({
    goal: 'Retry',
    model,
    rounds: 2,
    environment: {
      observe: async () => ({ text: 'Frame ' + ++frames }),
      parse: (text) => [text],
      execute: async () => {
        inputs++;
        return { status: 'done', steps: ['click'] };
      },
    },
  });
  assert.equal(result.status, 'done');
  assert.equal(calls, 2);
  assert.equal(inputs, 1);
});
