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
  rect(20, 40, 180, 140, tick % 2 ? 220 : 70);
  rect(30, 50, 160, 116, cut ? 215 : 55);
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

test('a large cut cannot authorize any action through motion shape or additional samples', async () => {
  for (const cmd of [
    'click 280 120',
    'press Enter',
    'drag 280 120 270 100',
    'click 280 120 || type content',
  ]) {
    const { io, anchor, run } = video([scene(10, true), scene(11, true)]);
    const original = anchor.heat.slice();
    const result = await run(cmd);
    assert.equal(result.status, 'stale', cmd);
    assert.equal(result.checks.length, 1);
    assert.equal(guardReason(result.checks[0]), 'global');
    assert.deepEqual(io.inputs, []);
    assert.deepEqual(anchor.heat, original);
    assert.equal(result.frames.at(-1).id, io.count);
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

test('the same interruption rule covers controls, keys and compound plans', async () => {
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

test('a small isolated change away from the target passes even on a moving page', async () => {
  const { io, run } = video([scene(10, false, [245, 20, 20, 12, 255])]);
  assert.equal((await run()).status, 'ok');
  assert.deepEqual(io.inputs, ['click']);
});

test('a stable point passes independently of its position inside a moving panel', async () => {
  const { io, run } = video([scene(9, false, [50, 60, 45, 80, 215])]);
  const result = await run('click 145 110');
  assert.equal(result.checks[0].near, 0);
  assert.equal(result.status, 'ok');
  assert.deepEqual(io.inputs, ['click']);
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
