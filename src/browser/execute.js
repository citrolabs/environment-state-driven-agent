import { dispatchBatch } from './batch.js';
import { isInput, isNavigationKey, points } from './dsl.js';
import { regionOutside } from './motion-region.js';
import { changeRate, compare, distantChange, guardReason, viewChanged, waitForFrame } from './vision.js';

// This bounds a single preflight, independently of the inference watch interval.
const maxCheckAgeMs = 500;

// A wheel origin selects the scrollable area, not an individual control.
// Keep its real coordinates for dispatch, pointer tracking and subsequent waits.
const localTargets = (action) => (action.op === 'scroll' ? [] : points(action));

// A decision remains tied to the model's final image; intermediate photos
// only change what the next request will see. They never authorize clicks.
export function execute(io, plan, anchor, pointer, progress = { steps: [], checks: [] }) {
  return dispatchBatch(plan, (batch) => executeSteps(io, batch, anchor, pointer, progress));
}

async function executeSteps(io, plan, anchor, pointer, progress) {
  // The caller keeps the confirmed prefix even on a mid-batch tab switch.
  const { steps, checks } = progress;
  // Passive waits and screenshots do not create another input or prove progress.
  const inputs = plan.filter(isInput);
  const singleClick = inputs.length === 1 && inputs[0].op === 'click';
  const photos = [];
  let lastInput,
    before = anchor,
    focusY,
    observation;
  // Freeze the dispatched pointer at each checkpoint. A later click in
  // the batch must not move the cursor on an earlier observation.
  const remember = (image) => {
    if (!image || photos.at(-1)?.image === image) return;
    if (image.width !== anchor.width || image.height !== anchor.height || image.page !== anchor.page)
      pointer = undefined;
    photos.push({ image, pointer });
  };
  const result = (status, latest, message) => {
    remember(latest);
    const frames = photos.map(({ image, pointer }) => (pointer ? { ...image, pointer } : image));
    // A remote cut alone is not visible progress. Always return the receipt
    // and the fresh frame, even if the page gave no feedback at the target.
    const click = singleClick && lastInput ? pointer : undefined;
    const diff = latest && compare(anchor, latest, click ? [click] : []);
    const changed = Boolean(
      diff &&
      changeRate(diff) >= 0.01 &&
      (!click || regionOutside(anchor, latest, diff, click) === undefined),
    );
    return {
      status,
      steps,
      frames,
      message,
      checks,
      pointer,
      changed,
    };
  };

  for (const [i, action] of plan.entries()) {
    io.check();
    const { op, args } = action;
    // Terminal replies have no browser input to validate. The worker still
    // verifies task ownership and the active tab around this call.
    if (op === 'done' || op === 'ask') return result(op, null, args[0]);
    if (op === 'screenshot' || op === 'wait') {
      if (op === 'wait' || !observation) {
        const mode = op === 'screenshot' ? 'auto' : (args[0] ?? 'change');
        observation = await waitForFrame(io, mode, observation?.frame ?? before, pointer);
      }
      steps.push(op);
      if (op === 'screenshot') remember(observation.frame);
      if (!['stable', 'fixed'].includes(observation.status))
        return result(observation.status, observation.frame);
      // Only an explicit model observation may leave early. Guard and watch
      // samples stay local, even while the rest of this batch is in progress.
      if (op === 'screenshot' && i + 1 < plan.length) io.checkpoint?.(observation.frame, pointer);
      continue;
    }

    // Repeating a wheel gesture can intentionally replace the entire page.
    // Do not extend that exception to clicking or typing on the new content.
    const repeat =
      op === 'scroll' &&
      lastInput?.op === 'scroll' &&
      args[0] === lastInput.args[0] &&
      args[1] === lastInput.args[1] &&
      args[2] === lastInput.args[2];
    if (repeat && observation?.status !== 'stable') {
      observation = await waitForFrame(io, 'auto', before, pointer);
      if (observation.status !== 'stable') return result(observation.status, observation.frame);
    }
    const typing = ['type', 'press'].includes(op);
    // Navigation can redraw a view between keys. When that sequence ends,
    // check the next input against the model image, even if the redraw settled.
    const afterNavigationKey = isNavigationKey(lastInput);
    const continuingNavigation = afterNavigationKey && isNavigationKey(action);
    const chain =
      typing && !afterNavigationKey && ['click', 'doubleclick', 'type', 'press'].includes(lastInput?.op);
    const reference = repeat ? observation.frame : chain ? before : anchor;
    const currentTargets = localTargets(action);
    const targets = !lastInput ? plan.flatMap(localTargets) : currentTargets;
    // Keep at most two frame references. Accessing image.png can synchronously
    // encode a full Retina capture, so defer replay until the step is resolved.
    const review = [];
    let current,
      confirming = false;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        current = await io.capture();
        const captureMs = Math.ceil(io.now() - current.at);
        if (io.replay) review.push(current);
        // Keyboard input requires a known click location before ignoring
        // distant animation. A wheel gesture has no stable-target exception.
        const focus = typing && reference.motion?.coverage && io.motion?.focus;
        const coordinates = focus && !targets.length ? [focus] : targets;
        const canDiscount = !typing || Boolean(focus);
        const diff = continuingNavigation
          ? { identityOnly: true, identity: viewChanged(before, current) }
          : compare(reference, current, coordinates, focusY, canDiscount);
        // A model review applies only to the first input on the reviewed image.
        const reviewed = io.reviewed && !lastInput && diff.overlay;
        let risk = guardReason(diff, currentTargets.length > 0, reviewed);
        // A stable click next to a scene cut needs two independent captures
        // against the original anchor. Never retry an unsafe target into a pass.
        const eligible = singleClick && (confirming || (attempt === 0 && distantChange(risk)));
        const outside = eligible ? regionOutside(reference, current, diff, args) : undefined;
        const needsConfirmation = outside !== undefined && !confirming;
        if (outside !== undefined) risk = undefined;
        else if (confirming) risk ??= 'target';
        if (!risk && !needsConfirmation) await io.prepare?.(action);
        const age = Math.ceil(io.now() - current.at);
        const reason = risk ?? (age >= 0 && age <= maxCheckAgeMs ? undefined : 'slow');
        checks.push({
          step: i + 1,
          frame: current.id,
          age,
          captureMs,
          limitMs: maxCheckAgeMs,
          ...diff,
          ...(reviewed && !reason && !needsConfirmation ? { reviewed: true } : {}),
          ...(outside !== undefined ? { regionOutside: outside, needsConfirmation } : {}),
          reason,
        });
        if (!reason && needsConfirmation) {
          confirming = true;
          continue;
        }
        if (!reason) break;
        // A slow ordinary check gets one retry, never an extra confirmation.
        if (reason === 'slow' && attempt === 0 && !needsConfirmation) continue;
        const { frame } = await waitForFrame(io, 'auto', current, pointer, current);
        const status = reason === 'slow' ? 'check_timeout' : lastInput ? 'partial' : 'stale';
        return result(status, frame);
      }
      // Intent and delivery receipts remain synchronous even with replay enabled.
      io.check();
      const event = { step: i + 1, op, frame: current.id };
      io.record({ ...event, state: 'sending' });
      const outcome = await io.send(action);
      io.record({ ...event, state: 'sent' });
      steps.push(op);
      io.motion?.dispatched(action);
      await io.receipt?.(outcome);
    } finally {
      for (const image of review) io.replay(image);
    }
    before = current;
    lastInput = action;
    observation = undefined;
    if (points(action).length) pointer = points(action).at(-1);
    if (op === 'open' || op === 'back') pointer = undefined;
    if (['click', 'doubleclick'].includes(op)) focusY = args[1];
    // The newly focused control after Tab or submission needs a fresh decision.
    if (
      ((op === 'press' && ['Tab', 'Shift+Tab', 'Enter'].includes(args[0])) || op === 'rightclick') &&
      plan.slice(i + 1).some((a) => !['screenshot', 'wait'].includes(a.op))
    ) {
      const fresh = await waitForFrame(io, 'auto', before);
      return result('partial', fresh.frame);
    }
  }
  observation ??= await waitForFrame(io, 'auto', before, pointer);
  const outcome = ['fixed', 'stable'].includes(observation.status) ? 'ok' : observation.status;
  return result(outcome, observation.frame);
}
