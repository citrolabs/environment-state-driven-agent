import { differs, trusted } from './motion.js';
import { regionOutside } from './motion-region.js';

// Keep the original RGBA pixels for hit regions. Only the global scan is subsampled.
export function frame({ width, height, data }) {
  const w = Math.min(width, 320),
    h = Math.max(1, Math.round((height * w) / width));
  const grid = new Uint8Array(w * h * 3);
  let j = 0;
  for (let y = 0; y < h; y++) {
    const row = Math.floor(((y + 0.5) * height) / h) * width;
    for (let x = 0; x < w; x++) {
      const i = 4 * (row + Math.floor(((x + 0.5) * width) / w));
      grid[j++] = data[i];
      grid[j++] = data[i + 1];
      grid[j++] = data[i + 2];
    }
  }
  return { width, height, w, h, data, grid };
}

function dynamicAt(a, b, x, y) {
  const p = Math.floor((y * a.h) / a.height) * a.w + Math.floor((x * a.w) / a.width);
  return a.heat[p] >= trusted && b.heat[p] >= trusted;
}

function local(a, b, [x, y], radius, stableOnly = false) {
  const x0 = Math.max(0, x - radius),
    x1 = Math.min(a.width, x + radius);
  const y0 = Math.max(0, y - radius),
    y1 = Math.min(a.height, y + radius);
  let n = 0;
  for (let j = y0; j < y1; j++)
    for (let i = x0; i < x1; i++) {
      if (stableOnly && dynamicAt(a, b, i, j)) continue;
      n += differs(a.data, b.data, (j * a.width + i) * 4);
    }
  return n / ((x1 - x0) * (y1 - y0));
}

export function viewChanged(a, b) {
  return (
    a.width !== b.width ||
    a.height !== b.height ||
    a.page !== b.page ||
    (a.nav !== undefined && b.nav !== undefined && a.nav !== b.nav)
  );
}

export function compare(a, b, targets = [], focusY, useMotion = true) {
  if (viewChanged(a, b)) {
    return { identity: true, global: 1, near: 1, center: 1 };
  }
  const counts = new Uint32Array(48),
    changes = new Uint32Array(48),
    outside = new Uint32Array(48);
  // Only pre-existing motion can be discounted. Preserve the raw change
  // fraction and all full-resolution local checks, even over a hot region.
  const weighted = useMotion && a.heat && b.heat;
  let total = 0,
    visible = 0,
    discounted = 0;
  for (let y = 0; y < a.h; y++) {
    const row = 8 * Math.floor((y * 6) / a.h);
    const inLine = focusY !== undefined && Math.abs(((y + 0.5) * a.height) / a.h - focusY) <= 40;
    for (let x = 0; x < a.w; x++) {
      const tile = row + Math.floor((x * 8) / a.w);
      counts[tile]++;
      const p = y * a.w + x;
      const dynamic = weighted && a.heat[p] >= trusted && b.heat[p] >= trusted;
      if (dynamic) discounted++;
      if (differs(a.grid, b.grid, 3 * p)) {
        total++;
        if (dynamic) continue;
        visible++;
        changes[tile]++;
        if (!inLine) outside[tile]++;
      }
    }
  }
  // Detect compact overlays outside the expected editable line.
  const hot = (i) => counts[i] > 0 && outside[i] >= counts[i] * 0.1;
  const overlay = outside.some(
    (_, i) => i < 40 && i % 8 !== 7 && hot(i) && hot(i + 1) && hot(i + 8) && hot(i + 9),
  );
  return {
    global: total / (a.w * a.h),
    ...(weighted
      ? {
          weighted: visible / Math.max(1, a.w * a.h - discounted),
          coverage: discounted / (a.w * a.h),
          // Identical pixels can recur by chance inside a video. A target that
          // is itself learned motion cannot serve as a stable visual reference.
          dynamicTarget: targets.some(([x, y]) => dynamicAt(a, b, x, y)),
        }
      : {}),
    tiles: changes.filter((v, i) => v / counts[i] >= 0.03).length,
    overlay,
    near: Math.max(0, ...targets.map((p) => local(a, b, p, 48))),
    center: Math.max(0, ...targets.map((p) => local(a, b, p, 12))),
  };
}
export const changeRate = (diff) => diff.weighted ?? diff.global;

// Share the same bounded diagnostics between the terminal and offline replay.
// Browser exceptions can contain page text and must never be interpolated.
export function captureMessage({ reason, png, device }) {
  const pair = (size) => Array.isArray(size) && size.length === 2 && size.every(Number.isFinite);
  if (reason === 'viewport_mismatch' && pair(png) && pair(device))
    return 'Screenshot ' + png.join('×') + ' does not match viewport ' + device.join('×');
  if (reason === 'viewport_changed') return 'The viewport changed during capture';
  return 'Could not capture the viewport';
}

// Idle uses the last model view as its baseline. A change that occurred
// during inference can satisfy it immediately once the new view settles.
export async function waitForFrame(io, mode, base, target, first) {
  const idle = mode === 'idle';
  const monitoring = mode === 'watch';
  const start = io.now();
  // Idle sends no input, so the first capture needs no post-action delay.
  // Consecutive unchanged turns back off from 500 ms to 1 s and then 2 s.
  const budget = idle ? Math.min(2000, 500 * 2 ** (io.idleStreak ?? 0)) : 1500;
  const end = start + budget;
  let prev = first,
    changed = !idle,
    steady = 0;
  do {
    const immediate = idle || base?.motion?.mode === 'continuous';
    const next = prev ? prev.at + 100 : start + (immediate ? 0 : 100);
    await io.sleep(Math.max(0, Math.min(next, end) - io.now()));
    io.check();
    if (prev && io.now() >= end) break;
    const cur = await io.capture();
    if (base && (base.width !== cur.width || base.height !== cur.height || base.page !== cur.page)) {
      return { frame: cur, status: 'resized' };
    }
    if (!changed) {
      const d = compare(base, cur, target ? [target] : []);
      const near = d.coverage && target ? local(base, cur, target, 48, true) : d.near;
      changed = changeRate(d) >= 0.01 || near >= 0.08;
    } else if (!idle && cur.motion?.mode === 'continuous') {
      // This is a fresh post-action observation, not proof of success.
      return { frame: cur, status: 'stable' };
    } else if (prev) {
      const diff = compare(prev, cur);
      // The trigger is already a post-change sample. Only this path can
      // finish on its first stable pair. Other modes still need two pairs.
      const stable =
        (changeRate(diff) < 0.01 && (!monitoring || !majorChange(diff))) ||
        (!idle && regionOutside(prev, cur, diff) !== undefined);
      steady = stable ? steady + 1 : 0;
      if (
        mode === 'auto' &&
        !stable &&
        cur.repeating &&
        cur.motion.coverage < 0.08 &&
        io.now() - start >= 500
      )
        return { frame: cur, status: 'moving' };
    }
    prev = cur;
    if (steady === (monitoring ? 1 : 2)) return { frame: cur, status: 'stable' };
  } while (io.now() < end);
  return { frame: prev, status: changed ? 'moving' : 'unchanged' };
}

// Even a small overlay can interrupt settling after an identity change.
export function majorChange(d) {
  return Boolean(d.identity || d.overlay || changeRate(d) >= 0.08 || d.tiles >= 24);
}

export const distantChange = (reason) => ['global', 'overlay', 'distributed'].includes(reason);

export function guardReason(d, targeted = false, reviewed = false) {
  if (d.identity) return 'identity';
  if (d.identityOnly) return;
  // Local failures take precedence even when a larger repaint also occurred.
  if (d.dynamicTarget || d.center >= 0.12 || d.near >= 0.08) return 'target';
  if (d.overlay && !reviewed) return 'overlay';
  if (changeRate(d) >= 0.08) return 'global';
  const distant = targeted && d.near === 0 && d.center === 0 && changeRate(d) < 0.04 && d.tiles < 24;
  if (d.tiles >= 16 && !distant) return 'distributed';
}

// Cancelling inference ends the sampling loop, but must not cancel settlement.
// The task deadline and page ownership checks still apply to every capture.
export async function settleWatch(io, trigger) {
  io.invalidate?.();
  const start = io.now();
  // A popup has no reference on the new page. Never compare it with the opener.
  const observed = trigger
    ? await waitForFrame(io, 'watch', undefined, undefined, trigger)
    : await waitForFrame(io, 'auto');
  return {
    frames: [observed.frame],
    settleStatus: observed.status,
    settleMs: Math.round(io.now() - start),
  };
}

// Only the replacement frame leaves the worker, never the monitoring samples.
export async function watchFrame(io, anchor, ended) {
  let samples = 0;
  let next = io.now() + 250;
  while (!ended()) {
    io.check();
    if (io.now() < next) {
      await io.sleep(Math.min(25, next - io.now()));
      continue;
    }
    next = io.now() + 250;
    // Pixels alone cannot tell us whether the unknown target moved. Capture
    // for identity and motion learning, then review the actual plan at dispatch.
    const current = await io.capture();
    samples++;
    if (viewChanged(anchor, current)) {
      return {
        status: 'stale',
        samples,
        checks: [{ ...compare(anchor, current), reason: 'identity' }],
        ...(await settleWatch(io, current)),
      };
    }
  }
  return { status: 'quiet', samples, frames: [] };
}
