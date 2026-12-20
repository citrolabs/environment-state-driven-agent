import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/browser/dsl.js';
import { execute } from '../src/browser/execute.js';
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

test('changes between inputs never authorize a later step against an unseen baseline', async () => {
  for (const cmd of [
    'scroll 70 20 down 400 || scroll 70 20 down 400',
    'press ArrowDown || press ArrowRight',
    'click 240 180 || type message',
    'press ControlOrMeta+A || type search',
    'click 240 180 || click 250 180',
  ]) {
    const io = robot([a, other, other, other]);
    const result = await run(io, cmd);
    assert.equal(result.status, 'partial', cmd);
    assert.equal(io.inputs.length, 1, cmd);
    assert.equal(result.checks[1].reason, 'global');
    assert.equal(result.frames.at(-1).data, other.data);
  }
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
  for (const io of [robot([image(0, [10, 10, 30, 30])]), robot([other]), robot([{ ...a, page: 2 }])]) {
    const result = await run(io, 'click 18 18 || press Enter');
    assert.equal(result.status, 'stale');
    assert.deepEqual(io.inputs, []);
    assert.equal(result.frames.length, 1);
  }
});

test('stable frames pass at typical capture times and at the 500 ms boundary', async () => {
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
    const io = robot([a, changed ? image(0, [10, 10, 32, 32]) : a], 260);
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

test('small changes are tolerated regardless of shape or planned action', async () => {
  for (const updated of [image(0, [48, 73, 64, 9]), image(0, [74, 74, 12, 12]), image(0, [64, 64, 32, 32])]) {
    for (const command of [
      'click 80 80',
      'click 80 80 || type text',
      'doubleclick 80 80',
      'drag 200 120 80 80',
    ]) {
      const io = robot([updated]);
      const result = await run(io, command);
      assert.equal(result.status, 'ok', command);
      assert.deepEqual(
        io.inputs,
        parse(command, a).map((x) => x.op),
      );
    }
  }
});

test('a substantial target change returns a fresh view immediately without dispatch', async () => {
  const updated = image(0, [56, 56, 48, 48]);
  for (const command of [
    'click 80 80',
    'click 80 80 || type text',
    'doubleclick 80 80',
    'drag 200 120 80 80',
  ]) {
    const io = robot([updated, other], 100);
    const result = await run(io, command);
    assert.equal(result.status, 'stale', command);
    assert.deepEqual(io.inputs, []);
    assert.equal(io.count, 1);
    assert.equal(result.frames[0].data, updated.data);
  }
});

test('a broad scene change still settles before a new decision', async () => {
  const io = robot([other, a, a, a]);
  const result = await run(io, 'click 80 80');
  assert.equal(result.status, 'stale');
  assert.ok(io.count > 1);
  assert.equal(result.frames[0].data, a.data);
  assert.deepEqual(io.inputs, []);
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

test('the same broad visual change blocks all inputs even with legacy review flags', async () => {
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
    'click 240 180 || type hello',
  ]) {
    const io = robot([other]);
    io.reviewed = true;
    io.reviewPoint = [240, 180];
    const result = await run(io, command);
    assert.equal(result.status, 'stale', command);
    assert.equal(result.checks[0].reason, 'global');
    assert.deepEqual(io.inputs, []);
    const fresh = robot([other]);
    const accepted = await execute(fresh, parse(command, a), result.frames.at(-1));
    assert.equal(accepted.status, 'ok', command);
  }
});

test('one threshold applies to point and scene changes, independent of input type', async () => {
  // A 320 × 48 strip covers exactly one fifth of the screen.
  for (const cmd of [
    'click 220 150',
    'press Enter',
    'type hello',
    'scroll 220 150 down 20',
    'press ArrowRight || press ArrowUp',
  ]) {
    for (const height of [47, 48]) {
      const io = robot([image(0, [0, 0, 320, height])]);
      const result = await run(io, cmd);
      assert.equal(result.status, height === 48 ? 'stale' : 'ok', cmd);
      assert.equal(result.checks[0].reason, height === 48 ? 'global' : undefined, cmd);
    }
  }
  // At the edge the horizontal extent is clipped to 80, making 16 columns exactly one fifth.
  for (const width of [15, 16]) {
    const io = robot([image(0, [24, 32, width, 96])]);
    const result = await run(io, 'click 32 80');
    assert.equal(result.checks[0].near, width / 80);
    assert.equal(result.checks[0].reason, width === 16 ? 'target' : undefined);
  }
});

test('a compact change under the scene threshold does not interrupt keyboard input', async () => {
  const panel = image(0, [62, 92, 120, 40]);
  const io = robot([a, panel, panel, panel, panel, panel]);
  const result = await run(io, 'click 80 80 || type text || press Enter');
  assert.equal(result.status, 'ok');
  assert.deepEqual(io.inputs, ['click', 'type', 'press']);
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

test('a third navigation key stops the batch and returns a fresh image without checking the tail', async () => {
  const io = robot([a, a, other, other, other], 100);
  io.send = async ({ args: [key] }) => io.inputs.push(key);
  const result = await run(io, 'press ArrowLeft || press ArrowDown || press ArrowRight || click 200 150');
  assert.equal(result.status, 'navigation_limit');
  assert.deepEqual(io.inputs, ['ArrowLeft', 'ArrowDown']);
  assert.deepEqual(result.steps, ['press', 'press']);
  assert.deepEqual(
    result.checks.map((c) => c.frame),
    [1, 2],
  );
  assert.equal(result.checks[1].global, 0);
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
  assert.ok(result.checks.every((c) => c.global === 0));
});

test('the first navigation key still checks pixels, including after a click', async () => {
  const card = other;
  const sequence = 'press ArrowLeft || press ArrowDown || press ArrowRight';
  const first = robot([card]);
  assert.equal((await run(first, sequence)).status, 'stale');
  assert.deepEqual(first.inputs, []);
  const afterClick = robot([a, card, card, card]);
  const result = await run(afterClick, 'click 240 180 || ' + sequence);
  assert.equal(result.checks[1].reason, 'global');
  assert.deepEqual(afterClick.inputs, ['click']);
});

test('a second navigation key gets the same checks as the first regardless of the tail', async () => {
  const card = other;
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
    assert.equal(result.checks[1]?.reason, 'global', tail);
    assert.deepEqual(io.inputs, ['press']);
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

test('a substantial target update during the batch prevents the second click', async () => {
  const io = robot([a, image(0, [84, 84, 48, 48])]);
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

test('a scene change stops repeated scrolling in either direction', async () => {
  for (const direction of ['down', 'up']) {
    const io = robot([a, other, other, other, other]);
    const result = await run(io, 'scroll 40 70 down 300 || scroll 40 70 ' + direction + ' 200');
    assert.equal(result.status, 'partial');
    assert.deepEqual(io.inputs, ['scroll']);
  }
});

test('local animation or a learned hot pixel can receive a wheel event at the requested point', async () => {
  const heat = new Uint8Array(a.w * a.h);
  heat[60 * a.w + 60] = 100;
  for (const [base, current] of [
    [a, image(0, [36, 36, 48, 48])],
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
    const moved = current.data !== base.data;
    assert.equal(
      (await execute(click, parse('click 60 60', base), base)).checks[0].reason,
      moved ? 'target' : undefined,
    );
    assert.deepEqual(click.inputs, moved ? [] : ['click']);
  }
});

test('wheel and keyboard inputs keep identity, broad scene and timing checks', async () => {
  for (const [current, reason, latency = 0] of [
    [{ ...a, page: 'new' }, 'identity'],
    [{ ...a, nav: 2 }, 'identity'],
    [{ ...a, width: 319 }, 'identity'],
    [image(0, [0, 0, 320, 48]), 'global'],
    [a, 'slow', 501],
  ]) {
    for (const cmd of ['scroll 80 80 up 240', 'type search', 'press Enter']) {
      const io = robot([current], latency);
      const result = await execute(io, parse(cmd, a), { ...a, nav: 1 });
      assert.equal(result.checks[0].reason, reason, cmd);
      assert.equal(result.status, latency ? 'check_timeout' : 'stale');
      assert.deepEqual(io.inputs, []);
    }
  }
});

test('wheel and keyboard steps preserve pointer target checks at entry and before dispatch', async () => {
  const animated = image(0, [36, 36, 48, 48]);
  for (const op of [
    'click 60 60',
    'hover 60 60',
    'doubleclick 60 60',
    'rightclick 60 60',
    'drag 60 60 240 180',
    'drag 240 180 60 60',
  ]) {
    for (const first of ['scroll 60 60 down 420', 'press Escape', 'type search']) {
      const plan = first + ' || ' + op;
      const entry = robot([animated]);
      assert.equal((await run(entry, plan)).checks[0].reason, 'target', plan);
      assert.deepEqual(entry.inputs, []);
      const later = robot([a, animated]);
      assert.equal((await run(later, plan)).status, 'partial', plan);
      assert.deepEqual(later.inputs, [first.split(' ')[0]]);
    }
  }
  for (const plan of ['click 240 180 || scroll 60 60 down 420', 'scroll 60 60 down 420 || click 240 180']) {
    const io = robot([animated]);
    assert.equal((await run(io, plan)).status, 'ok');
    assert.deepEqual(
      io.inputs,
      parse(plan, a).map((action) => action.op),
    );
  }
});

test('rotating placeholder text after select-all and new text before a key do not interrupt editing', async () => {
  const field = { ...image(), motion: { coverage: 0.001 } };
  const placeholder = { ...image(0, [149, 112, 22, 16]), motion: field.motion };
  const typed = image(0, [135, 112, 60, 16]);
  for (const key of ['Enter', 'Tab', 'ArrowRight']) {
    const io = robot([field, field, placeholder, typed, typed, typed, typed]);
    const cmd = 'click 160 120 || press ControlOrMeta+A || type search || press ' + key;
    const result = await execute(io, parse(cmd, field), field);
    assert.equal(result.status, 'ok');
    assert.deepEqual(io.inputs, ['click', 'press', 'type', 'press']);
    assert.ok(result.checks.slice(2).every((d) => d.global > 0 && d.near === 0));
  }
});

test('only actual changes under an explicit point affect local validation', async () => {
  const heat = new Uint8Array(a.w * a.h);
  heat[100 * a.w + 140] = 100;
  const field = { ...a, heat, motion: { coverage: 1 / heat.length } };
  const moving = { ...image(0, [110, 80, 60, 40]), heat };
  for (const next of [field, moving]) {
    for (const cmd of ['type search', 'press ControlOrMeta+A', 'press Enter', 'click 140 100']) {
      const io = robot([next]);
      const result = await execute(io, parse(cmd, field), field);
      const blocked = cmd.startsWith('click') && next === moving;
      assert.equal(result.checks[0].reason, blocked ? 'target' : undefined, cmd);
      assert.deepEqual(io.inputs, blocked ? [] : [cmd.split(' ')[0]]);
    }
  }
});

test('a live update stops a prepared input and keeps the previously confirmed prefix', async () => {
  const io = robot([a]);
  let interrupted = false;
  io.interrupted = () => interrupted;
  io.prepare = async () => {
    if (io.inputs.length) interrupted = true;
  };
  const result = await run(io, 'click 10 10 || click 40 40 || click 80 80');
  assert.equal(result.status, 'steered');
  assert.deepEqual(result.steps, ['click']);
  assert.deepEqual(
    io.events.map((e) => e.state),
    ['sending', 'sent'],
  );
  assert.equal(result.frames.length, 1);
});
