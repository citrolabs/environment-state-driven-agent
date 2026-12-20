import { setTimeout as sleep } from 'node:timers/promises';
import { append, addUsage } from './history.js';
import { InvalidPlan } from './errors.js';
import { infer } from './inference.js';

export const limits = Object.freeze({ requests: 500, inputs: 1250, durationMs: 30 * 60_000 });

export { InvalidPlan };

function requestLimit(rounds) {
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > limits.requests)
    throw new RangeError('Rounds must be an integer from 1 to ' + limits.requests + '.');
  return rounds;
}

export async function runAgent(options) {
  const { model, environment: env, initial = {}, signal: outer, onEvent, save, trace } = options;
  let goal = initial.goal ?? options.goal;
  if (!goal?.trim()) throw new Error('A goal is required.');
  const start = performance.now();
  const elapsed = () => (initial.elapsed ?? 0) + Math.round(performance.now() - start);
  const left = () => limits.durationMs - elapsed();
  const signal = AbortSignal.any([...(outer ? [outer] : []), AbortSignal.timeout(Math.max(0, left()))]);
  const { instructions } = env;
  const isInput = env.isInput ?? (() => true);
  const tokens = { reported: 0, ...initial.tokens };
  let requests = initial.requests ?? 0,
    inputs = initial.inputs ?? 0;
  const ceiling = Math.min(limits.requests, requests + requestLimit(options.rounds ?? limits.requests));
  const totals = () => ({ requests, inputs, elapsed: elapsed(), tokens: { ...tokens } });
  const result = (status, message) => ({ status, message, ...totals() });
  const event = (op, data = {}) => onEvent?.({ op, round: requests, elapsed: elapsed(), ...data });
  const context = () => ({ signal, round: requests, request: String(requests) });
  const cap = 'Model request limit reached.';
  if (requests >= ceiling || left() <= 0) return result('paused', left() <= 0 ? 'Time limit reached.' : cap);

  let history = initial.history ?? [],
    notice = initial.notice ?? '';
  let corrections = 0,
    retries = 0,
    failedChecks = 0,
    correction = '';
  const persist = (executing = false) => save?.({ goal, history, notice, executing, ...totals() });
  // A live instruction invalidates the proposal, never the task or its input journal.
  // Only the loop applies queued messages, after any in-flight input has a receipt.
  let accepting = true,
    interrupt = new AbortController(),
    replacement;
  const messages = [];
  function send(text, { replace = false } = {}) {
    if (!accepting || signal.aborted || typeof text !== 'string' || !text.trim()) return false;
    if (replace) {
      replacement = text.trim();
      messages.length = 0;
    } else messages.push(text.trim());
    interrupt.abort();
    return true;
  }
  function applyUpdates() {
    const replaced = Boolean(replacement);
    if (replaced) {
      goal = replacement;
      history = [];
      notice = '';
      replacement = undefined;
    }
    notice = [notice, ...messages.map((text) => 'User update: ' + text)].filter(Boolean).join('\n');
    const count = messages.length + Number(replaced);
    messages.length = 0;
    interrupt = new AbortController();
    corrections = retries = failedChecks = 0;
    correction = '';
    persist();
    event('steer', { replaced, count });
  }
  const pause = async (message) => {
    accepting = false;
    if (interrupt.signal.aborted) applyUpdates();
    else persist();
    await env.pause?.(context());
    return result('paused', message);
  };

  try {
    signal.throwIfAborted();
    options.onReady?.({ send });
    let observation = await env.observe({ ...context(), start: true, resume: options.resume === true });
    persist();
    while (requests < ceiling) {
      signal.throwIfAborted();
      if (interrupt.signal.aborted) {
        applyUpdates();
        observation = await env.observe(context());
        continue;
      }
      const frames = observation.frames ?? [];
      const text = [observation.text, notice, correction].filter(Boolean).join('\n');
      requests++;
      event('request', { frames: frames.map(({ id, width, height }) => ({ id, width, height })) });
      await trace?.request?.(requests, frames);
      const network = {};
      const watch =
        env.watch && ((ended, invalidate) => env.watch({ ...context(), observation, ended, invalidate }));
      const outcome = await infer(
        model,
        { instructions, goal, history, text, frames, signal, network },
        watch,
        interrupt.signal,
      );
      const { reply, event: change, error, watchError, ms, usage } = outcome;
      addUsage(tokens, usage);
      event('response', {
        ms,
        usage,
        network,
        status: watchError
          ? 'watch-error'
          : interrupt.signal.aborted
            ? 'steered'
            : (change?.status ?? error?.kind ?? (error ? 'error' : 'ok')),
      });
      signal.throwIfAborted();
      if (watchError) throw watchError;
      if (interrupt.signal.aborted) continue;
      if (change) {
        // No action was taken. Retain outstanding feedback across cancellations.
        observation = change.observation ?? (await env.observe(context()));
        continue;
      }
      if (error) {
        if (!error.retry || ++retries > 2) throw error;
        if (requests >= ceiling) return await pause(cap);
        const delay = Math.max(500 * 2 ** (retries - 1), error.delay ?? 0);
        if (delay >= left()) return await pause('Retry would exceed the remaining time.');
        event('retry', { delay });
        try {
          await sleep(delay, undefined, { signal: AbortSignal.any([signal, interrupt.signal]) });
        } catch (err) {
          if (interrupt.signal.aborted && !signal.aborted) continue;
          throw err;
        }
        observation = await env.observe(context());
        continue;
      }
      retries = 0;
      await trace?.reply?.(requests, reply.text);
      if (interrupt.signal.aborted) continue;
      let plan;
      try {
        if (reply.truncated)
          throw new InvalidPlan('The reply was truncated. Send a shorter plan or a smaller section of text.');
        plan = env.parse(reply.text, observation, { single: corrections >= 2 });
        if (!plan.length) throw new InvalidPlan('Return one action.');
        if (corrections >= 2 && plan.length > 1) throw new InvalidPlan('Only one action is allowed.');
      } catch (err) {
        if (!(err instanceof InvalidPlan)) throw err;
        corrections++;
        event('invalid', { reason: err.message, attempt: corrections });
        if (corrections > 3 || requests >= ceiling) return await pause('Plan rejected. ' + err.message);
        correction =
          'No part of the rejected plan ran. ' +
          err.message +
          (corrections >= 2 ? '\nReturn exactly one action.' : '');
        observation = await env.observe({ ...context(), correction: true });
        continue;
      }
      corrections = 0;
      correction = '';
      // Reserve the largest dispatchable prefix. Charge only confirmed inputs below.
      const planned = env.plannedInputs?.(plan) ?? plan.filter(isInput).length;
      if (inputs + planned > limits.inputs)
        return await pause('Input limit reached. No part of this batch ran.');
      history = append(history, { text, frames, reply: reply.text });
      notice = '';
      // Save the intent before dispatch. A crash here leaves an explicit
      // unknown outcome. Recovery must never automatically replay the plan.
      persist(true);
      signal.throwIfAborted();
      const before = performance.now();
      const receipt = await env.execute(plan, observation, {
        ...context(),
        interrupt: interrupt.signal,
        prefetch: requests < ceiling ? model.prefetch : undefined,
      });
      const sent = plan.slice(0, receipt.steps.length);
      inputs += sent.filter(isInput).length;
      event('execute', {
        status: receipt.status,
        steps: receipt.steps,
        checks: receipt.checks,
        sequence: receipt.sequence,
        ms: Math.round(performance.now() - before),
      });
      signal.throwIfAborted();
      notice = receipt.notice ?? '';
      if (receipt.status === 'blocked') return await pause(receipt.message);
      if (interrupt.signal.aborted) continue;
      if (receipt.status === 'done') {
        accepting = false;
        const changed = await env.finish?.(context());
        if (!changed) return result('done', receipt.message);
        accepting = true;
        observation = changed;
        notice = 'The environment changed before completion. Check the result again.';
        persist();
        continue;
      }
      if (receipt.status === 'ask') return await pause(receipt.message);
      failedChecks = receipt.failedCheck ? failedChecks + 1 : 0;
      if (failedChecks >= 3)
        return await pause('Three consecutive preflight checks failed. Inspect the environment.');
      persist();
      observation = receipt.observation ?? (await env.observe(context()));
    }
    return await pause(cap);
  } finally {
    accepting = false;
    // Preserve cumulative usage even when a takeover or cancellation prevents a result.
    event('stop', totals());
    await model.close?.();
  }
}
