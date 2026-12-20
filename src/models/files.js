import { createHash } from 'node:crypto';

import { retryableHttp } from './settings.js';

const endpoint = 'https://api.deepseek.com/files';
const concurrency = 3;

function uploadError(http) {
  const message = 'DeepSeek image upload failed' + (http ? ' HTTP ' + http : '');
  return Object.assign(Error(message), {
    kind: 'upload',
    http,
    retry: !http || retryableHttp(http),
  });
}

// One store per invocation. Only marked model images enter it. Neither the
// digest nor the server's file handle is written to the session or replay.
export function fileStore(key, request, timeoutMs) {
  const headers = { authorization: 'Bearer ' + key };
  const cache = new Map(),
    owned = new Set(),
    digests = new WeakMap();
  const stop = new AbortController();
  // Share a bounded queue across speculative checkpoints and resumed history.
  const lanes = Array.from({ length: concurrency }, () => Promise.resolve());
  function schedule(fn) {
    const task = lanes.shift().then(fn);
    lanes.push(task.catch(() => {}));
    return task;
  }

  async function upload(bytes, signal) {
    signal.throwIfAborted();
    const body = new FormData();
    body.append('purpose', 'user_data');
    body.append('expires_after[anchor]', 'created_at');
    body.append('expires_after[seconds]', '3600');
    body.append('file', new Blob([bytes], { type: 'image/webp' }), 'frame.webp');
    const response = await request(endpoint, { method: 'POST', headers, body, redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw uploadError(response.status);
    }
    const { id } = await response.json();
    if (typeof id !== 'string' || !/^file-[a-zA-Z0-9_-]{1,220}$/.test(id)) throw uploadError();
    owned.add(id);
    return id;
  }

  async function lookup(frame, signal, stats) {
    const bytes = frame.webp;
    if (!digests.has(bytes)) digests.set(bytes, createHash('sha256').update(bytes).digest('hex'));
    const digest = digests.get(bytes);
    let entry = cache.get(digest);
    if (!entry || (!entry.ready && entry.signal.aborted)) {
      // A checkpoint starts under the task signal before a decision exists.
      // Its first consumer below also binds it to the decision's cancellation.
      const cancel = new AbortController();
      const active = AbortSignal.any([signal, stop.signal, cancel.signal]);
      entry = { signal: active, background: !stats, cancel };
      cache.set(digest, entry);
      entry.promise = schedule(async () => {
        try {
          const started = performance.now();
          const id = await upload(bytes, AbortSignal.any([active, AbortSignal.timeout(timeoutMs)]));
          entry.ms = Math.round(performance.now() - started);
          entry.ready = true;
          return id;
        } catch (error) {
          if (cache.get(digest) === entry) cache.delete(digest);
          // Transport and JSON errors can contain credentials or server text.
          throw uploadError(error?.kind === 'upload' ? error.http : undefined);
        }
      });
    } else if (stats && !entry.background) {
      stats.reused++;
      return entry.promise;
    }
    if (!stats) return entry.promise;
    stats.uploads++;
    stats.uploadBytes += bytes.length;
    const abort = () => entry.cancel.abort();
    if (entry.background) {
      entry.background = false;
      stats.prefetched++;
      signal.addEventListener('abort', abort, { once: true });
    }
    try {
      const id = await entry.promise;
      // File request durations overlap each other and browser actions. Only
      // the separate uploadMs clock belongs on the sequential timing bar.
      stats.fileMs += entry.ms;
      return id;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  async function prepare(args, signal, stats, start) {
    const batch = new AbortController();
    const active = AbortSignal.any([signal, batch.signal]);
    Object.assign(stats, { uploads: 0, reused: 0, uploadBytes: 0, prefetched: 0, fileMs: 0 });
    const elapsed = () => Math.round(performance.now() - start);
    // The controller can report cancellation before fetch rejects.
    const cancel = () => {
      stats.totalMs = stats.uploadMs = elapsed();
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      const frames = (list) =>
        Promise.all(
          list.map(async (frame) => ({
            ...frame,
            fileId: await lookup(frame, active, stats),
          })),
        );
      const [history, current] = await Promise.all([
        Promise.all(
          (args.history ?? []).map(async (turn) => ({ ...turn, frames: await frames(turn.frames) })),
        ),
        frames(args.frames),
      ]);
      signal.throwIfAborted();
      stats.uploadMs = elapsed();
      return { ...args, history, frames: current };
    } catch (error) {
      batch.abort();
      if (stats.totalMs == null) cancel();
      signal.throwIfAborted();
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  async function close() {
    // Stop queued uploads before taking the final list of acknowledged IDs.
    stop.abort();
    await Promise.all(lanes);
    cache.clear();
    const signal = AbortSignal.timeout(5000);
    const count = owned.size;
    await Promise.all(
      [...owned].map((id) =>
        schedule(async () => {
          try {
            signal.throwIfAborted();
            const res = await request(endpoint + '/' + id, {
              method: 'DELETE',
              headers,
              signal,
              redirect: 'error',
            });
            if (res.status === 404 || (res.ok && (await res.json()).deleted === true)) owned.delete(id);
            else await res.body?.cancel();
          } catch {
            // Expiration handles unknown outcomes, including interrupted uploads.
          }
        }),
      ),
    );
    return { count, failed: owned.size };
  }

  return { prepare, close, prefetch: (frame, signal) => lookup(frame, signal).catch(() => {}) };
}
