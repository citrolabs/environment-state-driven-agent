import { settings } from './settings.js';
import { client, chatReply } from './client.js';

// Raw Responses JSON can include reasoning items before the assistant message.
function responseReply(data) {
  const blocks = (data?.output ?? [])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content);
  if (blocks.some((block) => block.type === 'refusal')) throw Error('The model declined this request.');
  const truncated = data?.status === 'incomplete' && data.incomplete_details?.reason === 'max_output_tokens';
  if (data?.status !== 'completed' && !truncated) throw Error('The model did not complete its response.');
  return {
    text: blocks
      .filter((b) => b.type === 'output_text')
      .map((b) => b.text)
      .join('\n'),
    truncated,
  };
}

export function openai({
  apiKey,
  api = 'responses',
  baseURL = 'https://api.openai.com/v1',
  fetch,
  ...options
} = {}) {
  const config = settings('openai', options);
  const { model, effort } = config;
  if (!['chat', 'responses'].includes(api)) throw Error('Select responses or chat.');
  const base = new URL(baseURL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    (base.protocol !== 'https:' && !(base.protocol === 'http:' && local))
  )
    throw Error('Use a trusted HTTPS endpoint or local HTTP server.');
  const responses = api === 'responses';
  const url = base.href.replace(/\/+$/, '') + (responses ? '/responses' : '/chat/completions');
  return client({
    settings: config,
    apiKey,
    fetch,
    url,
    responses,
    decode: responses ? responseReply : chatReply,
    params: {
      model,
      store: false,
      stream: false,
      ...(responses
        ? { reasoning: { effort }, max_output_tokens: 4096 }
        : { reasoning_effort: effort, max_completion_tokens: 4096 }),
    },
  });
}
