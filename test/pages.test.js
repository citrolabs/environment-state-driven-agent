import assert from 'node:assert/strict';
import test from 'node:test';
import { followPage } from '../src/environments/ego/pages.js';

const old = { label: 'p1', openedBy: 'agent', targetId: 'a', active: true };
const inactive = { ...old, active: false };
const child = { ...old, label: 'p2', targetId: 'b' };
const other = { ...old, label: 'p3', targetId: 'c', active: false };
const user = { ...old, label: 'p4', targetId: 'u', openedBy: 'unknown' };
const known = ['p1'];

// Advance the browser's tab list without ever sleeping or reading page content.
function transition(...lists) {
  const calls = [];
  let time = 0;
  return {
    calls,
    now: () => time,
    invalidate: () => calls.push('invalidate'),
    async refresh(ms) {
      calls.push(ms);
      time += ms;
      return lists.length > 1 ? lists.shift() : lists[0];
    },
  };
}

test('a unique new Agent tab needs no recent input, popup receipt or opener metadata', async () => {
  const io = transition();
  const fresh = { ...child, page: { cdp: () => assert.fail('No opener lookup') } };
  assert.equal(await followPage([old, other], old, ['p1', 'p3'], io), old);
  assert.deepEqual(io.calls, []);
  assert.equal(await followPage([inactive, fresh, { ...user, active: false }], old, known, io), fresh);
  assert.deepEqual(io.calls, ['invalidate']);
  assert.equal(await followPage([child], old, known, { popups: [child] }), child);
});

test('other existing tabs, invalid identities and multiple new Agent tabs stop input', async () => {
  for (const [tabs, baseline, reason] of [
    [[inactive, child], ['p1', 'p2'], 'existing_tab'],
    [[{ ...old, targetId: 'changed' }], known, 'existing_tab'],
    [[inactive, user, { ...child, active: false }], known, 'user_tab'],
    [[inactive, child, other], known, 'multiple_new'],
    [[old, { ...child, active: false }, other], known, 'multiple_new'],
    [[inactive, { ...child, targetId: undefined }], known, 'invalid_tab'],
    [[inactive, { ...child, label: undefined }], known, 'invalid_tab'],
  ]) {
    await assert.rejects(followPage(tabs, old, baseline), { code: 'PAGE_UNCERTAIN', reason });
  }
});

test('activate a unique background tab once, then recheck the same active identity', async () => {
  const io = transition([old, { ...child, active: false }], [inactive, child]);
  const background = { ...child, active: false, page: { cdp: async (op) => io.calls.push(op) } };
  assert.equal(await followPage([old, background], old, known, io), child);
  assert.deepEqual(io.calls, ['invalidate', 'Page.bringToFront', 0, 100]);
});

test('when a receipt precedes tab registration, never return the old tab for another input', async () => {
  const io = transition([inactive, child]);
  io.popups = [{ label: 'p2', targetId: 'b' }];
  assert.equal(await followPage([old], old, known, io), child);
  assert.deepEqual(io.calls, ['invalidate', 100]);
});

test('stop if focus moves to a user page or the candidate changes during activation', async () => {
  for (const [next, reason] of [
    [[user], 'user_tab'],
    [[inactive, child, other], 'multiple_new'],
    [[inactive, { ...other, active: true }], 'changed_tab'],
    [[inactive, { ...child, targetId: 'different' }], 'changed_tab'],
    [[old], 'changed_tab'],
  ]) {
    const io = transition(next);
    const background = { ...child, active: false, page: { cdp: async (op) => io.calls.push(op) } };
    await assert.rejects(followPage([old, background], old, known, io), { code: 'PAGE_UNCERTAIN', reason });
    assert.deepEqual(io.calls, ['invalidate', 'Page.bringToFront', 0]);
  }
});

test('a tab that never activates has a bounded wait and cannot trigger a repeated activation', async () => {
  const io = transition([old, { ...child, active: false }]);
  const background = { ...child, active: false, page: { cdp: async (op) => io.calls.push(op) } };
  await assert.rejects(followPage([old, background], old, known, io), {
    code: 'PAGE_UNCERTAIN',
    reason: 'activation_timeout',
  });
  assert.equal(io.now(), 2000);
  assert.equal(io.calls.filter((c) => c === 'Page.bringToFront').length, 1);
});
