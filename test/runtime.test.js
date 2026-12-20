import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
  appendFileSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runBrowser, sendMessage } from '../src/index.js';
import { screenshot } from './support.js';

function options(t) {
  const directory = mkdtempSync(join(tmpdir(), 'esda-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const calls = [];
  let id = 0;
  return {
    directory,
    calls,
    goal: 'Private task',
    replay: true,
    driver: ({ journal }) => ({
      async call(op, args) {
        calls.push(op);
        if (op === 'start')
          appendFileSync(journal, JSON.stringify({ state: 'created', spaceId: 3, name: 'test' }) + '\n');
        if (op === 'execute') {
          const [{ op: verb, args: values }] = args.plan;
          if (['done', 'ask'].includes(verb)) return { status: verb, message: values[0], steps: [] };
          appendFileSync(journal, JSON.stringify({ request: args.request, state: 'sent', op: verb }) + '\n');
          return { status: 'ok', steps: [verb], frames: [screenshot(++id)] };
        }
        return { status: 'ok', frames: [screenshot(++id)] };
      },
    }),
  };
}

test('replay escapes untrusted text and a resume restores exact observations without redispatch', async (t) => {
  const opts = options(t);
  const model = async () => ({ text: 'type <script>private()</script>', usage: { total: 12 } });
  const first = await runBrowser({ ...opts, model, rounds: 1 });
  assert.equal(first.status, 'paused');
  const dir = join(opts.directory, first.id);
  const journal = readFileSync(join(dir, 'events.jsonl'), 'utf8');
  assert.doesNotMatch(journal, /private|script|base64/i);
  const html = readFileSync(first.replay, 'utf8');
  assert.match(html, /&lt;script&gt;private/);
  assert.match(html, /alt="Model input frame 1"/);
  assert.doesNotMatch(html, /<script>private/);
  const bytes = readFileSync(join(dir, 'replay', '1.model.webp'));
  assert.equal(statSync(join(dir, 'resume', 'context.json')).mode & 0o777, 0o600);
  const second = await runBrowser({
    ...opts,
    goal: 'Continue',
    resume: first.id,
    model: async ({ goal, text, history }) => {
      assert.equal(goal, 'Private task');
      assert.match(text, /Continue/);
      assert.deepEqual(history[0].frames[0].webp, bytes);
      assert.equal(history[0].reply, 'type <script>private()</script>');
      return { text: 'done confirmed' };
    },
  });
  assert.equal(second.status, 'done');
  assert.equal(second.inputs, 1);
  assert.equal(second.requests, 2);
  assert.equal(second.tokens.total, 12);
  assert.deepEqual(opts.calls, ['start', 'execute', 'pause', 'resume', 'execute', 'finish']);
  assert.equal(existsSync(join(dir, 'resume')), false);
  assert.match(readFileSync(second.replay, 'utf8'), /done confirmed/);
  await assert.rejects(runBrowser({ ...opts, model, resume: first.id }), /finished/);
});

test('takeover counts only confirmed inputs and preserves model usage even without replay', async (t) => {
  const opts = options(t);
  const events = [];
  let turn = 0;
  const usage = { input: 100, output: 5, total: 105, cached: 80, costNanoCny: 1250000 };
  await assert.rejects(
    runBrowser({
      ...opts,
      replay: false,
      onEvent: (e) => events.push(e),
      model: async () => ({ text: ++turn === 1 ? 'click 10 10' : 'click 40 30 || press Enter', usage }),
      driver(config) {
        const driver = opts.driver(config);
        return {
          async call(op, args) {
            if (op !== 'execute' || turn === 1) return driver.call(op, args);
            for (const [state, step] of [
              ['sending', 1],
              ['sent', 1],
              ['sending', 2],
            ]) {
              appendFileSync(
                config.journal,
                JSON.stringify({ state, step, op: args.plan[step - 1].op, request: args.request }) + '\n',
              );
            }
            throw Error('The user has taken control.');
          },
        };
      },
    }),
    /user has taken control/,
  );
  const stops = events.filter((e) => e.op === 'stop');
  assert.equal(stops.length, 1);
  const [stop] = stops;
  assert.equal(stop.requests, 2);
  assert.equal(stop.inputs, 2);
  assert.equal(stop.tokens.total, 210);
  assert.equal(stop.tokens.costNanoCny, 2500000);
  const id = events[0].id;
  const resumed = await runBrowser({
    ...opts,
    resume: id,
    verified: true,
    model: async () => ({ text: 'done checked' }),
  });
  assert.equal(resumed.inputs, 2);
  assert.equal(resumed.requests, 3);
  assert.deepEqual(resumed.tokens, stop.tokens);
});

test('a successful model response cannot hide a missing execution receipt in replay', async (t) => {
  for (const intent of [false, true]) {
    const opts = options(t);
    let replay;
    await assert.rejects(
      runBrowser({
        ...opts,
        model: async () => ({ text: 'back' }),
        onEvent: (event) => {
          if (event.replay) replay = event.replay;
        },
        driver(config) {
          const driver = opts.driver(config);
          return {
            async call(op, args) {
              if (op !== 'execute') return driver.call(op, args);
              if (intent)
                appendFileSync(
                  config.journal,
                  JSON.stringify({
                    state: 'sending',
                    request: args.request,
                    step: 1,
                    op: 'back',
                  }) + '\n',
                );
              throw Error('private driver error');
            },
          };
        },
      }),
      /private driver error/,
    );
    const html = readFileSync(replay, 'utf8');
    assert.match(html, intent ? /<strong>unconfirmed<\/strong>/ : /<strong>interrupted<\/strong>/);
    assert.doesNotMatch(html, /private driver error|<strong>ok<\/strong>/);
  }
});

test('unknown dispatch requires verification before normal resume, even without a replay', async (t) => {
  const opts = { ...options(t), replay: false, model: async () => ({ text: 'ask Sign in' }) };
  const task = await runBrowser(opts);
  const dir = join(opts.directory, task.id);
  assert.equal(existsSync(join(dir, 'replay')), false);
  appendFileSync(
    join(dir, 'events.jsonl'),
    JSON.stringify({ state: 'sending', op: 'press', request: '1' }) + '\n',
  );
  await assert.rejects(runBrowser({ ...opts, resume: task.id }), /verified/);
  assert.deepEqual(opts.calls, ['start', 'execute', 'pause']);
  const done = await runBrowser({
    ...opts,
    resume: task.id,
    verified: true,
    model: async ({ text }) => {
      assert.match(text, /unknown/i);
      return { text: 'done verified' };
    },
  });
  assert.equal(done.status, 'done');
});

test('Chrome stays explicitly unavailable and never falls through to another driver', async (t) => {
  const opts = options(t);
  await assert.rejects(
    runBrowser({ ...opts, browser: 'chrome', model: async () => assert.fail() }),
    /Chrome/,
  );
  assert.deepEqual(opts.calls, []);
});
test('a corrupt recovery manifest cannot expose task text or open a browser', async (t) => {
  const opts = { ...options(t), model: async () => ({ text: 'ask Pause' }) };
  const task = await runBrowser(opts);
  const dir = join(opts.directory, task.id);
  writeFileSync(join(dir, 'resume', 'context.json'), 'Private user text, truncated');
  await assert.rejects(runBrowser({ ...opts, resume: task.id }), /^Error: Invalid session manifest\.$/);
  assert.equal(existsSync(join(dir, 'lock')), false);
  assert.deepEqual(opts.calls, ['start', 'execute', 'pause']);
});

test('malformed source tab identities cannot reach a resumed driver', async (t) => {
  const opts = { ...options(t), model: async () => ({ text: 'ask Pause' }) };
  const task = await runBrowser(opts);
  const file = join(opts.directory, task.id, 'resume', 'context.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  for (const tabTrail of ['p1', [null], [{ label: 'p1' }], [{ label: 'p1', targetId: '' }]]) {
    writeFileSync(file, JSON.stringify({ ...saved, tabTrail }));
    await assert.rejects(runBrowser({ ...opts, resume: task.id }), /^Error: Invalid session manifest\.$/);
  }
  assert.deepEqual(opts.calls, ['start', 'execute', 'pause']);
});

test('a paused browser preserves navigation feedback without logging arguments or replaying skipped steps', async (t) => {
  const opts = options(t);
  const inputs = [];
  const driver = opts.driver;
  opts.driver = (config) => {
    const fallback = driver(config);
    return {
      async call(op, ctx) {
        if (op !== 'execute' || ctx.plan[0].op === 'done') return fallback.call(op, ctx);
        inputs.push(...ctx.plan.map((a) => a.args[0]));
        return { status: 'ok', steps: ctx.plan.map((a) => a.op), frames: [screenshot(2)] };
      },
    };
  };
  const proposal = 'press Home || press ArrowDown || press End || type private';
  const first = await runBrowser({ ...opts, rounds: 1, model: async () => ({ text: proposal }) });
  assert.equal(first.status, 'paused');
  const rows = readFileSync(join(opts.directory, first.id, 'events.jsonl'), 'utf8');
  assert.doesNotMatch(rows, /ArrowDown|private/);
  assert.match(rows, /navigation_limit/);
  const second = await runBrowser({
    ...opts,
    resume: first.id,
    model: async ({ text, history }) => {
      assert.equal(history[0].reply, proposal);
      assert.match(
        text,
        /Executed 2\/4 · press Home \|\| press ArrowDown\nSkipped · press End \|\| type \(step 4\)/,
      );
      return { text: 'done ok' };
    },
  });
  assert.equal(second.status, 'done');
  assert.deepEqual(inputs, ['Home', 'ArrowDown']);
});

test(
  'a second CLI process and a voice client can steer a live session without a key',
  { skip: process.platform === 'win32', timeout: 15000 },
  async (t) => {
    const opts = options(t);
    const cli = fileURLToPath(new URL('../bin/esda.js', import.meta.url));
    let id,
      turn = 0,
      control;
    const pending = [];
    const run = await runBrowser({
      ...opts,
      listen: true,
      rounds: 4,
      onEvent(e) {
        if (e.op === 'session') id = e.id;
      },
      onReady(handle) {
        control = handle;
      },
      async model({ text, history, goal, signal }) {
        switch (++turn) {
          case 1:
            pending.push(
              promisify(execFile)(
                process.execPath,
                [cli, '--directory', opts.directory, '--steer', id, 'Private voice detail'],
                { env: {} },
              ),
            );
            await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
            return { text: 'click 40 40' };
          case 2:
            assert.match(text, /Private voice detail/);
            assert.equal(history.length, 0);
            return { text: 'click 25 25' };
          case 3:
            assert.match(text, /Executed 1\/1/);
            pending.push(sendMessage(id, 'New task', { directory: opts.directory, replace: true }));
            await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
            return { text: 'done old' };
          case 4:
            assert.equal(goal, 'New task');
            assert.deepEqual(history, []);
            assert.doesNotMatch(text, /Private voice detail|click/);
            return { text: 'done new' };
        }
      },
    });
    const [sent] = await Promise.all(pending);
    assert.match(sent.stdout, /queued/i);
    assert.doesNotMatch(sent.stdout + sent.stderr, /Private voice detail|API key/);
    assert.equal(run.message, 'new');
    assert.equal(run.inputs, 1);
    assert.equal(control.send('late'), false);
    const log = readFileSync(join(opts.directory, id, 'events.jsonl'), 'utf8');
    assert.equal(log.match(/"op":"steer"/g).length, 2);
    assert.doesNotMatch(log, /Private voice detail|New task/);
    await assert.rejects(sendMessage(id, 'late', { directory: opts.directory }), /running/);
    await assert.rejects(sendMessage('../escape', 'unsafe', { directory: opts.directory }), /session ID/);
  },
);

test('a replaced goal and the fresh history survive resume without old image files', async (t) => {
  const opts = options(t);
  let send,
    turn = 0;
  const first = await runBrowser({
    ...opts,
    rounds: 3,
    onReady: (c) => {
      send = c.send;
    },
    model: async () => {
      if (++turn === 2) {
        send('New goal', { replace: true });
        return { text: 'done old' };
      }
      return { text: 'click 4 5' };
    },
  });
  assert.equal(first.status, 'paused');
  const second = await runBrowser({
    ...opts,
    goal: undefined,
    resume: first.id,
    model: async ({ history, goal }) => {
      assert.equal(goal, 'New goal');
      assert.equal(history.length, 1);
      assert.equal(history[0].frames[0].id, 3);
      assert.deepEqual(
        history[0].frames[0].webp,
        readFileSync(join(opts.directory, first.id, 'replay', '3.model.webp')),
      );
      return { text: 'done new' };
    },
  });
  assert.equal(second.requests, 4);
  assert.equal(second.inputs, 2);
});
