import test from 'node:test';
import assert from 'node:assert/strict';
import { MotionDetector } from '../src/browser/motion.js';
import { compare, frame, guardReason, waitForFrame, watchFrame } from '../src/browser/vision.js';
import { execute } from '../src/browser/execute.js';
import { parse } from '../src/browser/dsl.js';
import { image, robot } from './support.js';

// Synthetic moving panels have deterministic edges, including at 1x.
function panel(value, width = 192, height = 240, rect) {
  const base = image(20);
  for (let y = 0; y < height; y++) base.data.fill(value, y * 1280, y * 1280 + width * 4);
  if (rect) {
    const [x, y, w, h] = rect;
    for (let row = y; row < y + h; row++) base.data.fill(255, row * 1280 + 4 * x, row * 1280 + 4 * (x + w));
  }
  return frame(base);
}
function train(make = panel) {
  const motion = new MotionDetector();
  let anchor;
  for (let i = 0; i <= 10; i++) anchor = motion.observe(make(i % 2 ? 180 : 60), i * 250);
  return { motion, anchor };
}
function movingRobot(motion, frames) {
  const io = robot(frames);
  io.motion = motion;
  const capture = io.capture.bind(io);
  io.capture = async () => motion.observe(await capture(), 2750 + io.now());
  return io;
}

test('video is learned and decays by elapsed time, a static foreground stays unmarked', () => {
  const { motion, anchor } = train();
  assert.equal(anchor.motion.mode, 'dynamic');
  assert.ok(anchor.heat[0] >= 80);
  assert.equal(anchor.heat[319], 0);
  const other = motion.observe(panel(180), 2750);
  const d = compare(anchor, other);
  assert.equal(d.global, 0.6);
  assert.equal(d.weighted, 0);
  assert.equal(guardReason(d), undefined);
  assert.equal(motion.observe(panel(180), 11000).motion.mode, 'normal');
});

test('three independent transitions teach a carousel but one fade does not', () => {
  const motion = new MotionDetector();
  const show = (v, t) => motion.observe(panel(v, 80, 80), t);
  show(20, 0);
  for (let i = 1; i <= 6; i++) assert.equal(show(20 + i * 30, i * 100).motion.mode, 'normal');
  show(200, 1500);
  assert.equal(show(90, 3000).motion.mode, 'normal');
  show(90, 3900);
  const ad = show(200, 6000);
  assert.equal(ad.motion.mode, 'dynamic');
  assert.ok(ad.heat[22 * 320 + 22] >= 80);
  assert.equal(ad.heat[220 * 320 + 22], 0);
  assert.equal(motion.observe(panel(200, 80, 80), 30000).motion.mode, 'normal');
});

test('settling after a restored preflight cannot overwrite the replay heat map', () => {
  const { motion, anchor } = train();
  const resumed = new MotionDetector(motion.snapshot());
  const check = resumed.observe(panel(180), 2750);
  const hot = check.heat[0];
  assert.ok(hot >= 80);
  const original = compare(anchor, check, [[40, 40]]);
  resumed.observe(panel(180), 3000);
  const settled = resumed.observe(panel(180), 3250);
  assert.equal(settled.heat[0], 0);
  assert.equal(check.heat[0], hot);
  assert.deepEqual(compare(anchor, check, [[40, 40]]), original);
});

test('serialized state continues learning, but scroll, navigation and a new page reset it', () => {
  const { motion } = train();
  const saved = JSON.parse(JSON.stringify(motion.snapshot()));
  for (const op of ['scroll', 'open', 'back']) {
    const live = new MotionDetector(saved);
    const loaded = live.observe(panel(180), 2750);
    assert.equal(loaded.motion.mode, 'dynamic');
    live.dispatched({ op });
    assert.equal(live.observe(panel(60), 3000).motion.mode, 'normal');
  }
  for (const change of [{ page: 'new' }, { nav: 42 }, { width: 319 }]) {
    const live = new MotionDetector(saved);
    assert.equal(live.observe({ ...panel(180), ...change }, 2750).motion.mode, 'normal');
  }
  const clicks = new MotionDetector();
  for (let i = 0; i < 12; i++) {
    clicks.dispatched({ op: 'click', args: [20, 20] });
    assert.equal(clicks.observe(panel(i % 2 ? 180 : 60), i * 250).motion.mode, 'normal');
  }
});

test('only shared motion is discounted globally and point targets use raw pixels', async () => {
  const { motion, anchor } = train();
  const other = motion.observe(panel(180), 2750);
  assert.equal(guardReason(compare(panel(60), other)), 'global');
  assert.equal(guardReason(compare(anchor, other, [[40, 40]])), 'target');
  assert.equal(guardReason(compare(anchor, { ...other, page: 'elsewhere' })), 'identity');
  const overlay = motion.observe(panel(60, 192, 240, [200, 40, 100, 100]), 3000);
  assert.equal(guardReason(compare(anchor, overlay)), 'global');
  for (const [cmd, expected] of [
    ['click 270 180', 'ok'],
    ['click 80 80', 'stale'],
  ]) {
    const state = train();
    const io = movingRobot(state.motion, [panel(180), panel(60)]);
    const result = await execute(io, parse(cmd, state.anchor), state.anchor);
    assert.equal(result.status, expected);
    assert.equal(io.inputs.length, expected === 'ok' ? 1 : 0);
  }
});

test('a quiet watch learns a carousel for later decisions without cancelling the model', async () => {
  const motion = new MotionDetector();
  const slide = (value) => panel(value, 80, 120);
  const anchor = motion.observe(slide(60), 2750);
  // Each slide stays still long enough to separate three independent changes.
  const frames = [180, 60, 180].flatMap((value) => Array(4).fill(slide(value)));
  const io = movingRobot(motion, frames);
  io.invalidate = () => assert.fail('A pixel change cancelled the protected request');
  const watched = await watchFrame(io, anchor, () => io.now() >= 2865);
  assert.equal(watched.status, 'quiet');
  assert.equal(watched.samples, 11);
  assert.equal(io.count, watched.samples);
  assert.deepEqual(watched.frames, []);

  // Carry the learned region across the worker boundary without granting
  // retroactive trust to the decision that started before the animation.
  const restored = new MotionDetector(JSON.parse(JSON.stringify(motion.snapshot())));
  const next = restored.observe(slide(180), 5750);
  assert.equal(next.motion.coverage, 0.125);
  assert.equal(compare(anchor, next).weighted, 0.125);
  assert.equal(compare(next, restored.observe(slide(60), 6000)).weighted, 0);
});

test('with motion learning off, a view change still invalidates the request', async () => {
  const io = robot([image(255), { ...image(), page: 'new' }]);
  const watched = await watchFrame(io, image(), () => io.now() >= 800);
  assert.equal(watched.samples, 2);
  assert.equal(watched.status, 'stale');
  assert.equal(watched.checks[0].reason, 'identity');
});

test('local motion does not cancel inference, delay ordinary settling or end idle early', async () => {
  for (const mode of ['watch', 'auto', 'idle']) {
    const { motion, anchor } = train();
    const io = movingRobot(motion, [panel(180), panel(60)]);
    if (mode === 'watch') {
      const result = await watchFrame(io, anchor, () => io.count === 4);
      assert.equal(result.status, 'quiet');
      assert.equal(result.frames.length, 0);
    } else {
      const result = await waitForFrame(io, mode, anchor);
      assert.equal(result.status, mode === 'idle' ? 'unchanged' : 'stable');
      assert.equal(io.now(), mode === 'idle' ? 500 : 300);
    }
  }
});

test('full-screen motion returns one fresh frame but cannot authorize a blind click', async () => {
  const { motion, anchor } = train(image);
  assert.equal(anchor.motion.mode, 'continuous');
  const io = movingRobot(motion, [image(180), image(60)]);
  const fresh = await waitForFrame(io, 'auto', anchor);
  assert.equal(fresh.frame.id, 1);
  assert.equal(io.count, 1);
  const blocked = movingRobot(motion, [image(180), image(60)]);
  const result = await execute(blocked, parse('click 22 30', anchor), anchor);
  assert.equal(result.status, 'stale');
  assert.deepEqual(blocked.inputs, []);
});

test('idle sees new changes while past motion alone cannot invalidate identical pixels', async () => {
  const { motion, anchor } = train();
  const trigger = panel(180, 192, 240, [241, 60, 28, 26]);
  const io = movingRobot(motion, [trigger]);
  const observed = await waitForFrame(io, 'idle', anchor, [254, 73]);
  assert.equal(observed.status, 'stable');
  const full = train(image);
  const frozen = movingRobot(full.motion, [image(60)]);
  assert.equal((await execute(frozen, parse('click 80 80', full.anchor), full.anchor)).status, 'ok');
  assert.deepEqual(frozen.inputs, ['click']);
});

test('a cold automatic observation stops waiting on repeated motion, never on one repaint', async () => {
  const motion = new MotionDetector();
  const cold = movingRobot(motion, [panel(50), panel(180)]);
  const result = await waitForFrame(cold, 'auto');
  assert.equal(result.status, 'moving');
  assert.equal(cold.now(), 500);
  const single = movingRobot(new MotionDetector(), [image(50), image(180), image(180), image(180)]);
  assert.equal((await waitForFrame(single, 'auto')).status, 'stable');
  assert.equal(single.now(), 400);
});

test('a new static panel inside previously continuous video regains its checks', () => {
  const { motion, anchor } = train();
  // The right side of the clip continues playing while a modal covers its left.
  let panelWithDialog;
  for (let i = 0; i <= 4; i++)
    panelWithDialog = motion.observe(panel(i % 2 ? 180 : 60, 192, 240, [8, 8, 120, 120]), 2750 + 250 * i);
  const d = compare(anchor, panelWithDialog);
  assert.equal(panelWithDialog.heat[60 * 320 + 60] < 80, true);
  assert.ok(panelWithDialog.heat[60 * 320 + 160] >= 80);
  assert.equal(guardReason(d), 'global');
});

test('the same motion evidence applies to every input regardless of earlier clicks or keys', async () => {
  const { motion, anchor } = train();
  for (const cmd of ['type search', 'press Escape', 'click 260 120', 'scroll 260 120 up 60']) {
    for (const previous of [null, { op: 'click', args: [260, 120] }, { op: 'press', args: ['Tab'] }]) {
      const restored = new MotionDetector(motion.snapshot());
      if (previous) restored.dispatched(previous);
      const io = movingRobot(restored, [panel(180)]);
      const result = await execute(io, parse(cmd, anchor), anchor);
      assert.equal(result.checks[0].global, 0.6);
      assert.equal(result.checks[0].weighted, 0);
      assert.equal(io.inputs.length, 1);
    }
  }
});

test('keyboard input keeps the raw guard in full motion', async () => {
  for (const cmd of ['press Enter', 'type test']) {
    const { motion, anchor } = train(image);
    const io = movingRobot(motion, [image(180), image(60)]);
    const result = await execute(io, parse(cmd, anchor), anchor);
    assert.equal(result.status, 'stale', cmd);
    assert.equal(result.checks[0].global, 1);
    assert.equal(result.checks[0].weighted, undefined);
    assert.deepEqual(io.inputs, []);
  }
});

test('stopped clocks and a gap beyond the learning window forget the whole map', () => {
  for (const t of [800, 26000]) {
    const { motion } = train();
    const next = motion.observe(panel(180), t);
    assert.equal(next.motion.mode, 'normal');
    assert.equal(next.heat.some(Boolean), false);
  }
});
