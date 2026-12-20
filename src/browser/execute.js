import { dispatchBatch, repeatsScroll } from './batch.js';
import { isNavigationKey, points } from './dsl.js';
import { regionOutside } from './motion-region.js';
import { changeRate, compare, distantChange, guardReason, viewChanged, waitForFrame } from './vision.js';

// This bounds a single preflight, independently of the inference watch interval.
const maxCheckAgeMs = 500;

// A wheel origin selects the scrollable area, not an individual control.
// Keep its real coordinates for dispatch, pointer tracking and subsequent sampling.
const localTargets = (action) => (action.op === 'scroll' ? [] : points(action));

// A repeated click can ignore a distant repaint only when even the raw
// pixels around the target stayed put. Motion discounting never applies here.
const unchangedTarget = (diff) =>
  !diff.identity && !diff.dynamicTarget && diff.near === 0 && diff.center === 0;

// A decision remains tied to the model's final image; intermediate photos
// only change what the next request will see. They never authorize clicks.
export function execute(io, plan, anchor, pointer, progress = { steps: [], checks: [] }) {
  return dispatchBatch(plan, (batch) => executeSteps(io, batch, anchor, pointer, progress));
}

async function executeSteps(io, plan, anchor, pointer, progress) {
  // The caller keeps the confirmed prefix even on a mid-batch tab switch.
  const { steps, checks } = progress;
  const point = plan.length === 1 && plan[0].op === 'click' ? plan[0].args : undefined;
  const repeatedClick = point && io.reviewPoint?.[0] === point[0] && io.reviewPoint[1] === point[1];
  const photos = [];
  let lastInput,
    before = anchor,
    focusY;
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
    const diff = latest && compare(anchor, latest, point ? [point] : []);
    // The replacement frame may have changed again during settlement.
    // Bind review to this observation only if the target survived both checks.
    const blocked = checks.at(-1);
    const reviewable =
      point &&
      status === 'stale' &&
      distantChange(blocked.reason) &&
      unchangedTarget(blocked) &&
      unchangedTarget(diff);
    const changed = Boolean(
      diff &&
      changeRate(diff) >= 0.01 &&
      (!lastInput || !point || regionOutside(anchor, latest, diff, point) === undefined),
    );
    return {
      status,
      steps,
      frames,
      message,
      checks,
      pointer,
      changed,
      ...(reviewable ? { reviewPoint: point } : {}),
    };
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

    // Reuse settled views already required between repeated scrolls. No
    // extra captures, pauses or preflight images enter the conversation.
    let reference = anchor;
    if (repeatsScroll(lastInput, action)) {
      const { frame, status } = await waitForFrame(io, 'auto', before, pointer);
      if (status !== 'stable') return result(status, frame);
      // Scrolling may replace all visible pixels, but it cannot grant
      // permission to continue the batch on another navigation entry.
      if (viewChanged(before, frame)) {
        checks.push({
          step: i + 1,
          frame: frame.id,
          age: Math.ceil(io.now() - frame.at),
          reason: 'identity',
        });
        return result('partial', frame);
      }
      reference = frame;
      if (photos.length < 2 && changeRate(compare(before, frame)) >= 0.01) {
        remember(frame);
        io.checkpoint?.(frame, pointer);
      }
    }
    const typing = ['type', 'press'].includes(op);
    // Navigation can redraw a view between keys. When that sequence ends,
    // check the next input against the model image, even if the redraw settled.
    const afterNavigationKey = isNavigationKey(lastInput);
    const continuingNavigation = afterNavigationKey && isNavigationKey(action);
    const chain =
      typing && !afterNavigationKey && ['click', 'doubleclick', 'type', 'press'].includes(lastInput?.op);
    if (chain) reference = before;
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
        const overlayReview = io.reviewed && !lastInput && diff.overlay;
        let risk = guardReason(diff, currentTargets.length > 0, overlayReview);
        const clickReview = repeatedClick && distantChange(risk) && unchangedTarget(diff);
        if (clickReview) risk = undefined;
        // A stable click next to a scene cut needs two independent captures
        // against the original anchor. Never retry an unsafe target into a pass.
        const eligible = point && (confirming || (attempt === 0 && distantChange(risk)));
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
          ...((overlayReview || clickReview) && !reason && !needsConfirmation ? { reviewed: true } : {}),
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
    if (points(action).length) pointer = points(action).at(-1);
    if (op === 'open' || op === 'back') pointer = undefined;
    if (['click', 'doubleclick'].includes(op)) focusY = args[1];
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
