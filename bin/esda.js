#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { limits } from '../src/core/loop.js';
import { deepseek } from '../src/models/deepseek.js';
import { openai } from '../src/models/openai.js';
import { codex } from '../src/models/codex.js';
import { diagnose, loadBrowser, requireEgo } from '../src/runtime/setup.js';
import { hasCheckpoint } from '../src/runtime/session.js';
import { sendMessage } from '../src/runtime/steering.js';
import { resolveConfig } from '../src/runtime/config.js';
import { readKey } from '../src/runtime/credentials.js';
import { report, summarize, printable } from '../src/runtime/report.js';
import { address } from '../src/browser/dsl.js';

const help = `ESDA · Environment State Driven Agent

  esda doctor [options]    Check local setup without starting a browser or calling a model
  esda [options] "Task"
  esda --resume ID [options] ["Clarification"]
  esda --steer ID [--replace] [--directory PATH] "Message"

  --config PATH      Use this JSON file instead of the project's config.local.json
  --provider NAME    Select deepseek, openai or codex (ChatGPT login, no API key)
  --model ID         Override the selected provider's model
  --effort LEVEL     Reasoning effort (auto selects the model default)
  --timeout-ms N     Model attempt timeout in milliseconds (default 60000)
  --api MODE         OpenAI responses (default) or chat
  --base-url URL     Trusted OpenAI API root, including /v1
  --inline-images    Inline DeepSeek images instead of using temporary files
  --browser NAME     ego (ego lite). Chrome is reserved.
  --url URL          Start on this HTTP(S) page
  --rounds N         Request limit for this run, 1–${limits.requests}
  --single           One action per decision
  --no-watch         Disable browser sampling during inference
  --no-motion        Disable motion learning
  --keep             Leave the result tab open on success
  --replay           Keep full decisions and screenshots on disk
  --directory PATH   Session root (default ~/.esda)
  --resume ID        Return control and resume an existing task
  --steer ID         Send a user update to an active local session
  --replace          Replace the current goal and clear model history with --steer
  --verified         Confirm you checked an input with an unknown outcome
  -h, --help         Show help

Budgets span resumptions. Up to ${limits.requests} requests, ${limits.inputs} inputs and ${limits.durationMs / 60000} minutes.
Default provider without a config file is deepseek.
For API providers, use DEEPSEEK_API_KEY or OPENAI_API_KEY, then the local apiKey, then the hidden prompt.
Codex defaults to gpt-6.3-astra (low). Use --model gpt-6.1-terra for effort none.`;

const string = { type: 'string' },
  flag = { type: 'boolean' };
async function main() {
  const options = {
    config: string,
    provider: string,
    model: string,
    effort: string,
    'timeout-ms': string,
    api: string,
    'base-url': string,
    'inline-images': flag,
    browser: string,
    url: string,
    rounds: string,
    single: flag,
    'no-watch': flag,
    'no-motion': flag,
    keep: flag,
    replay: flag,
    resume: string,
    steer: string,
    replace: flag,
    directory: string,
    verified: flag,
    help: { ...flag, short: 'h' },
  };
  // A pasted command can place flags inside the quoted task. Never turn
  // task text into options or echo it in an argument parser error.
  const optionHint = 'Put ESDA options outside the task quotes. Try esda --keep --replay "Task"';
  const startsWithOption = (text) => Object.hasOwn(options, /^--([\w-]+)(?=\s|=|$)/.exec(text)?.[1]);
  const args = process.argv.slice(2);
  if (args.some((arg) => /^--[\w-]+\s/.test(arg) && startsWithOption(arg))) throw Error(optionHint);
  const { values: v, positionals } = parseArgs({ args, allowPositionals: true, options });
  const goal = positionals.join(' ').trim();
  if (v.help) return console.log(help);
  if (v.steer !== undefined) {
    if (Object.keys(v).some((key) => !['steer', 'replace', 'directory'].includes(key)))
      throw Error('Use --steer with only --replace or --directory.');
    await sendMessage(v.steer, goal, { directory: v.directory, replace: v.replace });
    return console.log('User update queued.');
  }
  if (v.replace) throw Error('--replace requires --steer.');
  if (!goal && !v.resume) return console.log(help);
  if (startsWithOption(goal)) throw Error(optionHint);
  const doctor = goal === 'doctor';
  if (doctor && v.resume) throw Error('Doctor cannot resume a task. Remove --resume to check setup.');
  const { checkBrowser, runBrowser } = await loadBrowser(doctor);
  checkBrowser(v.browser);
  const { provider, localKey, ...optionsForModel } = resolveConfig({
    ...v,
    timeoutMs: v['timeout-ms'] === undefined ? undefined : Number(v['timeout-ms']),
  });
  const gpt = provider === 'openai';
  if (!gpt && (v.api || v['base-url'])) throw Error('--api and --base-url apply only to OpenAI.');
  if (provider !== 'deepseek' && v['inline-images']) throw Error('--inline-images applies only to DeepSeek.');
  if (v.api && !['responses', 'chat'].includes(v.api)) throw Error('Choose responses or chat.');
  if (v.verified && !v.resume) throw Error('--verified requires --resume.');
  if (v.url && v.resume) throw Error('Cannot override the starting URL on resume.');
  if (v.url) address(v.url);
  const rounds = Number(v.rounds ?? limits.requests);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > limits.requests)
    throw Error('Use --rounds 1–' + limits.requests + '.');
  let model;
  if (provider === 'codex') {
    model = codex(optionsForModel);
    if (!v.resume) requireEgo();
    if (doctor) {
      await model.check();
      console.log(
        `OK    Found ego-browser. Codex confirmed ${model.route} with effort ${model.effort}, ${model.timeoutMs} ms timeout.`,
      );
      return;
    }
  } else {
    if (doctor) return diagnose({ provider, ...optionsForModel, localKey });
    if (!v.resume) requireEgo();
    const config = { apiKey: await readKey(provider, { localKey }), ...optionsForModel };
    model = gpt
      ? openai({ ...config, api: v.api, baseURL: v['base-url'] })
      : deepseek({ ...config, files: !v['inline-images'] });
  }
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let session, totals;
  try {
    console.error(
      'Sending your task, action history and screenshots to ' +
        model.route +
        ` (reasoning ${model.effort}, ${model.timeoutMs} ms timeout)` +
        '. Local recovery data is plaintext.',
    );
    if (v.replay) console.error('Replay keeps screenshots and complete replies, including typed text.');
    const result = await runBrowser({
      listen: true,
      goal,
      model,
      rounds,
      signal: cancel.signal,
      browser: v.browser,
      keep: v.keep,
      url: v.url,
      directory: v.directory,
      resume: v.resume,
      verified: v.verified,
      replay: v.replay,
      single: v.single,
      monitor: !v['no-watch'],
      motion: !v['no-motion'],
      onEvent(e) {
        if (e.op === 'session') {
          session = e;
          console.error('Session ' + e.id);
          if (!e.listening)
            console.error('Live updates unavailable. Use a short, private session path on macOS or Linux.');
        } else if (e.op === 'stop') totals = e;
        else report(e);
      },
    });
    totals = result;
    console.log(printable(result.message));
    if (result.status === 'paused') process.exitCode = 2;
  } catch (error) {
    process.exitCode = cancel.signal.aborted ? 130 : 1;
    console.error(cancel.signal.aborted ? 'Cancelled. Check the last input.' : printable(error.message));
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    if (totals) console.error(summarize(totals));
    const remaining =
      !totals ||
      (totals.requests < limits.requests &&
        totals.inputs < limits.inputs &&
        totals.elapsed < limits.durationMs);
    if (session?.replay && existsSync(session.replay)) console.error('Replay ' + session.replay);
    if (process.exitCode && remaining && session && hasCheckpoint(v.directory, session.id))
      console.error('Check the page before resuming with the same model and --resume ' + session.id);
  }
}

main().catch((error) => {
  console.error(printable(error.message));
  process.exitCode = 1;
});
