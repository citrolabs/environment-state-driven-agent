import { settings } from './settings.js';
import { client, chatReply } from './client.js';
import { fileStore } from './files.js';
import { flashPricing } from './flash-cost.js';

export function deepseek({ apiKey, files = true, fetch = globalThis.fetch, ...options } = {}) {
  const config = settings('deepseek', options);
  const { model, effort } = config;
  const thinking =
    effort === 'none'
      ? { thinking: { type: 'disabled' } }
      : { thinking: { type: 'enabled' }, reasoning_effort: effort };
  return client({
    settings: config,
    apiKey,
    fetch,
    url: 'https://api.deepseek.com/chat/completions',
    files: files ? fileStore(apiKey, fetch, config.timeoutMs) : undefined,
    params: { model, ...thinking, stream: false, max_tokens: 4096 },
    price: model === 'deepseek-flash' ? flashPricing : undefined,
    decode: chatReply,
  });
}
