import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, InvalidPlan } from '../src/core/loop.js';

function counter() {
  let count = 0;
  const read = () => ({ text: String(count) });
  return {
    instructions: 'Increment the counter or report its value.',
    observe: async () => read(),
    parse(text) {
      if (!['increment', 'report'].includes(text)) throw new InvalidPlan('Use increment or report.');
      return [{ op: text }];
    },
    async execute(plan) {
      if (plan[0].op === 'report') return { status: 'done', message: String(count), steps: [] };
      count++;
      return { status: 'ok', steps: ['increment'], observation: read() };
    },
  };
}
const goal = 'Report the counter after one increment.';

test('a non-browser environment runs without pixels and repairs errors before dispatch', async () => {
  const seen = [];
  const result = await runAgent({
    goal,
    environment: counter(),
    model: async (input) => {
      seen.push(input);
      return { text: ['invalid', 'increment', 'report'][seen.length - 1] };
    },
  });
  assert.equal(result.message, '1');
  assert.equal(result.inputs, 1);
  assert.equal(seen[1].history.length, 0);
  assert.match(seen[1].text, /increment or report/);
  assert.equal(seen[2].history[0].reply, 'increment');
  assert.equal(seen[2].text, '1');
  assert.equal(seen[2].instructions, seen[0].instructions);
});

test('a cancelled proposal cannot enter history or consume a pending receipt', async () => {
  const env = counter();
  let calls = 0;
  env.watch = async ({ invalidate }) => {
    invalidate();
    return { status: 'stale', observation: { text: 'changed' } };
  };
  const result = await runAgent({
    goal,
    environment: env,
    initial: { notice: 'Previous step ran.' },
    model: async (input) => {
      if (++calls === 1) {
        await new Promise((resolve) => input.signal.addEventListener('abort', resolve, { once: true }));
        return { text: 'increment' };
      }
      assert.deepEqual(input.history, []);
      assert.match(input.text, /Previous step ran\./);
      assert.match(input.text, /changed/);
      assert.doesNotMatch(input.text, /cancel/i);
      return { text: 'report' };
    },
  });
  assert.equal(result.message, '0');
  assert.equal(result.requests, 2);
});

test('accepted turns evict images in batches, preserving all text', async () => {
  const env = counter();
  const picture = (n) => ({ text: String(n), frames: [{ id: n }] });
  env.observe = async () => picture(1);
  let turn = 1;
  env.execute = async () => ({ status: 'ok', steps: ['increment'], observation: picture(++turn) });
  const result = await runAgent({
    goal,
    rounds: 41,
    environment: env,
    model: async ({ history }) => {
      const first = turn > 40 ? 31 : turn > 25 ? 16 : 1;
      assert.equal(history.length, turn - 1);
      assert.deepEqual(
        history.flatMap((t) => t.frames.map((f) => f.id)),
        Array.from({ length: turn - first }, (_, i) => i + first),
      );
      assert.ok(history.every((t, i) => t.text === String(i + 1) && t.reply === 'increment'));
      return { text: 'increment' };
    },
  });
  assert.equal(result.status, 'paused');
  assert.equal(result.inputs, 41);
});

test('a partial model reply is rejected even when the visible prefix parses', async () => {
  const env = counter();
  let calls = 0;
  const result = await runAgent({
    environment: env,
    goal,
    model: async ({ history, text }) => {
      if (!calls++) return { text: 'increment', truncated: true };
      assert.deepEqual(history, []);
      assert.match(text, /truncated/);
      return { text: 'report' };
    },
  });
  assert.equal(result.message, '0');
  assert.equal(result.inputs, 0);
});

test('request, dispatch and time limits are cumulative, including the last permitted turn', async () => {
  const result = await runAgent({ goal, environment: counter(), model: async () => ({ text: 'increment' }) });
  assert.equal(result.requests, 500);
  assert.equal(result.inputs, 500);
  for (const initial of [{ elapsed: 1_800_000 }, { requests: 500 }]) {
    const stopped = await runAgent({
      goal,
      environment: counter(),
      initial,
      model: async () => assert.fail(),
    });
    assert.equal(stopped.status, 'paused');
  }
  const last = await runAgent({
    goal,
    environment: counter(),
    initial: { inputs: 1249, requests: 498 },
    model: async () => ({ text: 'increment' }),
  });
  assert.equal(last.inputs, 1250);
  assert.equal(last.requests, 500);
  assert.match(last.message, /Input limit/);
});

test('syntax corrections fall back to one step, then stop after four bad replies', async () => {
  let calls = 0;
  const result = await runAgent({
    goal,
    environment: counter(),
    model: async ({ text, history }) => {
      assert.deepEqual(history, []);
      if (calls >= 2) assert.match(text, /exactly one action/);
      calls++;
      return { text: 'invalid' };
    },
  });
  assert.equal(result.status, 'paused');
  assert.equal(calls, 4);
  assert.equal(result.inputs, 0);
});

test('the stop event keeps earlier usage when a takeover cancels an in-flight model request', async () => {
  const environment = counter();
  const events = [];
  let turn = 0;
  environment.watch = async () => {
    throw Error('User takeover');
  };
  await assert.rejects(
    runAgent({
      goal,
      environment,
      onEvent: (e) => events.push(e),
      model: async ({ signal }) => {
        if (!turn++)
          return {
            text: 'increment',
            usage: { input: 20, output: 3, total: 23, cached: 10, costNanoCny: 5000 },
          };
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        throw Error('Aborted');
      },
    }),
    /User takeover/,
  );
  const failed = events.find((e) => e.status === 'watch-error');
  assert.ok(Number.isFinite(failed.ms));
  const stop = events.at(-1);
  assert.equal(stop.op, 'stop');
  assert.equal(stop.requests, 2);
  assert.equal(stop.inputs, 1);
  assert.deepEqual(stop.tokens, {
    reported: 1,
    input: 20,
    output: 3,
    total: 23,
    cached: 10,
    cacheInput: 20,
    costNanoCny: 5000,
    priced: 1,
  });
});

test('cancellation after a response retains its usage and active time without dispatch', async () => {
  const cancel = new AbortController();
  let stop;
  await assert.rejects(
    runAgent({
      environment: counter(),
      goal,
      signal: cancel.signal,
      initial: {
        requests: 2,
        elapsed: 2200,
        tokens: { reported: 1, input: 100, output: 10, total: 110, priced: 1, costNanoCny: 1000000 },
      },
      model: async () => ({
        text: 'increment',
        usage: { input: 30, output: 2, total: 32, costNanoCny: 300000 },
      }),
      onEvent(event) {
        if (event.op === 'response') cancel.abort();
        if (event.op === 'stop') stop = event;
      },
    }),
    { name: 'AbortError' },
  );
  assert.equal(stop.inputs, 0);
  assert.equal(stop.requests, 3);
  assert.ok(stop.elapsed >= 2200);
  assert.deepEqual(stop.tokens, {
    reported: 2,
    input: 130,
    output: 12,
    total: 142,
    priced: 2,
    costNanoCny: 1300000,
  });
});

test('a live clarification supersedes a pending decision even without a watcher or cooperative model', async () => {
  let send,
    round = 0,
    frame = 0,
    old;
  const events = [];
  const result = await runAgent({
    goal,
    environment: { ...counter(), observe: async () => ({ text: 'frame ' + ++frame }) },
    onReady(control) {
      send = control.send;
    },
    onEvent: (e) => events.push(e),
    initial: { notice: 'Sent once.' },
    async model(input) {
      if (++round === 1) {
        old = input.signal;
        assert.equal(send('  '), false);
        queueMicrotask(() => {
          send('Keep this page');
          send('Read only');
        });
        return new Promise(() => {});
      }
      assert.ok(old.aborted);
      assert.deepEqual(input.history, []);
      assert.equal(input.goal, goal);
      assert.match(input.text, /frame 2.*Sent once\..*Keep this page.*Read only/s);
      return { text: 'report' };
    },
  });
  assert.equal(result.requests, 2);
  assert.equal(result.inputs, 0);
  assert.equal(send('Too late'), false);
  assert.equal(events.find((e) => e.op === 'response').status, 'steered');
  assert.doesNotMatch(JSON.stringify(events), /Read only/);
});

test('replace clears previous context while keeping costs and a confirmed partial receipt in the journal', async () => {
  let send,
    turn = 0,
    observations = 0;
  const environment = counter();
  const events = [];
  environment.observe = async () => ({ text: 'fresh ' + ++observations });
  const original = environment.execute;
  environment.execute = async (plan, observation, ctx) => {
    if (plan[0].op === 'report') return original(plan);
    assert.equal(ctx.interrupt.aborted, false);
    send('Correction to previous goal');
    send('Count only', { replace: true });
    send('Be brief');
    assert.ok(ctx.interrupt.aborted);
    return { status: 'interrupted', steps: ['increment'], notice: 'Old receipt' };
  };
  const result = await runAgent({
    goal,
    environment,
    onReady: (control) => {
      send = control.send;
    },
    onEvent: (e) => events.push(e),
    model: async ({ text, goal: task, history }) => {
      if (++turn === 1) return { text: 'increment', usage: { total: 12 } };
      assert.equal(task, 'Count only');
      assert.deepEqual(history, []);
      assert.match(text, /fresh 2.*Be brief/s);
      assert.doesNotMatch(text, /previous goal/);
      return { text: 'report' };
    },
  });
  assert.equal(result.inputs, 1);
  assert.equal(result.tokens.total, 12);
  assert.equal(result.requests, 2);
  assert.deepEqual(events.find((e) => e.op === 'execute').steps, ['increment']);
});

test('steering wins over an old terminal answer while a watcher drains and on the last request', async () => {
  let send, saved;
  const environment = counter();
  environment.watch = async ({ ended }) => {
    await new Promise((resolve) => ended.addEventListener('abort', resolve, { once: true }));
    send('New goal', { replace: true });
    return { status: 'quiet' };
  };
  environment.execute = () => assert.fail('late proposal');
  const result = await runAgent({
    goal,
    environment,
    rounds: 1,
    onReady: (control) => {
      send = control.send;
    },
    save: (s) => {
      saved = s;
    },
    model: () =>
      new Promise((resolve) => setImmediate(() => resolve({ text: 'report', usage: { total: 15 } }))),
  });
  assert.equal(result.status, 'paused');
  assert.equal(result.tokens.total, 15);
  assert.equal(saved.goal, 'New goal');
  assert.deepEqual(saved.history, []);
  assert.equal(saved.requests, 1);
});

test('updates cancel pending retry delays and preserve the new instruction through a rejected plan', async () => {
  let send,
    round = 0;
  const result = await runAgent({
    goal,
    environment: counter(),
    onReady: (control) => {
      send = control.send;
    },
    onEvent(e) {
      if (e.op === 'retry') send('Check the count');
    },
    async model(input) {
      if (++round === 1) throw Object.assign(Error('temporary'), { retry: true, delay: 60000 });
      assert.match(input.text, /Check the count/);
      return { text: round === 2 ? 'invalid' : 'report' };
    },
  });
  assert.equal(result.status, 'done');
  assert.equal(result.requests, 3);
});
