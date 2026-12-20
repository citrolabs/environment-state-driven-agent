import pngjs from 'pngjs';
import { downsample } from '../../browser/resample.js';
import { frame } from '../../browser/vision.js';
import { trusted } from '../../browser/motion.js';

// Replay-only alpha layer. It never replaces the native or marked model image.
export function heatPng({ heat, w: width, h: height }) {
  const data = Buffer.alloc(heat.length * 4);
  for (let p = 0; p < heat.length; p++) {
    const hot = heat[p] >= trusted;
    const i = p * 4;
    data[i] = hot ? 255 : 35;
    data[i + 1] = hot ? 144 : 139;
    data[i + 2] = hot ? 0 : 255;
    data[i + 3] = hot ? 145 : Math.round(heat[p] * 1.35);
  }
  return pngjs.PNG.sync.write({ width, height, data }, { filterType: 0, deflateLevel: 1 });
}

// Only these fixed categories and numeric dimensions may enter the journal.
export class ViewportError extends Error {
  constructor(reason, raw, device) {
    super('Invalid viewport: ' + reason);
    this.detail = { reason };
    if (raw && device) {
      this.detail.png = [raw.width, raw.height];
      this.detail.device = [device.clientWidth, device.clientHeight];
    }
  }
}

// Stored anchors already use CSS pixels. For a fresh capture, verify the
// device size independently before converting it to the mouse coordinate space.
export function decode(png, css, device = css) {
  const raw = pngjs.PNG.sync.read(png);
  if (!css) return { ...frame(raw), png };
  return cssFrame(raw, png, css, device);
}

function cssFrame(raw, png, css, device) {
  const width = Math.round(css.clientWidth),
    height = Math.round(css.clientHeight);
  if (
    css.scale !== 1 ||
    !(width > 0 && height > 0) ||
    raw.width !== Math.round(device.clientWidth) ||
    raw.height !== Math.round(device.clientHeight) ||
    Math.abs(raw.width * height - raw.height * width) > Math.max(width, height)
  )
    throw new ViewportError('viewport_mismatch', raw, device);
  const pixels = downsample(raw, width, height);
  // A watcher or a discarded preflight needs pixels only. Defer PNG encoding
  // until the frame actually leaves the worker or is requested for replay.
  let encoded = pixels === raw ? png : undefined;
  return {
    ...frame(pixels),
    get png() {
      return (encoded ??= pngjs.PNG.sync.write(pixels, { filterType: 0, deflateLevel: 1 }));
    },
  };
}

function checkMetrics(before, after) {
  for (const key of ['cssVisualViewport', 'visualViewport']) {
    const a = before[key],
      b = after[key];
    if (
      !a ||
      !b ||
      a.clientWidth !== b.clientWidth ||
      a.clientHeight !== b.clientHeight ||
      a.scale !== b.scale ||
      a.zoom !== b.zoom
    )
      throw new ViewportError('viewport_changed');
  }
}

// A non-overlay scrollbar is part of the native surface but excluded from
// both CDP visual viewports. Never squeeze the full image into the content
// width. Require an independent full-window measurement on both axes.
function matchesGutter(raw, css, device, full) {
  const { width, height, ratio } = full ?? {};
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    !Number.isFinite(ratio) ||
    ratio < 1 ||
    css.scale !== 1 ||
    device.scale !== 1
  )
    return false;
  const axis = (inner, content, native, pixels) =>
    content > 0 &&
    inner >= content &&
    inner - content <= 32 &&
    Math.round(content * ratio) === Math.round(native) &&
    Math.round(inner * ratio) === pixels;
  return (
    axis(width, css.clientWidth, device.clientWidth, raw.width) &&
    axis(height, css.clientHeight, device.clientHeight, raw.height)
  );
}

export async function captureViewport(page, checkActive = () => {}) {
  // A popup may become active while the GPU is copying the previous frame.
  // Even a read on the old page can bring it back in front of the popup.
  await checkActive();
  const before = await page.cdp('Page.getLayoutMetrics');
  // On Retina, requesting CSS-scale output can briefly shrink the visible
  // tab to one quadrant. Never pass a clip, scale, or viewport override here.
  await checkActive();
  const { data } = await page.cdp('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
    optimizeForSpeed: true,
  });
  await checkActive();
  const after = await page.cdp('Page.getLayoutMetrics');
  checkMetrics(before, after);
  const { cssVisualViewport: css, visualViewport: device } = after;
  const png = Buffer.from(data, 'base64');
  const raw = pngjs.PNG.sync.read(png);
  const dx = raw.width - Math.round(device.clientWidth);
  const dy = raw.height - Math.round(device.clientHeight);
  if (dx === 0 && dy === 0) return cssFrame(raw, png, css, device);
  if (dx < 0 || dy < 0 || css.scale !== 1) throw new ViewportError('viewport_mismatch', raw, device);

  // Only read browser geometry. No DOM, page text or script data is used
  // for decisions, and pages without a gutter need no additional calls.
  await checkActive();
  const full = await page.evaluate(() => ({
    width: globalThis.innerWidth,
    height: globalThis.innerHeight,
    ratio: globalThis.devicePixelRatio,
  }));
  await checkActive();
  checkMetrics(after, await page.cdp('Page.getLayoutMetrics'));
  if (!matchesGutter(raw, css, device, full)) throw new ViewportError('viewport_mismatch', raw, device);
  return cssFrame(
    raw,
    png,
    { ...css, clientWidth: full.width, clientHeight: full.height },
    { clientWidth: full.width * full.ratio, clientHeight: full.height * full.ratio },
  );
}

// ego lite may activate an inactive tab even for CDP cleanup.
export async function releaseViewport(task, page) {
  const tabs = await task.tabs().catch(() => []);
  if (!tabs.some((t) => t.active && t.openedBy === 'agent' && t.targetId === page.targetId)) return;
  await page.cdp('Page.stopScreencast').catch(() => {});
}
