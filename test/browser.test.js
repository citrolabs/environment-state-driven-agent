import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from '../src/core/loop.js';
import { browserEnvironment } from '../src/browser/environment.js';
import { screenshot } from './support.js';

function fixture(execute) {
  let id = 0;
  const calls = [];
  const driver = {
    async call(op, data) {
      calls.push(op);
      if (op === 'execute') {
        if (data.plan[0].op === 'done') return { status: 'done', message: 'ok', steps: [] };
        return { ...execute(data), frames: [screenshot(++id)] };
      }
      return { frames: [screenshot(++id)] };
    },
  };
  return { calls, driver };
}

test('partial execution leaves a neutral receipt and exactly one review', async () => {
  let call = 0;
  const attempts = [];
  const { driver, calls } = fixture(({ reviewed }) => {
    attempts.push(reviewed);
    if (attempts.length === 1)
      return { status: 'partial', steps: ['click'], checks: [{ reason: 'overlay' }] };
    return { status: 'ok', steps: ['type'] };
  });
  const model = async ({ history, text, frames }) => {
    if (call === 1) {
      assert.equal(frames.at(-1).id, 2);
      assert.match(text, /Executed 1\/3 · click 30 40\nSkipped · type \(step 2\) \|\| press Enter/);
      assert.match(text, /screen changed/i);
      assert.doesNotMatch(text, /overlay|popup|private/i);
      assert.equal(history[0].reply, 'click 30 40 || type private || press Enter');
    }
    return {
      text: ['click 30 40 || type private || press Enter', 'type revised', 'type next', 'done ok'][call++],
    };
  };
  const result = await runAgent({ goal: 'edit', model, environment: browserEnvironment(driver) });
  assert.equal(result.status, 'done');
  assert.equal(result.inputs, 3);
  assert.deepEqual(attempts, [false, true, false]);
  assert.equal(calls.at(-1), 'finish');
});

test('stale DSL is rejected before the driver sees it, and the next decision uses the resized grid', async () => {
  const { driver, calls } = fixture(({ plan, anchor }) => {
    assert.equal(anchor.width, 1600);
    assert.deepEqual(plan[0].args, [800, 400]);
    return { status: 'ok', steps: ['click'] };
  });
  const base = driver.call.bind(driver);
  driver.call = async (op, args) => {
    const v = await base(op, args);
    if (op === 'observe') return { frames: [screenshot(2, 1600, 800)] };
    return v;
  };
  let turn = 0;
  const result = await runAgent({
    goal: 'edit',
    environment: browserEnvironment(driver),
    model: async ({ frames, history, text }) => {
      if (turn === 1) {
        assert.equal(history.length, 0);
        assert.equal(frames[0].width, 1280);
        assert.match(text, /Step 2/);
      }
      if (turn === 2) {
        assert.match(text, /Executed 1\/1 · click 640 320\nSkipped · none/);
        assert.doesNotMatch(text, /800 400/);
      }
      return { text: ['click 1 2 || press Bogus', 'click 640 320', 'done ok'][turn++] };
    },
  });
  assert.equal(result.inputs, 1);
  assert.deepEqual(calls, ['start', 'observe', 'execute', 'execute', 'finish']);
});

test('switching tabs keeps the committed prefix and does not dispatch the old tail', async () => {
  let turn = 0;
  const { driver } = fixture(() => ({ status: 'popup', steps: ['click'] }));
  await runAgent({
    goal: 'search',
    environment: browserEnvironment(driver),
    model: async ({ text }) => {
      if (turn++ === 0) return { text: 'click 8 9 || type private' };
      assert.match(text, /new tab/i);
      assert.match(text, /Executed 1\/2 · click 8 9\nSkipped · type \(step 2\)/);
      assert.doesNotMatch(text, /private/);
      return { text: 'done ok' };
    },
  });
});
test('an earlier checkpoint cannot inherit the coordinate of a later click', async () => {
  const pointer = [95, 64];
  const environment = browserEnvironment({
    async call(op) {
      if (op === 'start') return { frames: [screenshot(1)] };
      return {
        status: 'ok',
        steps: ['screenshot', 'click'],
        pointer,
        frames: [screenshot(2), screenshot(3)],
      };
    },
  });
  const start = await environment.observe({ start: true });
  const plan = environment.parse('screenshot || click 95 64', start, {});
  const { observation } = await environment.execute(plan, start, {});
  assert.equal(observation.frames[0].pointer, undefined);
  assert.deepEqual(observation.frames[1].pointer, pointer);
});

test('an unseen tab switch survives a later watch cancellation until a plan is accepted', async () => {
  const { driver } = fixture(() => ({ status: 'ok', steps: ['wait'] }));
  let attempt = 0;
  driver.watch = async ({ invalidate }) => {
    if (attempt > 2) return { status: 'quiet' };
    invalidate();
    return { status: attempt === 1 ? 'popup' : 'stale', frames: [screenshot(attempt + 1)] };
  };
  const result = await runAgent({
    goal: 'Inspect',
    environment: browserEnvironment(driver),
    rounds: 4,
    model: async ({ text, history, signal }) => {
      attempt++;
      if (attempt < 3) {
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        return { text: 'click 55 99' };
      }
      if (attempt === 3) {
        assert.equal(history.length, 0);
        assert.match(text, /new tab/);
        assert.doesNotMatch(text, /cancel|stale/i);
        return { text: 'wait 200' };
      }
      assert.doesNotMatch(text, /new tab/);
      return { text: 'done ok' };
    },
  });
  assert.equal(result.requests, 4);
  assert.equal(result.inputs, 0);
});

test('a screen guard takes precedence over the navigation limit and reports the whole skipped tail', async () => {
  const { driver } = fixture(({ plan }) => {
    assert.equal(plan.length, 2);
    return { status: 'stale', steps: [], checks: [{ reason: 'global' }] };
  });
  const env = browserEnvironment(driver);
  const start = await env.observe({ start: true });
  const reply = 'press Home || press PageDown || press End || scroll 20 40 up 350';
  const receipt = await env.execute(env.parse(reply, start, {}), start, {});
  assert.equal(receipt.status, 'stale');
  assert.ok(receipt.notice.startsWith('Executed 0/4 · none\nSkipped · ' + reply));
  assert.match(receipt.notice, /screen changed/i);
  assert.doesNotMatch(receipt.notice, /navigation keys/i);
});

test('a dispatched action with little visual change stays executed and private arguments stay in the proposal', async () => {
  const { driver } = fixture(({ plan }) => ({ status: 'ok', steps: [plan[0].op], changed: false }));
  const env = browserEnvironment(driver);
  const start = await env.observe({ start: true });
  for (const [op, argument] of [
    ['type', 'private'],
    ['open', 'https://example.org/private'],
  ]) {
    const plan = env.parse(op + ' ' + argument, start, {});
    const { notice } = await env.execute(plan, start, {});
    assert.ok(notice.includes('Executed 1/1 · ' + op + ' (step 1)'));
    assert.match(notice, /Skipped · none/);
    assert.match(notice, /visible change/i);
    assert.doesNotMatch(notice, /private/);
  }
});

test('the input budget reserves only the actions that can actually reach the driver', async () => {
  const { driver } = fixture(({ plan }) => ({ status: 'ok', steps: plan.map((a) => a.op) }));
  const result = await runAgent({
    goal: 'Navigate',
    environment: browserEnvironment(driver),
    initial: { inputs: 1248 },
    rounds: 2,
    model: async ({ history }) => ({
      text: history.length ? 'done ok' : 'press Home || press End || press PageUp',
    }),
  });
  assert.equal(result.status, 'done');
  assert.equal(result.inputs, 1250);
});

test('a second-key interruption reports the actual prefix and discards the rest of the proposal', async () => {
  const { driver } = fixture(() => ({
    status: 'partial',
    steps: ['press'],
    checks: [{}, { reason: 'identity' }],
  }));
  const env = browserEnvironment(driver);
  const start = await env.observe({ start: true });
  const plan = env.parse('press ArrowLeft || press Home || press End || screenshot', start, {});
  const receipt = await env.execute(plan, start, {});
  assert.equal(receipt.status, 'partial');
  assert.match(
    receipt.notice,
    /Executed 1\/4 · press ArrowLeft\nSkipped · press Home \|\| press End \|\| screenshot/,
  );
  assert.match(receipt.notice, /screen changed/i);
  assert.doesNotMatch(receipt.notice, /navigation keys/i);
});
