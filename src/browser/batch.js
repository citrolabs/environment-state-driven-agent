import { isInput, isNavigationKey } from './dsl.js';

export const navigationLimit = 2;

// Repeated wheel gestures share a scroll region and direction. Their
// distances can differ. Only these batches may yield intermediate views.
export function repeatsScroll(previous, action) {
  return (
    previous?.op === 'scroll' &&
    action.op === 'scroll' &&
    previous.args[0] === action.args[0] &&
    previous.args[1] === action.args[1] &&
    previous.args[2] === action.args[2]
  );
}

// Both the browser adapter and standalone executor accept full proposals.
// Only the executable prefix may influence target checks or reach a driver.
export function executablePrefix(plan) {
  let consecutive = 0;
  for (const [i, action] of plan.entries()) {
    if (!isInput(action)) continue;
    consecutive = isNavigationKey(action) ? consecutive + 1 : 0;
    if (consecutive > navigationLimit) return plan.slice(0, i);
  }
  return plan;
}

export async function dispatchBatch(plan, dispatch) {
  const batch = executablePrefix(plan);
  const result = await dispatch(batch);
  // A real interruption (e.g. a tab switch) always takes precedence.
  if (batch.length < plan.length && result.status === 'ok' && result.steps.length === batch.length)
    return { ...result, status: 'navigation_limit' };
  return result;
}

// Use the model's original coordinates. Private arguments already appear in
// the preceding proposal, so reference them by step instead of echoing them.
export function describeSteps(plan, start, end) {
  return (
    plan
      .slice(start, end)
      .map(({ op, args }, i) => {
        if (op === 'type' || op === 'open') return op + ' (step ' + (start + i + 1) + ')';
        return [op, ...args].join(' ');
      })
      .join(' || ') || 'none'
  );
}
