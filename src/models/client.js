import { retryableHttp, timedModel } from './settings.js';
import { encode } from './messages.js';
import { timedJSON } from './transport.js';

const count = (n) => Number.isSafeInteger(n) && n >= 0;

function readUsage(raw) {
  const input = raw?.input_tokens ?? raw?.prompt_tokens;
  const output = raw?.output_tokens ?? raw?.completion_tokens;
  const total = raw?.total_tokens ?? input + output;
  if (!count(total)) return;
  const cached =
    raw.input_tokens_details?.cached_tokens ??
    raw.prompt_cache_hit_tokens ??
    raw.prompt_tokens_details?.cached_tokens;
  return {
    total,
    ...(count(input) && { input }),
    ...(count(output) && { output }),
    ...(count(cached) && cached <= input && { cached }),
  };
}

export function chatReply(data, effort = 'none') {
  const first = data?.choices?.[0];
  if (first?.message?.refusal || first?.finish_reason === 'content_filter')
    throw Error('The model declined this request.');
  if (first?.message?.tool_calls || (effort === 'none' && first?.message?.reasoning_content))
    throw Error('Unexpected tool or reasoning content.');
  if (!['stop', 'length'].includes(first?.finish_reason)) throw Error('Unexpected chat completion status.');
  return { text: first.message?.content ?? '', truncated: first.finish_reason === 'length' };
}

// Keep provider text, credentials and opaque transport errors out of diagnostics.
export function client({
  apiKey,
  settings,
  fetch: send = globalThis.fetch,
  url,
  params,
  responses,
  decode,
  files,
  price,
}) {
  if (!apiKey?.trim()) throw Error('An API key is required.');
  const request = timedModel(settings, async (input, signal) => {
    const { network = {} } = input;
    const start = performance.now();
    signal.throwIfAborted();
    const prepared = files ? await files.prepare(input, signal, network, start) : input;
    const body = encode(prepared, params, responses);
    let response, data;
    try {
      ({ response, data } = await timedJSON(
        send,
        url,
        {
          method: 'POST',
          headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
          body,
          redirect: 'error',
          signal,
        },
        network,
        start,
      ));
    } catch {
      signal.throwIfAborted();
      throw Object.assign(Error('Model request failed (transport).'), { kind: 'transport', retry: true });
    }
    if (!response.ok) {
      const status = response.status;
      const delay = Number(response.headers.get('retry-after')) * 1000;
      throw Object.assign(
        Error(
          status === 401
            ? 'Authentication failed. Check your API key.'
            : 'Model request failed (HTTP ' + status + ').',
        ),
        {
          kind: 'http',
          http: status,
          retry: retryableHttp(status),
          delay: Number.isFinite(delay) ? delay : 0,
        },
      );
    }
    const usage = readUsage(data?.usage);
    if (usage && price) {
      const cost = price(data.usage, Number.isFinite(data.created) ? data.created * 1000 : Date.now());
      if (cost) usage.costNanoCny = cost.costNanoCny;
    }
    try {
      const reply = decode(data, settings.effort);
      if (typeof reply.text !== 'string') throw Error('Expected a text response.');
      return { ...reply, usage };
    } catch (error) {
      throw Object.assign(error, { usage });
    }
  });
  if (files) Object.assign(request, { prefetch: files.prefetch, close: files.close });
  request.route = url + '#' + params.model;
  return request;
}
