// The watcher and model share a deadline, but have independent stop signals.
// When the adapter invalidates a snapshot, the core cancels the pending
// request. A late response cannot override the replacement state.
export async function infer(model, args, watch, interrupt) {
  const cancel = new AbortController();
  const ended = new AbortController();
  const signal = AbortSignal.any([args.signal, cancel.signal, interrupt]);
  // End sampling cooperatively even if the provider ignores cancellation.
  const finished = AbortSignal.any([ended.signal, interrupt, args.signal]);
  const start = performance.now();
  const duration = () => Math.round(performance.now() - start);
  // The worker may spend another few captures preparing a replacement.
  // Cancel the request as soon as the first notification arrives.
  let cancelledAt;
  const invalidate = () => {
    cancelledAt ??= duration();
    cancel.abort();
  };
  // The model can finish while the watcher is draining. Retain its counters
  // even if the reply is discarded, without waiting for a cancelled call.
  let usage;
  const pending = (async () => {
    try {
      signal.throwIfAborted();
      const reply = await model({ ...args, signal });
      usage = reply.usage;
      return { reply, ms: duration(), usage };
    } catch (error) {
      usage = error?.usage;
      return { error, ms: duration(), usage };
    } finally {
      ended.abort();
    }
  })();
  if (watch) {
    // Avoid launching a browser worker for an immediate, scripted reply.
    await Promise.resolve();
    if (!finished.aborted) {
      try {
        const event = await watch(finished, invalidate);
        if (event.status !== 'quiet' || cancel.signal.aborted) {
          invalidate();
          // A prior invalidation is final, even if a watcher then reports quiet.
          return { event: event.status === 'quiet' ? { status: 'stale' } : event, ms: cancelledAt, usage };
        }
      } catch (error) {
        invalidate();
        return { watchError: error, ms: cancelledAt, usage };
      }
    }
  }
  if (!finished.aborted)
    await new Promise((resolve) => finished.addEventListener('abort', resolve, { once: true }));
  return interrupt.aborted || args.signal.aborted ? { ms: duration(), usage } : pending;
}
