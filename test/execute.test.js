import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/browser/dsl.js';
import { execute } from '../src/browser/execute.js';
import { frame } from '../src/browser/vision.js';
import { image, robot } from './support.js';
const a = image(),
  other = image(255);
const run = (io, s) => execute(io, parse(s, a), a);

test('the editor receives only the draft and the environment supplies the final frame', async () => {
  const io = robot([a]);
  const sent = [];
  io.send = async (action) => sent.push(action);
  const result = await run(io, 'type\nThe first paragraph has \\|| symbols.\n\nSecond paragraph.');
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.steps, ['type']);
  assert.deepEqual(sent, [
    { op: 'type', args: ['The first paragraph has || symbols.\n\nSecond paragraph.'] },
  ]);
  assert.equal(io.now(), 300);
  assert.equal(result.frames.length, 1);
});

test('the environment reuses up to two settled scroll frames and always sends the final frame last', async () => {
  const io = robot([a]);
  let y = 0;
  io.send = async () => {
    y += 45;
  };
  io.capture = async () => ({ ...image(y), id: ++io.count, at: io.now() });
  const checkpoints = [];
  io.checkpoint = (f, p) => checkpoints.push([f.id, p]);
  const result = await run(io, Array(4).fill('scroll 70 20 down 400').join(' || '));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.steps, Array(4).fill('scroll'));
  assert.deepEqual(
    result.frames.map((f) => f.id),
    [4, 8, 16],
  );
  assert.deepEqual(checkpoints, [
    [4, [70, 20]],
    [8, [70, 20]],
  ]);
  assert.equal(io.now(), 1200);
  const unchanged = robot([a]);
  assert.equal((await run(unchanged, 'scroll 70 20 down 400 || scroll 70 20 down 400')).frames.length, 1);
});

test('a redirect while a scroll settles stops the next scroll even when the new page looks identical', async () => {
  const original = { ...a, nav: 1 };
  const next = { ...a, nav: 2 };
  const io = robot([original, ...Array(10).fill(next)]);
  io.checkpoint = () => assert.fail('A redirect cannot supply a scroll checkpoint.');
  const result = await execute(io, parse('scroll 70 20 down 400 || scroll 70 20 down 200', a), original);
  assert.deepEqual(io.inputs, ['scroll']);
  assert.equal(result.status, 'partial');
  assert.equal(result.frames.length, 1);
  assert.equal(result.frames[0].nav, 2);
  assert.equal(result.checks.at(-1).reason, 'identity');
});

test('ordinary actions share one automatic final capture without exposing preflight images', async () => {
  const io = robot([a]);
  io.checkpoint = () => assert.fail('Unexpected checkpoint');
  const result = await run(io, 'click 5 5 || hover 6 6');
  assert.deepEqual(io.inputs, ['click', 'hover']);
  assert.equal(result.frames.length, 1);
  assert.equal(result.frames[0].id, io.count);
  assert.deepEqual(result.frames[0].pointer, [6, 6]);
});

test('stale target or changed page never reaches input', async () => {
  for (const io of [robot([image(0, [10, 10, 20, 20])]), robot([other]), robot([{ ...a, page: 2 }])]) {
    const result = await run(io, 'click 18 18 || press Enter');
    assert.equal(result.status, 'stale');
    assert.deepEqual(io.inputs, []);
    assert.equal(result.frames.length, 1);
  }
});

test('stable frames pass at Feishu latencies and at the 500 ms boundary', async () => {
  for (const ms of [254, 252, 264, 258, 263, 253, 500]) {
    const io = robot([a], ms);
    const result = await run(io, 'click 122 116');
    assert.deepEqual(io.inputs, ['click']);
    assert.equal(result.checks.length, 1);
    assert.equal(result.checks[0].age, ms);
    assert.equal(result.checks[0].limitMs, 500);
  }
});

test('a slow frame gets one retry, with the original target and preparation time checked', async () => {
  for (const changed of [false, true]) {
    const io = robot([a, changed ? image(0, [10, 10, 20, 20]) : a], 260);
    io.prepare = () => io.sleep(io.count === 1 ? 241 : 0);
    const res = await run(io, 'click 18 18');
    assert.deepEqual(
      res.checks.map((c) => c.reason),
      ['slow', changed ? 'target' : undefined],
    );
    assert.deepEqual(io.inputs, changed ? [] : ['click']);
    assert.equal(res.status, changed ? 'stale' : 'ok');
  }
});

test('a double timeout blocks the tail and keeps only the confirmed prefix', async () => {
  for (const prefix of [false, true]) {
    const io = robot([a]);
    io.prepare = () => io.sleep(prefix && io.count === 1 ? 0 : 501);
    const res = await run(io, (prefix ? 'click 20 20 || ' : '') + 'type hello || press Enter');
    assert.equal(res.status, 'check_timeout');
    assert.deepEqual(res.steps, prefix ? ['click'] : []);
    assert.deepEqual(io.inputs, res.steps);
    assert.deepEqual(
      res.checks.slice(res.steps.length).map((c) => c.reason),
      ['slow', 'slow'],
    );
    assert.equal(res.frames.length, 1);
  }
});

test('both preflight frames are saved only after the input receipt, even with slow replay I/O', async () => {
  const io = robot([a]);
  io.prepare = () => io.sleep(io.count === 1 ? 501 : 260);
  const saved = [];
  io.replay = (frame) => {
    saved.push([frame.id, io.events.at(-1)?.state]);
    io.sleep(600);
  };
  const res = await run(io, 'click 122 116');
  assert.deepEqual(saved, [
    [1, 'sent'],
    [2, 'sent'],
  ]);
  assert.deepEqual(
    res.checks.map((c) => c.age),
    [501, 260],
  );
  assert.deepEqual(io.inputs, ['click']);
});

test('blocked and interrupted steps retain their review images', async () => {
  for (const mode of ['changed', 'interrupted', 'timeout']) {
    const io = robot([mode === 'changed' ? other : a], mode === 'timeout' ? 501 : 0);
    const saved = [];
    io.replay = (frame) => saved.push(frame.id);
    if (mode === 'interrupted') {
      io.receipt = () => {
        throw Error('popup');
      };
      await assert.rejects(run(io, 'click 22 33'), /popup/);
    } else {
      await run(io, 'click 22 33');
      assert.deepEqual(io.inputs, []);
    }
    assert.deepEqual(saved, mode === 'timeout' ? [1, 2] : [1]);
  }
});

test('focus paint permitted but interrupted typing is never replayed', async () => {
  const io = robot([a, image(0, [10, 10, 30, 4]), image(0, [10, 10, 50, 4])]);
  await run(io, 'click 10 10 || type hello || press Enter');
  assert.deepEqual(io.inputs, ['click', 'type', 'press']);
  const stopped = robot([a, other, other, other]);
  const r = await run(stopped, 'click 10 10 || type hello || press Enter');
  assert.equal(r.status, 'partial');
  assert.deepEqual(stopped.inputs, ['click']);
  assert.deepEqual(r.steps, ['click']);
});

test('failure leaves only a dispatch record for the uncertain action', async () => {
  const io = robot([a]);
  io.send = async ({ op }) => {
    if (op === 'press') throw Error('closed');
  };
  await assert.rejects(run(io, 'click 10 10 || press Enter || click 20 20'), /closed/);
  assert.deepEqual(
    io.events.map((e) => e.state),
    ['sending', 'sent', 'sending'],
  );
});

test('idle returns a fresh frame on timeout and sends no input or intent', async () => {
  const io = robot([a]);
  const result = await run(io, 'idle');
  assert.equal(result.status, 'unchanged');
  assert.equal(io.now(), 500);
  assert.deepEqual(result.steps, ['idle']);
  assert.equal(result.frames.length, 1);
  assert.equal(result.frames[0].id, io.count);
  assert.deepEqual(io.inputs, []);
  assert.deepEqual(io.events, []);
});

test('idle can see a change that happened during inference and returns as soon as the new view settles', async () => {
  for (const [sequence, time] of [
    [[other], 200],
    [[a, a, other, other, other], 400],
  ]) {
    const io = robot(sequence);
    const result = await run(io, 'idle');
    assert.equal(result.status, 'ok');
    assert.equal(io.now(), time);
    assert.equal(result.frames[0].data, other.data);
    assert.deepEqual(io.inputs, []);
  }
});

test('idle starts sampling immediately, returns small changes and caps backoff at two seconds', async () => {
  // A badge can be too small to trigger the normal change threshold.
  const badge = image(0, [288, 10, 7, 8]);
  for (const [idleStreak, budget] of [
    [0, 500],
    [1, 1000],
    [2, 2000],
    [3, 2000],
    [499, 2000],
  ]) {
    const io = robot([badge]);
    io.idleStreak = idleStreak;
    const result = await run(io, 'idle');
    assert.equal(result.status, 'unchanged');
    assert.equal(io.now(), budget);
    assert.equal(result.frames[0].data, badge.data);
    assert.deepEqual(io.inputs, []);
  }
  const late = robot([badge], 170);
  const result = await run(late, 'idle');
  assert.equal(late.now(), 510);
  assert.equal(result.frames[0].id, 3);
  const settled = robot([other], 150);
  settled.idleStreak = 4;
  assert.equal((await run(settled, 'idle')).status, 'ok');
  assert.equal(settled.now(), 450);
});

test('idle returns a moving view within its budget and respects cancellation while sampling', async () => {
  const moving = robot([other, a]);
  assert.equal((await run(moving, 'idle')).status, 'moving');
  assert.equal(moving.now(), 500);
  const io = robot([a]);
  io.check = () => {
    if (io.count >= 2) throw Error('cancelled');
  };
  await assert.rejects(run(io, 'idle'), /cancelled/);
  assert.deepEqual(io.inputs, []);
});

test('an unreviewed animated card still blocks browser inputs', async () => {
  // A compact repaint touches four adjacent tiles, like the news page video.
  const card = image(0, [62, 62, 36, 36]);
  for (const command of ['click 240 180', 'scroll 80 80 down 320', 'press Enter']) {
    const input = robot([card]);
    const blocked = await run(input, command);
    assert.equal(blocked.checks[0].reason, 'overlay');
    assert.deepEqual(input.inputs, []);
  }
});

test('a repeated standalone click can cross distant changes after one fresh model decision', async () => {
  const point = [265, 184];
  const command = 'click 265 184';
  const panel = image(0, [10, 20, 156, 88]);
  const strip = image(0, [0, 0, 320, 24]);
  const spread = image();
  for (const y of [0, 40, 80]) spread.data.fill(255, 4 * y * 320, 4 * (y + 2) * 320);
  for (const [current, reason] of [
    [panel, 'overlay'],
    [strip, 'global'],
    [frame(spread), 'distributed'],
  ]) {
    const first = robot([current]);
    const blocked = await run(first, command);
    assert.equal(blocked.checks[0].reason, reason);
    assert.equal(blocked.status, 'stale');
    assert.deepEqual(first.inputs, []);
    assert.deepEqual(blocked.reviewPoint, point);
    // Change the kind of interruption as well as the pixels. A second
    // global check must not block a reviewed overlay, or vice versa.
    const next = robot([reason === 'overlay' ? image(0, [10, 20, 156, 135]) : panel]);
    next.reviewPoint = blocked.reviewPoint;
    const result = await execute(next, parse(command, a), blocked.frames[0]);
    assert.equal(result.status, 'ok', reason);
    assert.equal(result.checks[0].reviewed, true);
    assert.deepEqual(next.inputs, ['click']);
    assert.equal(result.reviewPoint, undefined);
  }
});

test('a click review cannot move, expand to a batch or bypass target, identity or age checks', async () => {
  const panel = image(0, [10, 20, 156, 88]);
  const altered = image(0, [10, 20, 156, 88]);
  altered.data.fill(255, (184 * 320 + 265) * 4, (184 * 320 + 266) * 4);
  const heat = new Uint8Array(a.w * a.h);
  heat[184 * a.w + 265] = 100;
  const command = 'click 265 184';
  for (const [input, current, latency = 0] of [
    ['click 266 184', panel],
    ['click 265 184 || press Enter', panel],
    ['doubleclick 265 184', panel],
    ['scroll 265 184 down 120', panel],
    [command, altered],
    [command, { ...panel, heat }],
    [command, { ...panel, nav: 9 }],
    [command, { ...panel, page: 'other' }],
    [command, { ...panel, width: 319 }],
    [command, panel, 501],
  ]) {
    const io = robot([current], latency);
    io.reviewPoint = [265, 184];
    const result = await execute(io, parse(input, a), { ...a, nav: 1, heat: new Uint8Array(heat) });
    assert.deepEqual(io.inputs, [], input);
    assert.ok(result.checks[0].reason, input);
    if (latency) assert.equal(result.status, 'check_timeout');
  }
});

test('a changed target or navigation during settlement cannot carry a click review forward', async () => {
  const panel = image(0, [10, 20, 156, 88]);
  for (const next of [image(0, [255, 170, 22, 25]), { ...panel, nav: 2 }]) {
    const io = robot([{ ...panel, nav: 1 }, next, next, next, next]);
    const result = await execute(io, parse('click 265 184', a), { ...a, nav: 1 });
    assert.equal(result.status, 'stale');
    assert.equal(result.reviewPoint, undefined);
    assert.deepEqual(io.inputs, []);
  }
});

test('a reviewed input still checks identity, global and distributed changes, and time', async () => {
  const card = image(0, [62, 62, 36, 36]);
  const spread = image(0, [62, 62, 36, 36]);
  for (const y of [120, 160]) spread.data.fill(255, 4 * y * 320, 4 * (y + 2) * 320);
  for (const [current, reason, latency = 0] of [
    [{ ...card, page: 'new' }, 'identity'],
    [{ ...card, nav: 2 }, 'identity'],
    [{ ...card, width: 319 }, 'identity'],
    [other, 'global'],
    [frame(spread), 'distributed'],
    [card, 'slow', 501],
  ]) {
    const io = robot([current], latency);
    io.reviewed = true;
    const result = await execute(io, parse('scroll 80 80 down 320', a), { ...a, nav: 1 });
    if (reason !== 'identity') assert.equal(result.checks[0].overlay, true);
    assert.equal(result.checks[0].reason, reason);
    assert.equal(result.status, latency ? 'check_timeout' : 'stale');
    assert.deepEqual(io.inputs, []);
  }
});

test('terminal decisions retain the full message without a new visual check', async () => {
  const body = '1. **Title**\n\n2. Details\nclick 1 2';
  for (const op of ['done', 'ask']) {
    const io = robot([other]);
    io.reviewed = true;
    io.capture = () => assert.fail('Terminal replies must not request another screenshot');
    io.prepare = () => assert.fail('Terminal replies must not prepare input');
    const result = await run(io, op + '\n' + body);
    assert.equal(result.status, op);
    assert.equal(result.message, body);
    assert.deepEqual(result.checks, []);
    assert.deepEqual(result.frames, []);
    assert.deepEqual(io.inputs, []);
  }
});

test('every input can proceed once after review', async () => {
  const card = image(0, [62, 62, 36, 36]);
  for (const command of [
    'click 240 180',
    'doubleclick 240 180',
    'rightclick 240 180',
    'hover 240 180',
    'drag 240 180 270 205',
    'scroll 80 80 down 320',
    'type Hello',
    'press Enter',
    'open https://example.org',
    'back',
  ]) {
    const io = robot([card]);
    io.reviewed = true;
    const result = await run(io, command);
    assert.equal(result.status, 'ok', command);
    assert.equal(result.checks[0].reviewed, true, command);
    assert.equal(result.checks[0].overlay, true, command);
    assert.deepEqual(io.inputs, [command.split(' ')[0]]);
  }
  const io = robot([card]);
  io.reviewed = true;
  const result = await run(io, 'scroll 80 80 down 320 || hover 240 180');
  assert.equal(result.status, 'partial');
  assert.equal(result.checks[1].reason, 'overlay');
  assert.deepEqual(io.inputs, ['scroll']);
});

test('a third navigation key stops the batch and returns a fresh image without checking the tail', async () => {
  const card = image(0, [62, 62, 36, 36]);
  const io = robot([a, card, other, other, other], 100);
  io.send = async ({ args: [key] }) => io.inputs.push(key);
  const result = await run(io, 'press ArrowLeft || press ArrowDown || press ArrowRight || click 200 150');
  assert.equal(result.status, 'navigation_limit');
  assert.deepEqual(io.inputs, ['ArrowLeft', 'ArrowDown']);
  assert.deepEqual(result.steps, ['press', 'press']);
  assert.deepEqual(
    result.checks.map((c) => c.frame),
    [1, 2],
  );
  assert.equal(result.checks[1].identityOnly, true);
  assert.equal(result.frames.length, 1);
  assert.equal(result.frames[0].data, other.data);
  assert.deepEqual(
    io.events.map((e) => e.state),
    ['sending', 'sent', 'sending', 'sent'],
  );
});

test('the navigation limit still returns a fresh frame without a model request for one', async () => {
  const io = robot([a]);
  const result = await run(io, 'press Home || press End || press PageDown || press Enter');
  assert.equal(result.status, 'navigation_limit');
  assert.deepEqual(result.steps, ['press', 'press']);
  assert.deepEqual(io.inputs, ['press', 'press']);
  assert.equal(result.frames.length, 1);
  assert.equal(result.frames[0].id, io.count);
});

test('navigation keys share a limit and a different input starts a new sequence', async () => {
  const io = robot([a]);
  const result = await run(
    io,
    'press Home || press PageUp || click 42 32 || press ArrowLeft || press PageDown || press End',
  );
  assert.equal(result.status, 'navigation_limit');
  assert.deepEqual(io.inputs, ['press', 'press', 'click', 'press', 'press']);
  assert.deepEqual(
    result.checks.map((c) => Boolean(c.identityOnly)),
    [false, true, false, false, true],
  );
});

test('the first navigation key still checks pixels, including after a click', async () => {
  const card = image(0, [62, 62, 36, 36]);
  const sequence = 'press ArrowLeft || press ArrowDown || press ArrowRight';
  const first = robot([card]);
  assert.equal((await run(first, sequence)).status, 'stale');
  assert.deepEqual(first.inputs, []);
  const afterClick = robot([a, card, card, card]);
  const result = await run(afterClick, 'click 240 180 || ' + sequence);
  assert.equal(result.checks[1].reason, 'overlay');
  assert.deepEqual(afterClick.inputs, ['click']);
});

test('leaving a navigation sequence checks against the model image even if the redraw settled', async () => {
  const card = image(0, [62, 62, 36, 36]);
  for (const tail of [
    'press Enter',
    'press Space',
    'press Escape',
    'press Delete',
    'press ControlOrMeta+A',
    'type text',
    'click 240 180',
    'scroll 80 80 up 250',
  ]) {
    // Comparing with the last preflight would miss the card that appeared after the first key.
    const io = robot([a, card, card, card, card]);
    const result = await run(io, 'press ArrowLeft || press ArrowDown || ' + tail);
    assert.equal(result.status, 'partial', tail);
    assert.equal(result.checks[2]?.reason, 'overlay', tail);
    assert.deepEqual(io.inputs, ['press', 'press']);
  }
});

test('leaving navigation can submit when the original view still matches', async () => {
  const io = robot([a]);
  const result = await run(io, 'press ArrowDown || press End || press Enter');
  assert.equal(result.status, 'ok');
  assert.equal(result.checks[2].global, 0);
  assert.equal(result.checks[2].identityOnly, undefined);
  assert.deepEqual(io.inputs, ['press', 'press', 'press']);
});

test('later navigation keys stop on a page, navigation or viewport change', async () => {
  const base = { ...a, page: 'original', nav: 1 };
  const plan = parse('press ArrowLeft || press ArrowRight', base);
  for (const change of [{ page: 'other' }, { nav: 2 }, { width: 319 }, { height: 239 }]) {
    const next = { ...base, ...change };
    const io = robot([base, next, next, next]);
    const result = await execute(io, plan, base);
    assert.equal(result.status, 'partial');
    assert.equal(result.checks[1].reason, 'identity');
    assert.deepEqual(io.inputs, ['press']);
  }
  // The first preflight can establish navigation even when the anchor lacks it.
  const navigated = { ...base, nav: 2 };
  const io = robot([base, navigated, navigated, navigated]);
  const result = await execute(io, plan, { ...base, nav: undefined });
  assert.equal(result.checks[1].reason, 'identity');
  assert.deepEqual(io.inputs, ['press']);
});

test('later navigation keys stop on a slow check or takeover', async () => {
  const pair = 'press ArrowLeft || press ArrowRight';
  const slow = robot([a]);
  slow.prepare = () => slow.sleep(slow.count > 1 ? 501 : 0);
  assert.equal((await run(slow, pair)).status, 'check_timeout');
  assert.deepEqual(slow.inputs, ['press']);
  const taken = robot([a]);
  taken.prepare = () => {
    if (taken.count > 1) throw Error('takeover');
  };
  await assert.rejects(run(taken, pair), /takeover/);
  assert.deepEqual(taken.inputs, ['press']);
});

test('a small target update during the batch prevents the second click', async () => {
  const io = robot([a, image(0, [100, 100, 16, 16])]);
  const response = await run(io, 'click 25 25 || click 108 108');
  assert.equal(response.status, 'partial');
  assert.deepEqual(io.inputs, ['click']);
});

test('a scroll automatically returns the settled viewport', async () => {
  const io = robot([a, other, other, other]);
  const response = await run(io, 'scroll 20 20 down 200');
  assert.equal(response.status, 'ok');
  assert.equal(response.frames.length, 1);
  assert.equal(io.count, 4);
});

test('only same-direction scrolls can continue after the content changed', async () => {
  for (const [direction, expected] of [
    ['down', 'ok'],
    ['up', 'partial'],
  ]) {
    const io = robot([a, other, other, other, other, other, other, other]);
    const result = await run(io, 'scroll 40 70 down 300 || scroll 40 70 ' + direction + ' 200');
    assert.equal(result.status, expected);
    assert.deepEqual(io.inputs, direction === 'down' ? ['scroll', 'scroll'] : ['scroll']);
  }
});

test('local animation or a learned hot pixel can receive a wheel event at the requested point', async () => {
  const heat = new Uint8Array(a.w * a.h);
  heat[60 * a.w + 60] = 100;
  for (const [base, current] of [
    [a, image(0, [44, 44, 32, 32])],
    [
      { ...a, heat },
      { ...a, heat },
    ],
  ]) {
    const io = robot([current]),
      sent = [];
    io.send = async (action) => sent.push(action);
    const result = await execute(io, parse('scroll 60 60 down 420', base), base);
    assert.equal(result.status, 'ok');
    assert.deepEqual(sent, [{ op: 'scroll', args: [60, 60, 'down', 420] }]);
    assert.deepEqual(result.pointer, [60, 60]);
    assert.deepEqual(result.frames.at(-1).pointer, [60, 60]);
    assert.equal(result.frames.at(-1).data, current.data);
    const click = robot([current]);
    assert.equal((await execute(click, parse('click 60 60', base), base)).checks[0].reason, 'target');
    assert.deepEqual(click.inputs, []);
  }
});

test('wheel gestures cannot bypass identity, overlay, global, distributed or timing checks', async () => {
  // Sixteen small changes below 4% total must not use the stable-target
  // exception when there was no local target check for the wheel gesture.
  const spread = image();
  for (const y of [0, 40]) spread.data.fill(255, 4 * y * 320, 4 * (y + 2) * 320);
  for (const [current, reason, latency = 0] of [
    [{ ...a, page: 'new' }, 'identity'],
    [{ ...a, nav: 2 }, 'identity'],
    [{ ...a, width: 319 }, 'identity'],
    [image(0, [62, 62, 36, 36]), 'overlay'],
    [image(0, [0, 0, 320, 22]), 'global'],
    [frame(spread), 'distributed'],
    [a, 'slow', 501],
  ]) {
    const io = robot([current], latency);
    const result = await execute(io, parse('scroll 80 80 up 240', a), { ...a, nav: 1 });
    assert.equal(result.checks[0].reason, reason);
    assert.equal(result.status, latency ? 'check_timeout' : 'stale');
    assert.deepEqual(io.inputs, []);
  }
});

test('mixed batches exclude only wheel points, both at the first input and later', async () => {
  const animated = image(0, [44, 44, 32, 32]);
  for (const op of [
    'click 60 60',
    'hover 60 60',
    'doubleclick 60 60',
    'rightclick 60 60',
    'drag 60 60 240 180',
    'drag 240 180 60 60',
  ]) {
    const io = robot([animated]);
    const result = await run(io, 'scroll 60 60 down 420 || ' + op);
    assert.equal(result.checks[0].reason, 'target');
    assert.deepEqual(io.inputs, []);
  }
  for (const plan of ['click 240 180 || scroll 60 60 down 420', 'scroll 60 60 down 420 || click 240 180']) {
    const io = robot([animated]);
    assert.equal((await run(io, plan)).status, 'ok');
    assert.deepEqual(
      io.inputs,
      parse(plan, a).map((action) => action.op),
    );
  }
  const io = robot([a, animated]);
  assert.equal((await run(io, 'scroll 60 60 down 420 || click 60 60')).status, 'partial');
  assert.deepEqual(io.inputs, ['scroll']);
});
