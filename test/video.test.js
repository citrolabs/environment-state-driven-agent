import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execute } from '../src/browser/execute.js';
import { MotionDetector } from '../src/browser/motion.js';
import { frame, guardReason, watchFrame } from '../src/browser/vision.js';
import { parse } from '../src/browser/dsl.js';
import { image, robot } from './support.js';

// Moving strips surround a still background. A scene cut changes the whole
// background for the first time, leaving the controls on the right untouched.
function scene(tick, cut = false, patch) {
  const pixels = image(24);
  const rect = (x, y, w, h, value) => {
    for (let j = y; j < y + h; j++) {
      const start = (j * pixels.width + x) * 4;
      pixels.data.fill(value, start, start + w * 4);
    }
  };
  rect(20, 40, 160, 120, tick % 2 ? 220 : 70);
  rect(50, 60, 100, 80, cut ? 215 : 55);
  rect(250, 108, 60, 24, 150);
  if (patch) rect(...patch);
  return frame(pixels);
}

function video(frames, latency = 110) {
  const detector = new MotionDetector();
  let anchor;
  for (let i = 0; i <= 9; i++) anchor = detector.observe(scene(i), i * 250);
  const io = robot(frames, latency);
  // The worker receives frozen decision heat and a distinct mutable detector.
  io.motion = new MotionDetector(JSON.parse(JSON.stringify(detector.snapshot())));
  const capture = io.capture.bind(io);
  io.capture = async () => io.motion.observe(await capture(), 2400 + io.now());
  return { io, anchor, run: (dsl = 'click 280 120') => execute(io, parse(dsl, anchor), anchor) };
}

test('a cut inside a learned video does not cancel an ongoing inference', async () => {
  const { io, anchor } = video([scene(10, true), scene(11, true)]);
  assert.equal(anchor.heat[100 * 320 + 90], 0);
  const result = await watchFrame(io, anchor, () => io.now() >= 800);
  assert.equal(result.status, 'quiet');
  assert.deepEqual(result.frames, []);
});

test('a hard cut blocks the pixel-only check, but two stable reviews dispatch a single click', async () => {
  const { io, anchor, run } = video([scene(10, true), scene(11, true)]);
  const original = anchor.heat.slice();
  const sent = [];
  io.send = async () => sent.push(io.count);
  const result = await run();
  assert.equal(result.status, 'ok');
  assert.deepEqual(sent, [2]);
  assert.equal(result.checks.length, 2);
  assert.equal(guardReason(result.checks[0], true), 'overlay');
  assert.equal(result.checks[0].regionOutside, 0);
  assert.equal(result.checks[1].regionOutside, 0);
  assert.ok(result.checks[0].weighted >= 0.08);
  assert.ok(original.every((score, i) => score === anchor.heat[i]));
});

test('a new obstruction, changed button, or identity change between reviews blocks the click', async () => {
  for (const next of [
    scene(11, true, [250, 108, 60, 24, 240]),
    scene(11, true, [279, 119, 2, 2, 240]),
    scene(11, true, [195, 8, 100, 75, 255]),
    { ...scene(11, true), page: 'p2' },
  ]) {
    const { io, run } = video([scene(10, true), next]);
    const result = await run();
    assert.equal(result.status, 'stale');
    assert.equal(result.checks.length, 2);
    assert.deepEqual(io.inputs, []);
  }
});

test('the environment chooses the final frame after confirming a stable click beside a moving scene', async () => {
  const { io, run } = video([scene(10, true), scene(11, true)]);
  const result = await run('click 280 120');
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.steps, ['click']);
  assert.equal(result.checks.length, 2);
  assert.deepEqual(io.inputs, ['click']);
  assert.equal(result.changed, false, 'A remote cut is not progress after automatic settling');
  assert.equal(result.frames.length, 1);
  assert.equal(result.frames[0].id, io.count);
});

test('motion alone cannot reset the repeated-click notice or cause a second dispatch', async () => {
  for (const received of [false, true]) {
    const after = scene(12, true, received ? [250, 108, 60, 24, 240] : undefined);
    const { io, run } = video([scene(10, true), scene(11, true), after, after, after]);
    const result = await run();
    assert.equal(result.status, 'ok');
    assert.deepEqual(io.inputs, ['click']);
    assert.equal(result.changed, received);
    assert.equal(result.frames.length, 1);
    assert.equal(result.frames[0].data[(120 * 320 + 280) * 4], received ? 240 : 150);
  }
});

test('a video scene cut cannot reopen a terminal decision', async () => {
  for (const op of ['done', 'ask']) {
    const { io, run } = video([scene(10, true), scene(11, true)]);
    assert.equal((await run(op + ' yes')).status, op);
    assert.equal(io.count, 0);
    assert.deepEqual(io.inputs, []);
  }
});

test('single-click exception excludes the video, other inputs and compound plans', async () => {
  for (const dsl of [
    'click 90 100',
    'doubleclick 280 120',
    'click 280 120 || press Enter',
    'press Enter',
    'type hello',
  ]) {
    const { io, run } = video([scene(10, true), scene(11, true)]);
    const result = await run(dsl);
    assert.equal(result.status, 'stale', dsl);
    assert.deepEqual(io.inputs, []);
  }
});

test('a small price-sized change away from the button is still significant', async () => {
  // Only 0.42% of the exterior changes, but it is all in one small label.
  const label = [245, 20, 20, 12, 255];
  const { io, run } = video([scene(10, true, label), scene(11, true, label)]);
  assert.equal((await run()).status, 'stale');
  assert.deepEqual(io.inputs, []);
});

test('a slow cut review cannot turn into an ordinary click on a later frame', async () => {
  const { io, run } = video([scene(10, true), scene(11)]);
  const capture = io.capture;
  io.capture = async () => {
    const image = await capture();
    if (io.count === 1) await io.sleep(500);
    return image;
  };
  const result = await run();
  assert.equal(result.status, 'check_timeout');
  assert.deepEqual(io.inputs, []);
});

test('static foreground inside the learned panel is not a distant click target', async () => {
  // The left side cuts, but the right side and the whole target stay unchanged.
  const { io, run } = video([scene(9, false, [50, 60, 45, 80, 215])]);
  const result = await run('click 145 110');
  assert.equal(result.checks[0].near, 0);
  assert.equal(result.checks[0].dynamicTarget, false);
  assert.equal(result.status, 'stale');
  assert.deepEqual(io.inputs, []);
});

test('a new, shifted or fragmented region cannot explain away changes', async () => {
  for (const kind of ['cold', 'shift', 'split', 'off']) {
    const { io, anchor, run } = video([scene(10, true), scene(11, true)]);
    if (kind === 'cold') anchor.heat.fill(0);
    if (kind === 'off') delete anchor.heat;
    if (kind === 'shift' || kind === 'split') {
      for (let y = 40; y < 160; y++) {
        const x = kind === 'shift' ? 20 : 85;
        anchor.heat.fill(0, y * 320 + x, y * 320 + x + 25);
      }
    }
    const result = await run();
    assert.equal(result.status, 'stale', kind);
    assert.deepEqual(io.inputs, []);
  }
});
