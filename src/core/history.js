// Only accepted turns advance the window. Clearing references in batches
// keeps the request prefix stable and lets discarded images be collected.
const imageWindow = 25;
const batch = 15;

export function append(history, turn) {
  const next = [...history, turn];
  const start = next.length - imageWindow;
  if (start >= 0 && start % batch === 0) {
    for (let i = start; i < start + batch; i++) next[i] = { ...next[i], frames: [] };
  }
  return next;
}

export function addUsage(totals, usage) {
  if (!usage || !Number.isSafeInteger(usage.total)) return;
  totals.reported++;
  for (const field of ['input', 'output', 'total', 'cached', 'costNanoCny']) {
    if (Number.isSafeInteger(usage[field]) && usage[field] >= 0)
      totals[field] = (totals[field] ?? 0) + usage[field];
  }
  if (usage.cached != null && usage.input != null) totals.cacheInput = (totals.cacheInput ?? 0) + usage.input;
  if (usage.costNanoCny != null) totals.priced = (totals.priced ?? 0) + 1;
}
