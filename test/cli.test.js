import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readKey } from '../src/runtime/credentials.js';
import { report, summarize } from '../src/runtime/report.js';
import { openSession } from '../src/runtime/session.js';

const cli = fileURLToPath(new URL('../bin/esda.js', import.meta.url));
// Isolate every invocation from developer credentials and local model preferences.
const sample = fileURLToPath(new URL('../config.example.json', import.meta.url));
const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { env: {}, encoding: 'utf8' });
test('CLI validates options before opening a task or prompting for credentials', () => {
  const example = JSON.parse(readFileSync(sample, 'utf8'));
  assert.ok(example.deepseek.apiKey === '' && example.openai.apiKey === '', 'Keep the example keys blank.');
  assert.equal(example.openai.model, 'gpt-6.3-astra');
  assert.equal(example.deepseek.model, 'deepseek-flash');
  const help = invoke('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /ego lite/);
  assert.match(help.stdout, /500/);
  assert.match(help.stdout, /--no-watch\s+Disable browser sampling during inference/);
  const misuse = invoke('doctor', '--config', sample, '--resume', '0000000000000000');
  assert.equal(misuse.status, 1);
  assert.match(misuse.stderr, /doctor cannot resume/i);
  assert.match(help.stdout, /config\.local\.json/);
  for (const [args, why] of [
    [['--rounds', '501'], /500/],
    [['--timeout-ms', '0'], /timeoutMs/],
    [['--provider', 'openai', '--effort', 'none'], /effort/],
    [['--browser', 'chrome'], /Chrome/],
    [['--provider', 'unknown'], /provider/],
    [['--provider', 'codex', '--model', 'unknown'], /gpt-6.3-astra/],
    [['--provider', 'codex', '--base-url', 'https://example.com'], /OpenAI/],
    [['--provider', 'codex', '--inline-images'], /inline/],
    [['--api', 'chat'], /OpenAI/],
    [['--url', 'file:///etc'], /HTTPS/],
    [['--resume', '0000000000000000', '--provider', 'openai'], /OPENAI_API_KEY/],
    [['--resume', '0000000000000000'], /DEEPSEEK_API_KEY/],
  ]) {
    const result = invoke('--config', sample, ...args, 'Test');
    assert.equal(result.status, 1);
    assert.match(result.stderr, why);
  }
});

test('hidden key retries discard the unterminated tail of a log paste', async () => {
  const input = new PassThrough();
  input.isTTY = true;
  const value = 'sk-' + 'ab23'.repeat(8);
  const lines = ['PRIVATE_LOG\nunfinished', '\r', value + '\r'];
  let display = '';
  const output = {
    write(s) {
      display += s;
      if (s.includes('hidden')) setImmediate(() => input.write(lines.shift()));
    },
  };
  assert.equal(await readKey('deepseek', { input, output, env: {} }), value);
  assert.doesNotMatch(display, /ab23|PRIVATE_LOG|unfinished/);
  assert.equal(display.match(/try again/g).length, 2);
  const env = { OPENAI_API_KEY: 'sk-proj-' + value, DEEPSEEK_API_KEY: 'unused' };
  assert.equal(await readKey('openai', { env }), 'sk-proj-' + value);
  assert.deepEqual(env, {});
});

test('a provider override selects its own model and key, without contacting any service', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'esda-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'config.local.json');
  const config = {
    defaultProvider: 'openai',
    openai: { model: 'gpt-test', apiKey: 'sk-' + 'test'.repeat(6) },
    deepseek: { model: 'deepseek-test', apiKey: '' },
  };
  writeFileSync(file, JSON.stringify(config));
  // A missing session exercises the full CLI through model selection, before any I/O with the browser.
  const run = (...args) => {
    const result = invoke('--config', file, '--directory', dir, '--resume', '0000000000000000', ...args);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /testtest/);
    return result.stderr;
  };
  assert.match(run(), /responses#gpt-test[\s\S]*Session not found/);
  assert.match(run('--provider', 'deepseek'), /DEEPSEEK_API_KEY/);
  config.openai = { ...config.openai, effort: 'high', timeoutMs: 1234 };
  writeFileSync(file, JSON.stringify(config));
  assert.match(run(), /reasoning high.*1234 ms/);
  assert.match(run('--effort', 'low', '--timeout-ms', '9876'), /reasoning low.*9876 ms/);
  config.deepseek.apiKey = 'sk-' + 'test'.repeat(7);
  writeFileSync(file, JSON.stringify(config));
  assert.match(run('--provider', 'deepseek'), /completions#deepseek-test/);
  assert.match(run('--model', 'gpt-custom'), /responses#gpt-custom/);
  assert.match(run('--provider', 'codex'), /codex:\/\/chatgpt#gpt-6\.3-astra.*low[\s\S]*Session not found/);
  assert.match(
    run('--provider', 'codex', '--model', 'gpt-6.1-terra'),
    /codex:\/\/chatgpt#gpt-6\.1-terra.*none[\s\S]*Session not found/,
  );
  writeFileSync(file, JSON.stringify(config).slice(0, -1) + ', broken}');
  assert.match(run(), /Invalid configuration/);
  writeFileSync(file, JSON.stringify({ defaultProvider: 'unknown' }));
  assert.match(run(), /provider .*codex/);
  writeFileSync(file, JSON.stringify({ codex: { apiKey: config.openai.apiKey } }));
  assert.match(run('--provider', 'codex'), /Invalid configuration/);
  writeFileSync(file, JSON.stringify({ openai: { apiKey: 123 } }));
  assert.match(run(), /openai.apiKey/);
  writeFileSync(file, JSON.stringify({ openai: { model: config.openai.apiKey } }));
  assert.match(run('--provider', 'openai'), /Invalid model ID/);
  rmSync(file);
  assert.match(run(), /Cannot read configuration/);
});

test('a nonempty provider environment variable wins over its local key', async () => {
  const localKey = 'sk-' + 'local'.repeat(5);
  const override = 'sk-' + 'override'.repeat(3);
  const env = { OPENAI_API_KEY: override, DEEPSEEK_API_KEY: 'unrelated' };
  assert.equal(await readKey('openai', { env, localKey }), override);
  assert.deepEqual(env, {});
  assert.equal(
    await readKey('openai', { env: { OPENAI_API_KEY: '  ' }, localKey, input: { isTTY: false } }),
    localKey,
  );
  await assert.rejects(
    readKey('openai', { env: {}, localKey: 'invalid', input: { isTTY: false } }),
    /openai.apiKey/,
  );
});

// Only the synthetic executable is visible. It leaves a marker if a check launches it.
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'esda-setup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, 'launched');
  const install = () =>
    writeFileSync(join(dir, 'ego-browser'), '#!/bin/sh\n: > "$MARKER"\nexit 1\n', { mode: 0o700 });
  const env = { PATH: dir, MARKER: marker };
  const run = (...args) =>
    spawnSync(process.execPath, [cli, '--config', sample, '--directory', dir, ...args], {
      env,
      encoding: 'utf8',
      timeout: 8000,
    });
  return { dir, marker, env, run, install };
}

test(
  'doctor checks the selected provider and dependencies without invoking the browser or echoing keys',
  { skip: process.platform === 'win32' },
  (t) => {
    const { dir, marker, env, run, install } = setup(t);
    install();
    const first = run('doctor');
    assert.equal(first.status, 0);
    assert.match(first.stdout, /Node\.js/);
    assert.match(first.stdout, /dependencies/);
    assert.match(first.stdout, /deepseek.*hidden prompt/i);
    assert.match(first.stdout, /ego-browser/);
    env.OPENAI_API_KEY = 'sk-' + 'private'.repeat(4);
    const ok = run('doctor', '--provider', 'openai');
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /openai.*OPENAI_API_KEY/i);
    assert.doesNotMatch(ok.stdout + ok.stderr, /private/);
    env.OPENAI_API_KEY = 'malformed-secret';
    const bad = run('doctor', '--provider', 'openai');
    assert.equal(bad.status, 1);
    assert.match(bad.stdout + bad.stderr, /OPENAI_API_KEY.*format/i);
    assert.doesNotMatch(bad.stdout + bad.stderr, /malformed-secret/);
    assert.equal(existsSync(marker), false);
    assert.deepEqual(readdirSync(dir), ['ego-browser']);
  },
);

test('missing ego lite fails before a task starts and never recommends a nonexistent checkpoint', (t) => {
  const { dir, env, run } = setup(t);
  env.DEEPSEEK_API_KEY = 'sk-' + 'private'.repeat(4);
  for (const command of ['doctor', 'Test']) {
    const result = run(command);
    assert.equal(result.status, 1);
    assert.match(result.stderr + result.stdout, /ego lite.*ego-browser.*PATH/);
    assert.doesNotMatch(result.stderr + result.stdout, /ENOENT|--resume|Session |private/);
  }
  assert.deepEqual(readdirSync(dir), []);
});

test(
  'a failed first observation never offers resume and manual resume explains the missing checkpoint',
  { skip: process.platform === 'win32' },
  (t) => {
    const { dir, env, run, install } = setup(t);
    install();
    env.DEEPSEEK_API_KEY = 'sk-' + 'private'.repeat(4);
    const first = run('Test');
    assert.equal(first.status, 1);
    assert.match(first.stderr, /Cannot complete the ego lite call/);
    assert.doesNotMatch(first.stderr, /--resume/);
    const id = first.stderr.match(/Session ([a-f0-9]{16})/)[1];
    const second = run('--resume', id);
    assert.equal(second.status, 1);
    assert.match(second.stderr, /no saved checkpoint/i);
    assert.doesNotMatch(second.stderr, /ENOENT|--resume/);
    const empty = '0000000000000000';
    mkdirSync(join(dir, empty));
    assert.match(run('--resume', empty).stderr, /no saved checkpoint/i);
  },
);

test(
  'an interrupted resume prints the cumulative summary once alongside the original error',
  { skip: process.platform === 'win32' },
  (t) => {
    const { dir, env, install, run } = setup(t);
    install();
    env.DEEPSEEK_API_KEY = 'sk-' + 'private'.repeat(4);
    const session = openSession({
      directory: dir,
      route: 'https://api.deepseek.com/chat/completions#deepseek-flash',
    });
    session.record({ state: 'created', spaceId: 1, name: 'test' });
    session.save({
      goal: 'Private task',
      history: [],
      elapsed: 1234,
      requests: 1,
      inputs: 1,
      tokens: {
        reported: 1,
        input: 100,
        output: 10,
        total: 110,
        cacheInput: 100,
        cached: 40,
        priced: 1,
        costNanoCny: 1000000,
      },
    });
    // Include one response already in the checkpoint, one newer and one unreported.
    session.record({ op: 'response', round: 1, usage: { total: 110 } });
    session.record({ op: 'request', round: 2 });
    session.record({
      op: 'response',
      round: 2,
      usage: { input: 100, output: 20, total: 120, cached: 60, costNanoCny: 2500000 },
    });
    session.record({ op: 'request', round: 3 });
    session.close();
    const result = run('--resume', session.id);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Cannot complete the ego lite call/);
    const elapsed = result.stderr.match(/3 requests · 1 input · (\d+\.\d{3}) s/);
    assert.ok(Number(elapsed?.[1]) >= 1.234);
    assert.match(result.stderr, /230 tokens \(200 in, 30 out\) · 2\/3 requests reported/);
    assert.match(result.stderr, /Input cache hit rate 50\.00%/);
    assert.match(result.stderr, /Estimated cost CNY 0\.00350000 · 2\/3 requests priced/);
    assert.equal(result.stderr.match(/requests reported/g).length, 1);
    assert.ok(result.stderr.includes('--resume ' + session.id));
    assert.doesNotMatch(result.stderr, /private/i);
  },
);

test('unreported usage and unavailable pricing never look like zero spend', () => {
  const lines = summarize({ requests: 1, inputs: 0, elapsed: 30, tokens: { reported: 0 } });
  assert.match(lines, /Token usage unavailable/);
  assert.match(lines, /Estimated cost unavailable/);
  assert.doesNotMatch(lines, /CNY 0|0 tokens/);
});

test('an empty execution receipt does not imply the agent requested an observation', (t) => {
  const output = t.mock.method(console, 'error', () => {});
  report({ op: 'execute', steps: [], status: 'stale', ms: 12 });
  assert.match(output.mock.calls[0].arguments[0], /no steps executed · stale/);
});

test('misplaced CLI flags are caught before credentials and private task text is never echoed', () => {
  for (const args of [
    ['--keep --replay PRIVATE'],
    [' --keep --replay PRIVATE'],
    ['--', '--keep', '--replay', 'PRIVATE'],
    ['--provider deepseek PRIVATE'],
  ]) {
    const result = invoke('--config', sample, ...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /outside.*quotes/i);
    assert.match(result.stderr, /esda --keep --replay "Task"/);
    assert.doesNotMatch(result.stderr, /PRIVATE|API_KEY|Session /);
  }
  const result = invoke('--config', sample, '--resume', '0000000000000000', 'Explain --keep and --replay');
  assert.match(result.stderr, /DEEPSEEK_API_KEY/);
});

test('steering never opens a new session or reads a provider key', () => {
  for (const args of [
    ['--steer', 'bad'],
    ['--steer', '0000000000000000', '--resume', '0000000000000000'],
    ['--replace'],
  ]) {
    const res = invoke(...args, 'PRIVATE');
    assert.equal(res.status, 1);
    assert.doesNotMatch(res.stderr, /PRIVATE|API_KEY|Session /);
    assert.match(res.stderr, /steer|session ID/i);
  }
  const missing = invoke('--steer', '0000000000000000');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /message/);
});
