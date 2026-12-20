// Keep diagnostic codes independent of page titles, URLs and target IDs.
export const pageFailures = {
  user_tab: 'The active tab is not owned by the agent',
  existing_tab: 'Another existing tab became active',
  invalid_tab: 'Cannot verify the active tab',
  multiple_new: 'Multiple new tabs appeared',
  changed_tab: 'The new tab changed or closed during activation',
  activation_failed: 'Could not activate the new tab',
  activation_timeout: 'Tab activation timed out',
};

export class PageUncertain extends Error {
  code = 'PAGE_UNCERTAIN';
  constructor(reason = 'invalid_tab') {
    super(pageFailures[reason] + '. Input stopped. Check the active tab.');
    this.reason = reason;
  }
}

function activeTab(tabs) {
  const active = tabs.filter((t) => t.active);
  if (active.length > 1) throw new PageUncertain();
  if (active.length && active[0].openedBy !== 'agent') throw new PageUncertain('user_tab');
  return active[0];
}

export function samePage(tab, expected) {
  return tab.label === expected.label && tab.targetId === expected.targetId;
}

// Refuse conflicting labels or target IDs even if one entry looks correct.
export function sourceTab(tabs, source) {
  if (!source?.label || !source.targetId) return;
  const matches = tabs.filter((t) => t.label === source.label || t.targetId === source.targetId);
  const [tab] = matches;
  if (matches.length === 1 && tab.openedBy === 'agent' && samePage(tab, source)) return tab;
}

export function checkTab(tabs, expected) {
  const active = activeTab(tabs);
  if (
    !active?.label ||
    !active.targetId ||
    active.label !== expected.label ||
    (expected.targetId && expected.targetId !== active.targetId)
  )
    throw new PageUncertain();
  return active;
}

// A receipt can precede tab registration. Only the live task-space list
// decides which Agent tab is new, regardless of opener, action type or age.
export async function followPage(tabs, expected, known, io = {}) {
  const now = io.now ?? (() => performance.now());
  // A return has already sent its activation. Only wait for confirmation.
  let candidate = io.returning,
    deadline;
  for (;;) {
    const active = activeTab(tabs);
    const added = tabs.filter((t) => t.openedBy === 'agent' && !known.includes(t.label));
    // Until the first replacement frame is ready, another new tab belongs
    // to the same unresolved transition. Do not even bring it to the front.
    if (added.length > 1 || ((io.switching || io.returning) && added.length))
      throw new PageUncertain('multiple_new');
    const fresh = io.returning ? sourceTab(tabs, io.returning) : added[0];
    if (fresh && (!fresh.label || !fresh.targetId || fresh.targetId === expected.targetId))
      throw new PageUncertain();
    if (active && active !== fresh && !samePage(active, expected)) throw new PageUncertain('existing_tab');
    if (candidate && (!fresh || !samePage(fresh, candidate))) throw new PageUncertain('changed_tab');
    if (active && !fresh && !io.popups?.length) return active;

    // Do not let a late model response race activation. The ordinary path
    // above incurs no delay and performs no extra browser calls.
    if (deadline === undefined) {
      io.invalidate?.();
      deadline = now() + 2000;
    }
    if (fresh?.active) return fresh;
    const remaining = deadline - now();
    if (remaining <= 0) throw new PageUncertain('activation_timeout');
    if (fresh && !candidate) {
      candidate = { label: fresh.label, targetId: fresh.targetId };
      try {
        await fresh.page.cdp('Page.bringToFront');
      } catch (error) {
        if (error?.error_code === 'EGO_TASK_SPACE_USER_CONTROL') throw error;
        throw new PageUncertain('activation_failed');
      }
      // Re-read the list immediately. A successful CDP call alone does not
      // authorize a screenshot, and the candidate must not change mid-flight.
      tabs = await io.refresh(0);
    } else {
      tabs = await io.refresh(Math.min(100, remaining));
    }
  }
}
