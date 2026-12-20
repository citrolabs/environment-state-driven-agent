import { client, chatReply } from './client.js';
import { fileStore } from './files.js';
import { flashPricing } from './flash-cost.js';

export function deepseek({ apiKey, model = 'deepseek-flash', files = true, fetch = globalThis.fetch } = {}) {
  return client({
    apiKey,
    fetch,
    url: 'https://api.deepseek.com/chat/completions',
    files: files ? fileStore(apiKey, fetch) : undefined,
    params: { model, thinking: { type: 'disabled' }, stream: false, max_tokens: 4096 },
    price: model === 'deepseek-flash' ? flashPricing : undefined,
    decode: chatReply,
  });
}
