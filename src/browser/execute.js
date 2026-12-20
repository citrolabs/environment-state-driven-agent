import { dispatchBatch } from './batch.js';
import { points } from './dsl.js';
import { changeRate, compare, guardReason, viewChanged, waitForFrame } from './vision.js';

// This bounds a single preflight, independently of the inference watch interval.
const maxCheckAgeMs = 500;

// A wheel origin selects the scrollable area, not an individual control.
// Keep its real coordinates for dispatch, pointer tracking and subsequent sampling.
const localTargets = (action) => (action.op === 'scroll' ? [] : points(action));

// Every step is checked against the image that informed the decision.
export function execute(io, plan, anchor, pointer, progress = { steps: [], checks: [] }) {
  return dispatchBatch(plan, (batch) => executeSteps(io, batch, anchor, pointer, progress));
}

async function executeSteps(io, plan, anchor, pointer, progress) {
  // The caller keeps the confirmed prefix even on a mid-batch tab switch.
  const { steps, checks } = progress;
  let before = anchor;

  const result = (status, latest, message) => {
    if (latest && viewChanged(anchor, latest)) pointer = undefined;
    const frames = latest ? [pointer ? { ...latest, pointer } : latest] : [];
    const changed = Boolean(latest && changeRate(compare(anchor, latest)) >= 0.01);
    return { status, steps, frames, message, checks, pointer, changed };
  };

  for (const [i, action] of plan.entries()) {
    io.check();
    const { op, args } = action;
    // Terminal replies have no browser input to validate. The worker still
    // verifies task ownership and the active tab around this call.
    if (op === 'done' || op === 'ask') return result(op, null, args[0]);
    if (op === 'idle') {
      const { frame, status } = await waitForFrame(io, 'idle', anchor, pointer);
      steps.push(op);
      return result(status === 'stable' ? 'ok' : status, frame);
    }

    // Validate the entire proposal at entry and each point again before use.
    // Keyboard events have no point target. Wheel origins select a region.
    const targets = i === 0 ? plan.flatMap(localTargets) : localTargets(action);
    // Keep at most two frame references. Accessing image.png can synchronously
    // encode a full Retina capture, so defer replay until the step is resolved.
    const review = [];
    let current, prepared;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        current = await io.capture();
        const captureMs = Math.ceil(io.now() - current.at);
        if (io.replay) review.push(current);
        const diff = compare(anchor, current, targets);
        // Some adapters can establish the navigation ID only on first capture.
        if (viewChanged(before, current)) diff.identity = true;
        const risk = guardReason(diff);
        if (!risk) prepared = await io.prepare?.(action, current);
        const age = Math.ceil(io.now() - current.at);
        const reason = risk ?? (age >= 0 && age <= maxCheckAgeMs ? undefined : 'slow');
        checks.push({
          step: i + 1,
          frame: current.id,
          age,
          captureMs,
          limitMs: maxCheckAgeMs,
          ...diff,
          reason,
        });
        // An unavailable destination is known before any input is attempted.
        if (!reason && prepared?.skip) return result(prepared.skip, current);
        if (!reason) break;
        // A slow ordinary check gets one retry, never an extra confirmation.
        if (reason === 'slow' && attempt === 0) continue;
        const status = reason === 'slow' ? 'check_timeout' : steps.length ? 'partial' : 'stale';
        // A local change needs a new decision, not a guess about the control.
        // Reuse the fresh sample if the wider scene needs no settling.
        if (reason === 'target' && age >= 0 && age <= maxCheckAgeMs) return result(status, current);
        const { frame } = await waitForFrame(io, 'auto', current, pointer, current);
        return result(status, frame);
      }
      // Intent and delivery receipts remain synchronous even with replay enabled.
      io.check();
      if (io.interrupted?.()) return result('steered', current);
      const event = { step: i + 1, op, frame: current.id };
      io.record({ ...event, state: 'sending' });
      const outcome = await io.send(action, prepared);
      io.record({ ...event, state: 'sent' });
      steps.push(op);
      io.motion?.dispatched(action);
      await io.receipt?.(outcome, prepared);
    } finally {
      for (const image of review) io.replay(image);
    }
    before = current;
    pointer = points(action).at(-1) ?? pointer;
    if (op === 'open' || op === 'back') pointer = undefined;
    // The newly focused control after Tab or submission needs a fresh decision.
    if (
      ((op === 'press' && ['Tab', 'Shift+Tab', 'Enter'].includes(args[0])) || op === 'rightclick') &&
      i + 1 < plan.length
    ) {
      const fresh = await waitForFrame(io, 'auto', before);
      return result('partial', fresh.frame);
    }
  }
  const { frame, status } = await waitForFrame(io, 'auto', before, pointer);
  return result(status === 'stable' ? 'ok' : status, frame);
}
