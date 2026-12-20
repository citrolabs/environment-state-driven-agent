import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pngjs from 'pngjs';
import { main } from '../src/environments/ego/worker.js';
import { MotionDetector } from '../src/browser/motion.js';
import { image } from './support.js';

// Use the real worker entry point and serialized session across SDK rounds.
// Only the browser's tab list, native screenshots and input receipts are faked.
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tab-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = join(dir, 'journal');
  const calls = [];
  const tabs = [];
  function add(label, color, active) {
    if (active) for (const tab of tabs) tab.active = false;
    const targetId = label + '-target';
    const png = pngjs.PNG.sync.write(image(color));
    const size = { clientWidth: 320, clientHeight: 240, scale: 1 };
    const page = {
      targetId,
      async cdp(method) {
        calls.push([label, method]);
        if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ id: 9 }] };
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: size, visualViewport: size };
        if (method === 'Page.captureScreenshot') return { data: png.toString('base64') };
        assert.ok(['Page.startScreencast', 'Page.stopScreencast'].includes(method));
      },
      keyboard: { insertText: async () => assert.fail('Old plan reached a different tab') },
    };
    tabs.push({ active, label, page, targetId, openedBy: 'agent' });
    return page;
  }
  const p1 = add('p1', 0, true);
  const task = { name: 'tabs', spaceId: 7, ownership: 'agent', tabs: async () => tabs };
  let session = { name: task.name, spaceId: task.spaceId };
  const api = {
    listTaskSpaces: async () => [{ id: 7, name: task.name, ownership: task.ownership }],
    useTaskSpace: async (id) => {
      assert.equal(id, task.spaceId);
      return task;
    },
  };
  async function call(op, plan, extra) {
    const job = { session, op, plan, journal, pid: process.pid, deadline: Date.now() + 10000, ...extra };
    await writeFile(join(dir, 'job.json'), JSON.stringify(job));
    await main(dir, api);
    const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
    if (result.session) session = result.session;
    if (result.frames?.length) await writeFile(join(dir, 'anchor.png'), await readFile(join(dir, '0.png')));
    return result;
  }
  return { dir, journal, tabs, add, p1, call, calls };
}

test('workers reuse private heat across calls, render overlays separately, and forget on navigation', async (t) => {
  const f = await fixture(t);
  await f.call('resume');
  const motion = new MotionDetector();
  for (let i = 0; i <= 8; i++)
    motion.observe({ ...image(i % 2 ? 255 : 0), page: 'p1-target', nav: 9 }, Date.now() - (8 - i) * 250);
  const result = await f.call('observe', [], { motion: motion.snapshot(), replay: f.dir });
  assert.equal(result.frames[0].motion?.mode, 'continuous');
  const first = result.frames[0];
  const heat = pngjs.PNG.sync.read(await readFile(join(f.dir, first.id + '.heat.png')));
  assert.ok(heat.data[3] > 0);
  assert.equal(pngjs.PNG.sync.read(await readFile(join(f.dir, '0.png'))).data[0], 0);
  const cdp = f.p1.cdp;
  f.p1.cdp = (method) =>
    method === 'Page.getNavigationHistory' ? { currentIndex: 0, entries: [{ id: 10 }] } : cdp(method);
  const next = await f.call('observe', [], { motion: result.motionState });
  assert.equal(next.frames[0].motion.mode, 'normal');
  const disabled = await f.call('observe', [], { motion: false });
  assert.equal(disabled.frames[0].motion, undefined);
  assert.equal(disabled.motionState, undefined);
});

test('the worker publishes a settled scroll checkpoint before the next wheel event', async (t) => {
  const f = await fixture(t);
  const start = await f.call('resume');
  const original = f.p1.cdp;
  const png = pngjs.PNG.sync.write(image(145)).toString('base64');
  const { readCheckpoint } = await import('../src/environments/ego/driver.js');
  let wheels = 0;
  f.p1.cdp = async (method) =>
    method === 'Page.captureScreenshot' && wheels > 0 ? { data: png } : original(method);
  f.p1.mouse = {
    move: async () => {},
    wheel: async () => {
      if (++wheels === 1) return;
      const frame = readCheckpoint(f.dir, 0);
      assert.deepEqual(frame.pointer, [20, 30]);
      assert.equal(frame.width, 320);
      assert.equal(pngjs.PNG.sync.read(frame.png).data[0], 145);
      assert.equal(readCheckpoint(f.dir, 1), undefined);
    },
  };
  const scroll = { op: 'scroll', args: [20, 30, 'down', 300] };
  const out = await f.call('execute', [scroll, scroll], { checkpoints: true, sequence: start.sequence });
  assert.equal(out.status, 'ok', out.error);
  assert.equal(wheels, 2);
  assert.equal(out.frames.length, 2);
  assert.equal(out.frames[0].id, readCheckpoint(f.dir, 0).id);
});

test('navigation invalidates identical pixels even when learning is disabled', async (t) => {
  const f = await fixture(t);
  const start = await f.call('resume', [], { motion: false });
  const anchor = start.frames[0];
  assert.equal(anchor.nav, 9);
  const cdp = f.p1.cdp;
  f.p1.cdp = (method) =>
    method === 'Page.getNavigationHistory' ? { currentIndex: 0, entries: [{ id: 10 }] } : cdp(method);
  const watched = await f.call('watch', [], {
    anchorId: anchor.id,
    anchorNav: anchor.nav,
    motion: false,
    deadline: Date.now() + 3000,
  });
  assert.equal(watched.status, 'stale', watched.error);
  assert.equal(watched.frames[0].nav, 10);
  assert.equal(watched.motionState, undefined);
  assert.equal((await readFile(join(f.dir, 'invalidated'))).length, 0);
});

test('watch carries learning to execution but keeps the original click guard', async (t) => {
  const f = await fixture(t);
  const start = await f.call('resume');
  const anchorId = start.frames[0].id;
  const cdp = f.p1.cdp;
  const changed = pngjs.PNG.sync.write(image(255)).toString('base64');
  f.p1.cdp = async (method) => {
    if (method !== 'Page.captureScreenshot') return cdp(method);
    // Simulate the model finishing as the first monitoring sample arrives.
    await writeFile(join(f.dir, 'ended'), '');
    return { data: changed };
  };
  const watched = await f.call('watch', [], {
    anchorId,
    motion: start.motionState,
    sequence: start.sequence,
    replay: f.dir,
  });
  assert.equal(watched.status, 'quiet', watched.error);
  assert.equal(watched.samples, 1);
  assert.deepEqual(watched.frames, []);
  assert.ok(watched.motionState.scores !== start.motionState.scores);
  assert.equal(watched.motionState.reference.id, anchorId);
  assert.ok(watched.motionState.reference.heat === start.motionState.reference.heat);
  await assert.rejects(readFile(join(f.dir, 'invalidated')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(f.dir, watched.sequence + '.png')), { code: 'ENOENT' });

  const checked = await f.call('execute', [{ op: 'click', args: [20, 20] }], {
    anchorId,
    motion: watched.motionState,
    sequence: watched.sequence,
  });
  assert.equal(checked.status, 'stale', checked.error);
  assert.deepEqual(checked.steps, []);
});

test('a tab switch during sampling still invalidates the old request', async (t) => {
  const f = await fixture(t);
  const start = await f.call('resume');
  const cdp = f.p1.cdp;
  f.p1.cdp = async (method) => {
    if (method === 'Page.captureScreenshot') f.add('p2', 255, true);
    return cdp(method);
  };
  const switched = await f.call('watch', [], {
    anchorId: start.frames[0].id,
    motion: start.motionState,
  });
  assert.equal(switched.status, 'popup', switched.error);
  assert.equal(switched.session.label, 'p2');
  assert.equal(switched.frames.length, 1);
  assert.equal((await readFile(join(f.dir, 'invalidated'))).length, 0);
});

test('terminal replies skip extra captures but cannot finish a different tab', async (t) => {
  for (const op of ['done', 'ask']) {
    const f = await fixture(t);
    await f.call('resume');
    f.calls.length = 0;
    const plan = [{ op, args: ['Answer for p1'] }];
    const reply = await f.call('execute', plan);
    assert.equal(reply.status, op, reply.error);
    assert.deepEqual(reply.checks, []);
    assert.deepEqual(reply.frames, []);
    assert.equal(
      f.calls.some(([, method]) => method === 'Page.captureScreenshot'),
      false,
    );

    // A new active tab supersedes the old answer even without a pixel check.
    f.add('p2', 255, true);
    const switched = await f.call('execute', plan);
    assert.equal(switched.status, 'popup', switched.error);
    assert.equal(switched.message, undefined);
    assert.equal(switched.session.label, 'p2');
    assert.equal(switched.frames.length, 1);
  }
});

test('worker transfers the review to a new plan, retaining the original navigation check', async (t) => {
  const f = await fixture(t);
  const start = await f.call('resume');
  const original = f.p1.cdp;
  let nav = 9,
    clicks = 0;
  let data = pngjs.PNG.sync.write(image(0, [62, 62, 36, 36])).toString('base64');
  f.p1.cdp = async (method) => {
    if (method === 'Page.captureScreenshot') return { data };
    if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ id: nav }] };
    return original(method);
  };
  f.p1.mouse = {
    click: async () => {
      clicks++;
    },
  };
  const click = (prev, x, reviewed) =>
    f.call('execute', [{ op: 'click', args: [x, 120] }], {
      anchorId: prev.frames.at(-1).id,
      anchorNav: prev.frames.at(-1).nav,
      motion: prev.motionState,
      sequence: prev.sequence,
      reviewed,
    });
  const rejected = await click(start, 290, false);
  assert.equal(rejected.status, 'stale');
  data = pngjs.PNG.sync.write(image(0)).toString('base64');
  const accepted = await click(rejected, 260, true);
  assert.equal(accepted.status, 'ok', accepted.error);
  assert.equal(accepted.checks[0].reviewed, true);
  assert.deepEqual(accepted.steps, ['click']);
  nav++;
  const changed = await click(accepted, 260, true);
  assert.equal(changed.status, 'stale');
  assert.equal(changed.checks[0].reason, 'identity');
  assert.equal(clicks, 1);
});

test('a fresh decision can click once beside a changing video through the worker', async (t) => {
  const f = await fixture(t);
  const original = f.p1.cdp;
  const panel = pngjs.PNG.sync.write(image(0, [10, 20, 156, 88])).toString('base64');
  let playing = false;
  let clicks = 0;
  f.p1.cdp = async (method) =>
    playing && method === 'Page.captureScreenshot' ? { data: panel } : original(method);
  f.p1.mouse = {
    click: async () => {
      clicks++;
    },
  };
  const start = await f.call('resume');
  const click = (prev, reviewPoint) =>
    f.call('execute', [{ op: 'click', args: [265, 184] }], {
      anchorId: prev.frames.at(-1).id,
      anchorNav: prev.frames.at(-1).nav,
      sequence: prev.sequence,
      reviewPoint,
    });
  playing = true;
  const blocked = await click(start);
  assert.equal(blocked.status, 'stale');
  assert.equal(clicks, 0);
  playing = false;
  const accepted = await click(blocked, blocked.reviewPoint);
  assert.equal(accepted.status, 'ok');
  assert.equal(accepted.checks[0].reviewed, true);
  assert.equal(clicks, 1);
});

test('a click that introduces a scrollbar returns a new frame without a second input', async (t) => {
  const f = await fixture(t);
  await f.call('resume');
  const original = f.p1.cdp;
  let clicks = 0;
  f.p1.mouse = {
    click: async () => {
      clicks++;
    },
  };
  f.p1.cdp = async (method) => {
    if (clicks && method === 'Page.getLayoutMetrics') {
      const size = { clientWidth: 314, clientHeight: 240, scale: 1 };
      return { cssVisualViewport: size, visualViewport: size };
    }
    return original(method);
  };
  f.p1.evaluate = async () => ({ width: 320, height: 240, ratio: 1 });
  const result = await f.call('execute', [{ op: 'click', args: [160, 90] }]);
  assert.equal(result.status, 'ok', result.error);
  assert.equal(result.frames[0].width, 320);
  assert.equal(clicks, 1);
});

test('a persistent mismatch records both attempts without raw errors or repeated clicks', async (t) => {
  const f = await fixture(t);
  await f.call('resume');
  const original = f.p1.cdp;
  let clicks = 0;
  f.p1.mouse = {
    click: async () => {
      clicks++;
    },
  };
  f.p1.cdp = async (method) => {
    if (clicks && method === 'Page.getLayoutMetrics') {
      const size = { clientWidth: 321, clientHeight: 240, scale: 1 };
      return { cssVisualViewport: size, visualViewport: size };
    }
    return original(method);
  };
  const result = await f.call('execute', [{ op: 'click', args: [160, 90] }]);
  assert.match(result.error, /Screenshot 320×240 does not match viewport 321×240/);
  assert.equal(clicks, 1);
  const rows = (await readFile(f.journal, 'utf8')).trim().split('\n').map(JSON.parse);
  const checks = rows.filter((row) => row.state === 'capture-check');
  assert.deepEqual(
    checks.map((row) => row.attempt),
    [1, 2],
  );
  assert.equal(checks[1].reason, 'viewport_mismatch');
  assert.deepEqual(checks[1].png, [320, 240]);
  assert.deepEqual(checks[1].device, [321, 240]);
});

test('resume remembers existing tabs, watch follows a late Agent page without an input or receipt', async (t) => {
  const f = await fixture(t);
  f.add('p2', 100, false);
  const start = await f.call('resume');
  assert.equal(start.session.label, 'p1');
  f.calls.length = 0;
  f.add('p3', 255, true);
  const switched = await f.call('watch');
  assert.equal(switched.status, 'popup', switched.error);
  assert.equal(switched.session.label, 'p3');
  assert.ok(f.calls.every(([label]) => label === 'p3'));
  assert.equal((await readFile(join(f.dir, 'invalidated'))).length, 0);
  const frame = pngjs.PNG.sync.read(await readFile(join(f.dir, '0.png')));
  assert.equal(frame.data[0], 255);
  assert.match(await readFile(f.journal, 'utf8'), /"via":"unique-agent"/);
  f.tabs[1].active = true;
  f.tabs[2].active = false;
  const blocked = await f.call('observe');
  assert.equal(blocked.code, 'PAGE_UNCERTAIN');
  assert.match(await readFile(f.journal, 'utf8'), /"reason":"existing_tab"/);
});

test('a switch after dispatch keeps the click count and drops the old batch tail and pointer', async (t) => {
  const f = await fixture(t);
  await f.call('resume');
  f.p1.mouse = {
    click: async () => {
      f.add('p2', 255, true);
    },
  };
  const result = await f.call('execute', [
    { op: 'click', args: [20, 30] },
    { op: 'type', args: ['never insert'] },
  ]);
  assert.equal(result.status, 'popup', result.error ?? result.message);
  assert.deepEqual(result.steps, ['click']);
  assert.equal(result.frames.length, 1);
  assert.equal(result.frames[0].pointer, undefined);
  assert.equal(result.session.label, 'p2');
  assert.equal((await f.call('observe')).session.label, 'p2');
});

test('a second new Agent tab during settlement stops before activating either again', async (t) => {
  const f = await fixture(t);
  await f.call('resume');
  f.p1.mouse = {
    async click() {
      const p2 = f.add('p2', 255, true);
      const cdp = p2.cdp;
      p2.cdp = async (method) => {
        if (method === 'Page.startScreencast') f.add('p3', 200, false);
        return cdp(method);
      };
    },
  };
  const result = await f.call('execute', [{ op: 'click', args: [20, 30] }]);
  assert.equal(result.status, 'blocked');
  assert.deepEqual(result.steps, ['click']);
  assert.deepEqual(result.frames, []);
  assert.ok(!f.calls.some(([label]) => label === 'p3'));
  assert.match(await readFile(f.journal, 'utf8'), /"reason":"multiple_new"/);
});
