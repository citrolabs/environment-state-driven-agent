import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';

const scope = new AsyncLocalStorage();

// All offsets use one clock starting before file preparation or JSON encoding.
// Never serialize diagnostic messages: they can contain credentials and images.
export async function timedJSON(request, url, init, network, start) {
  const elapsed = () => Math.round(performance.now() - start);
  network.requestBytes = Buffer.byteLength(init.body);
  network.encodeMs = elapsed();
  let tracked;
  const listeners = [];
  const listen = (name, fn) => {
    const topic = channel('undici:' + name);
    topic.subscribe(fn);
    listeners.push(() => topic.unsubscribe(fn));
  };
  // Use async context for creation only. A pooled socket may belong to a
  // different async context, but Undici retains request identity throughout.
  listen('request:create', ({ request }) => {
    if (scope.getStore() === network) tracked = request;
  });
  for (const [event, key] of [
    ['client:sendHeaders', 'sendStartMs'],
    ['request:bodySent', 'sentMs'],
    ['request:headers', 'headersMs'],
  ]) {
    listen(event, ({ request }) => {
      if (tracked && request === tracked) network[key] ??= elapsed();
    });
  }
  // Cancellation may return control to the agent before fetch rejects.
  const finish = () => {
    if (network.totalMs != null) return;
    network.totalMs = elapsed();
    for (const remove of listeners) remove();
    init.signal.removeEventListener('abort', finish);
  };
  init.signal.addEventListener('abort', finish, { once: true });
  try {
    init.signal.throwIfAborted();
    const response = await scope.run(network, () => request(url, init));
    init.signal.throwIfAborted();
    network.headersMs ??= elapsed();
    if (Number.isInteger(response.status)) network.http = response.status;
    if (!response.ok) {
      await response.body?.cancel();
      return { response };
    }
    const text = await response.text();
    init.signal.throwIfAborted();
    network.readMs = elapsed();
    network.responseBytes = Buffer.byteLength(text);
    return { response, data: JSON.parse(text) };
  } finally {
    finish();
  }
}
