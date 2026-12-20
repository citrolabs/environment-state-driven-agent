import { runAgent } from '../core/loop.js';
import { address } from '../browser/dsl.js';
import { browserEnvironment } from '../browser/environment.js';
import { EgoDriver } from '../environments/ego/driver.js';
import { openSession, sessionRoot } from './session.js';
import { createReplay } from './replay.js';
import { listenForUpdates } from './steering.js';

export function checkBrowser(browser = 'ego') {
  if (browser === 'chrome') throw Error('Chrome is reserved for a future adapter. Choose ego.');
  if (browser !== 'ego') throw Error('Unknown browser. Choose ego.');
}

// Own the lifecycle in one place so SDK and CLI sessions can resume each other.
export async function runBrowser(options) {
  const { model, resume, goal, verified, driver, signal, rounds, onEvent } = options;
  checkBrowser(options.browser);
  if (!resume && !goal?.trim()) throw Error('A task is required.');
  if (resume && options.url) throw Error('Cannot change the starting URL on resume.');
  if (typeof model !== 'function') throw Error('A model adapter is required.');
  const url = options.url === undefined ? undefined : address(options.url);
  const directory = sessionRoot(options.directory);
  const session = openSession({ directory, goal, resume, verified, route: model.route ?? 'custom' });
  let closeListener, control;
  try {
    const replay = options.replay ? createReplay(session) : undefined;
    const config = {
      journal: session.journal,
      binding: session.binding,
      replay: replay?.dir,
      motion: options.motion,
    };
    const adapter = driver ? driver(config) : new EgoDriver(config);
    const environment = browserEnvironment(adapter, { ...options, url });
    let awaitingReceipt = false;
    if (options.listen) {
      closeListener = await listenForUpdates(session.dir, (text, flags) => control?.send(text, flags));
    }
    onEvent?.({ op: 'session', id: session.id, replay: replay?.path, listening: Boolean(closeListener) });
    try {
      const result = await runAgent({
        goal,
        environment,
        model,
        rounds,
        signal,
        resume: Boolean(resume),
        initial: session.initial,
        onReady(handle) {
          control = handle;
          options.onReady?.(handle);
        },
        // Keep opaque tab identities in the local checkpoint only. Neither
        // the model nor the replay needs an SDK handle or navigation history.
        save(state) {
          awaitingReceipt = state.executing;
          session.save({
            ...state,
            tabTrail: adapter instanceof EgoDriver ? adapter.session?.trail : undefined,
          });
        },
        trace: replay,
        onEvent(event) {
          if (event.op === 'execute') awaitingReceipt = false;
          // A worker can confirm individual inputs before a takeover interrupts
          // the batch. Only the missing receipt needs a journal read.
          if (event.op === 'stop' && awaitingReceipt) {
            try {
              event.inputs += session
                .read()
                .filter((row) => row.state === 'sent' && Number(row.request) === event.round).length;
            } catch {
              // Keep the last known count and the original error if the journal is incomplete.
            }
          }
          session.record(event);
          onEvent?.(event);
        },
      });
      if (result.status === 'done') session.finish();
      else session.record({ state: result.status, elapsed: result.elapsed });
      return { ...result, id: session.id, replay: replay?.path };
    } finally {
      replay?.render();
    }
  } finally {
    closeListener?.();
    session.close();
  }
}
