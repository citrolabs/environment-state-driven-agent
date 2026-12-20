import { setTimeout as delay } from 'node:timers/promises';
import { InvalidPlan, runAgent } from 'environment-state-driven-agent/core';

// The adapter reports changes independently. Each model call receives a text snapshot.
const free = new Set(['A', 'B']);
let assigned;
const snapshot = () => ({ text: JSON.stringify({ free: [...free], assigned }) });

const environment = {
  instructions: 'Return dispatch A or dispatch B for a free bay. Return done after assignment.',
  async observe() {
    return snapshot();
  },

  async watch({ round, ended, invalidate }) {
    // Simulate one external event while the first request is in flight.
    if (round !== 1) return { status: 'quiet' };
    await delay(250);
    if (ended.aborted) return { status: 'quiet' };
    free.delete('A');
    console.log('  Adapter    Bay A is now occupied by another truck.');
    invalidate();
    return { status: 'stale', observation: snapshot() };
  },

  parse(text) {
    if (text === 'done') return [{ op: 'done' }];
    const match = /^dispatch ([AB])$/.exec(text);
    if (!match) throw new InvalidPlan('Choose dispatch A, dispatch B or done.');
    return [{ op: 'dispatch', bay: match[1] }];
  },

  isInput: ({ op }) => op === 'dispatch',
  async execute([{ op, bay }]) {
    if (op === 'done' && assigned)
      return { status: 'done', steps: [], message: 'Confirmed assignment to bay ' + assigned + '.' };

    // Recheck at dispatch even when the watcher saw no changes.
    if (assigned || !free.has(bay)) return { status: 'stale', steps: [], observation: snapshot() };
    free.delete(bay);
    assigned = bay;
    console.log('  Action     Dispatched to bay ' + bay + '.');
    return { status: 'ok', steps: [op], observation: snapshot() };
  },
};

// A scripted model makes the race reproducible without a network or API key.
async function model({ text, signal }) {
  const state = JSON.parse(text);
  if (state.assigned) return { text: 'done' };
  const [bay] = state.free;
  console.log('  Model      Considering bay ' + bay + '…');
  await delay(500, undefined, { signal });
  return { text: 'dispatch ' + bay };
}

const goal = 'Send one truck to a free loading bay.';
console.log('  Goal       ' + goal);
const result = await runAgent({
  goal,
  environment,
  model,
  rounds: 3,
  onEvent(event) {
    if (event.op === 'response' && event.status === 'stale')
      console.log('  Core       Cancelled the pending request. No input sent.');
  },
});
console.log('  Result     ' + result.message);
console.log('             ' + result.requests + ' requests · ' + result.inputs + ' input');
if (result.status !== 'done' || assigned !== 'B' || result.inputs !== 1) process.exitCode = 1;
