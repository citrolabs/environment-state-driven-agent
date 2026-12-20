import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendInput } from '../src/environments/ego/input.js';
import { checkTab } from '../src/environments/ego/pages.js';
import { decode, captureViewport, releaseViewport } from '../src/environments/ego/capture.js';
import pngjs from 'pngjs';
import { image } from './support.js';
import { parse } from '../src/browser/dsl.js';

test('viewport pixels stay CSS-sized and absolute wheel position is set first', async () => {
  const input = image();
  const png = pngjs.PNG.sync.write(input);
  const frame = decode(png, { clientWidth: 320, clientHeight: 240, scale: 1 });
  assert.equal(frame.width, 320);
  assert.throws(() => decode(png, { clientWidth: 640, clientHeight: 480, scale: 1 }));
  const events = [];
  const mouse = new Proxy({}, { get: (_, name) => (x, y) => events.push([name, x, y]) });
  for (const action of parse('click 319 239 || scroll 5 100 up 500 || scroll 9 88 down 300', frame))
    await sendInput({ mouse }, action);
  assert.deepEqual(events, [
    ['click', 319, 239],
    ['move', 5, 100],
    ['wheel', 0, -500],
    ['move', 9, 88],
    ['wheel', 0, 300],
  ]);
});

test('never activate the wrong page or switch to a user tab', () => {
  const tab = { active: true, label: 'p1', targetId: 'a', openedBy: 'agent' };
  assert.throws(() => checkTab([{ ...tab, active: false }], tab));
  assert.throws(() => checkTab([{ ...tab, targetId: 'back' }], tab));
  assert.throws(() => checkTab([{ ...tab, openedBy: 'unknown' }], tab));
  assert.equal(checkTab([tab], tab), tab);
});

test('viewport cleanup cannot reactivate an opener after a delayed popup', async () => {
  const calls = [];
  const page = { targetId: 'a', cdp: async (name) => calls.push(name) };
  const task = { tabs: async () => [{ targetId: 'back', active: true, openedBy: 'agent' }] };
  await releaseViewport(task, page);
  assert.deepEqual(calls, []);
  task.tabs = async () => [{ targetId: 'a', active: true, openedBy: 'agent' }];
  await releaseViewport(task, page);
  assert.deepEqual(calls, ['Page.stopScreencast']);
});

// Deliberately expose only the raw CDP methods. An SDK CSS screenshot can
// briefly change what the user sees even when the page never gets a resize.
function surface(next = {}, first = {}) {
  const calls = [];
  let reads = 0;
  const css = { clientWidth: 2, clientHeight: 2, scale: 1 };
  const native = { clientWidth: 4, clientHeight: 4, scale: 1 };
  const data = Buffer.alloc(4 * 4 * 4, 255);
  data.fill(0, 0, 4);
  data.fill(0, 4 * 4, 5 * 4);
  data.fill(0, 15 * 4);
  const bytes = pngjs.PNG.sync.write({ width: 4, height: 4, data });
  const page = {
    async cdp(name, options) {
      calls.push([name, options]);
      if (name === 'Page.getLayoutMetrics')
        return { cssVisualViewport: css, visualViewport: native, ...first, ...(reads++ ? next : {}) };
      if (name === 'Page.captureScreenshot') return { data: bytes.toString('base64') };
      throw Error('Unexpected CDP method');
    },
  };
  return { calls, page };
}

test('native 2x surface is sampled locally, with no clip, scale or emulation', async () => {
  const { page, calls } = surface();
  const current = await captureViewport(page);
  assert.deepEqual(calls, [
    ['Page.getLayoutMetrics', undefined],
    [
      'Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false, optimizeForSpeed: true },
    ],
    ['Page.getLayoutMetrics', undefined],
  ]);
  assert.deepEqual([current.width, current.height], [2, 2]);
  assert.deepEqual([...current.data.filter((_, i) => i % 4 === 0)], [128, 255, 255, 191]);
  const replay = pngjs.PNG.sync.read(current.png);
  assert.deepEqual([replay.width, replay.height], [2, 2]);
  assert.deepEqual(replay.data, current.data);
});

test('discard a resized, zoomed, distorted or wrongly sized capture', async () => {
  const viewport = (clientWidth, clientHeight, scale = 1) => ({ clientWidth, clientHeight, scale });
  for (const { page } of [
    surface({ cssVisualViewport: viewport(4, 4) }),
    surface({ visualViewport: viewport(5, 4) }),
    surface({}, { visualViewport: viewport(6, 6) }),
    surface({}, { cssVisualViewport: viewport(2, 4) }),
    surface({}, { cssVisualViewport: viewport(2, 2, 1.5) }),
    surface({}, { visualViewport: undefined }),
  ])
    await assert.rejects(() => captureViewport(page), /Invalid/);
});

// A native screenshot includes the scrollbar gutter. Chromium may report
// only the area inside it in both visual viewport metrics.
function gutterPage({ x = 6, y = 0, ratio = 2, full = {}, change = false } = {}) {
  const width = 160,
    height = 96;
  const size = { clientWidth: width - x, clientHeight: height - y, scale: 1 };
  const device = { clientWidth: size.clientWidth * ratio, clientHeight: size.clientHeight * ratio, scale: 1 };
  const pixels = Buffer.alloc(width * height * ratio * ratio * 4, 255);
  for (let row = 0; row < height * ratio; row++) {
    const end = (row + 1) * width * ratio * 4;
    pixels.fill(0, end - 6 * ratio * 4, end);
  }
  const data = pngjs.PNG.sync.write({ width: width * ratio, height: height * ratio, data: pixels });
  const calls = [];
  return {
    calls,
    async cdp(method) {
      calls.push(method);
      if (method === 'Page.captureScreenshot') return { data: data.toString('base64') };
      assert.equal(method, 'Page.getLayoutMetrics');
      const changed = change && calls.includes('geometry');
      return { cssVisualViewport: changed ? { ...size, clientHeight: 91 } : size, visualViewport: device };
    },
    async evaluate() {
      calls.push('geometry');
      return { width, height, ratio, ...full };
    },
  };
}

test('preserve full CSS extent and the rightmost six pixels on both 1x and Retina screens', async () => {
  for (const options of [{}, { ratio: 1 }, { x: 0, y: 12 }, { x: 6, y: 6 }]) {
    const page = gutterPage(options);
    const frame = await captureViewport(page);
    assert.deepEqual([frame.width, frame.height], [160, 96]);
    assert.equal(frame.data[153 * 4], 255);
    assert.equal(frame.data[154 * 4], 0);
    assert.equal(frame.data[159 * 4], 0);
    assert.equal(page.calls.filter((c) => c === 'geometry').length, 1);
  }
});

test('reject unverified margins, inconsistent ratios, smaller PNGs and late resizes', async () => {
  for (const options of [
    { full: { width: 159 } },
    { full: { ratio: 1 } },
    { full: { height: 95 } },
    { x: -6 },
    { x: 40 },
    { change: true },
  ])
    await assert.rejects(captureViewport(gutterPage(options)), /Invalid viewport/);
});

test('do not read extra geometry from an opener after the active tab changed', async () => {
  for (const count of [3, 4]) {
    const page = gutterPage();
    await assert.rejects(
      captureViewport(page, () => {
        if (page.calls.length === count) throw Error('Tab switched');
      }),
      /Tab switched/,
    );
    assert.equal(page.calls.length, count);
  }
});

test('a popup mid-capture must stop the next CDP call on the opener', async () => {
  for (const index of [1, 2]) {
    const { page, calls } = surface();
    const checkActive = async () => {
      if (calls.length === index) throw Error('Tab switched');
    };
    await assert.rejects(captureViewport(page, checkActive), /Tab switched/);
    assert.equal(calls.length, index);
  }
});
