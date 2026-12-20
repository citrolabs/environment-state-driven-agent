import { randomUUID } from 'node:crypto';
import { describeSteps, dispatchBatch, executablePrefix, navigationLimit, repeatsScroll } from './batch.js';
import { parse, isInput } from './dsl.js';
import { modelFrame, toViewport } from './model-frame.js';
import { instructions } from './prompt.js';

const messages = {
  navigation_limit:
    'Observation required after ' +
    navigationLimit +
    ' consecutive navigation keys. Reassess using the latest image.',
  popup: 'Switched to a new tab. Check the new page.',
  stale: 'The screen changed. Reassess the next action using the latest image.',
  partial: 'The batch stopped early. Check the current focus and layout.',
  resized: 'The viewport changed. Locate the controls again.',
  check_timeout: 'The preflight check timed out.',
  moving: 'The screen is still changing.',
  unchanged: 'Sampling ended. Check the latest image for small changes.',
};

function feedback(result, plan, reason) {
  const status = result.status === 'partial' && reason ? 'stale' : result.status;
  // Tab changes travel with the observation until the model accepts it.
  const detail = status === 'popup' ? '' : messages[status];
  if (plan[0].op === 'idle') return ['Idle. No browser input sent.', detail].filter(Boolean).join(' ');
  const count = result.steps.length;
  return [
    'Executed ' + count + '/' + plan.length + ' · ' + describeSteps(plan, 0, count),
    'Skipped · ' + describeSteps(plan, count),
    detail,
  ]
    .filter(Boolean)
    .join('\n');
}

// Keep native pixels private. The core retains only the encoded observation,
// so the dispatch anchor can be released when the next observation arrives.
export function browserEnvironment(driver, { url, keep = false, single = false, monitor = true } = {}) {
  const limit = single ? 1 : 8;
  let pointer,
    tabChanged = false,
    previous = '',
    repeats = 0,
    continuous = false;

  async function observeResult(result, prepared = new Map()) {
    // A cancelled inference or a rejected proposal has not acknowledged the switch.
    if (result.status === 'popup') tabChanged = true;
    if (result.status === 'popup' || result.status === 'resized') pointer = undefined;
    const anchor = result.frames.at(-1);
    const frames = await Promise.all(
      result.frames.map(async (f) => {
        // Only the final frame can use the end-of-batch pointer as a fallback.
        const source = f === anchor && !f.pointer && pointer ? { ...f, pointer } : f;
        return (await prepared.get(f.id)) ?? modelFrame(source);
      }),
    );
    const moving = anchor.motion?.mode === 'continuous';
    const text = [
      tabChanged ? messages.popup : '',
      moving && !continuous ? 'The screen is moving. Prefer stable targets and verify the result.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    continuous = moving;
    return { frames, anchor, text };
  }

  async function execute(plan, observation, { prefetch, ...ctx }) {
    const { anchor, frames, reviewed = false } = observation;
    tabChanged = false;
    const idleStreak = plan[0].op === 'idle' ? (observation.idleStreak ?? 0) : 0;
    const prepared = new Map();
    // Encode a scroll checkpoint while later inputs run. The final receipt
    // remains authoritative. Guard samples must never reach an upload queue.
    const onCheckpoint =
      prefetch && plan.some((action, i) => repeatsScroll(plan[i - 1], action))
        ? (frame) => {
            if (prepared.has(frame.id)) return;
            prepared.set(
              frame.id,
              modelFrame(frame)
                .then((image) => {
                  if (!ctx.signal.aborted && prepared.has(frame.id)) prefetch(image, ctx.signal);
                  return image;
                })
                .catch(() => undefined),
            );
          }
        : undefined;
    const result = await dispatchBatch(plan, (batch) =>
      driver.call('execute', {
        ...ctx,
        anchor,
        pointer,
        reviewed,
        reviewPoint: observation.reviewPoint,
        idleStreak,
        onCheckpoint,
        plan: toViewport(batch, frames.at(-1), anchor),
      }),
    );
    const { status, steps, checks = [], sequence, message } = result;
    const receipt = { status, steps, checks, sequence, message };
    if (['done', 'ask'].includes(status)) return receipt;
    const reason = checks.at(-1)?.reason;
    receipt.notice = feedback(result, plan, reason);
    if (status === 'blocked') return receipt;
    pointer = result.pointer;
    receipt.observation = await observeResult(result, prepared);
    prepared.clear();
    // Only this observation carries the backoff. A replacement frame from
    // the watcher, a navigation or a fresh task starts at the first budget.
    if (status === 'unchanged' && plan[0].op === 'idle') receipt.observation.idleStreak = idleStreak + 1;
    const next = plan[steps.length];
    const singleClick = plan.length === 1 && plan[0].op === 'click';
    const overlayReview =
      !singleClick &&
      (status === 'partial' || status === 'stale') &&
      reason === 'overlay' &&
      next &&
      isInput(next);
    receipt.observation.reviewed = Boolean(overlayReview);
    if (singleClick && status === 'stale') receipt.observation.reviewPoint = result.reviewPoint;
    const sent = plan.slice(0, steps.length).filter(isInput);
    receipt.failedCheck =
      (status === 'stale' && !overlayReview && !receipt.observation.reviewPoint) ||
      status === 'check_timeout' ||
      (status === 'resized' && !sent.length && isInput(plan[0]));
    const batch = sent.length && result.changed === false ? JSON.stringify(sent) : '';
    repeats = batch && batch === previous ? repeats + 1 : batch ? 1 : 0;
    previous = batch;
    if (batch)
      receipt.notice +=
        repeats === 2
          ? '\nTwo identical batches were dispatched with little visible change. Check for subtle edits.'
          : '\nLittle visible change. Verify the outcome before repeating an input.';
    return receipt;
  }

  return {
    instructions: instructions(limit),
    isInput,
    plannedInputs: (plan) => executablePrefix(plan).filter(isInput).length,
    parse: (reply, observation, options) =>
      parse(reply, observation.frames.at(-1), options.single ? 1 : limit),
    async observe({ start, resume, ...ctx }) {
      const op = start ? (resume ? 'resume' : 'start') : 'observe';
      const args = op === 'start' ? { ...ctx, url, name: 'ESDA ' + randomUUID().slice(0, 12) } : ctx;
      return observeResult(await driver.call(op, args));
    },
    watch:
      monitor && driver.watch
        ? async ({ observation, ...ctx }) => {
            const result = await driver.watch({ ...ctx, anchor: observation.anchor });
            if (result.status === 'quiet') return result;
            return { status: result.status, observation: await observeResult(result) };
          }
        : undefined,
    execute,
    pause: (ctx) => driver.call('pause', ctx),
    async finish(ctx) {
      const result = await driver.call('finish', { ...ctx, keep });
      if (result.status === 'popup') return observeResult(result);
    },
  };
}
