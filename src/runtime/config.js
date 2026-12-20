import { readFileSync } from 'node:fs';
import { settings } from '../models/settings.js';

// Anchor automatic discovery to this installation. An unrelated working
// directory must not silently select a different provider or credentials.
const local = new URL('../../config.local.json', import.meta.url);
const providers = ['deepseek', 'openai', 'codex'];

function load(path) {
  let text;
  try {
    text = readFileSync(path ?? local, 'utf8');
  } catch (error) {
    if (path === undefined && error.code === 'ENOENT') return {};
    throw Error('Cannot read configuration. Check the file path and permissions.', { cause: error });
  }
  try {
    return JSON.parse(text);
  } catch {
    // JSON syntax errors can quote the line containing an API key.
    throw Error('Invalid configuration JSON. Check the file against config.example.json.');
  }
}

function checkFields(section, allowed) {
  if (
    !section ||
    typeof section !== 'object' ||
    Array.isArray(section) ||
    Object.keys(section).some((key) => !allowed.includes(key))
  )
    throw Error('Invalid configuration. Check the fields in config.example.json.');
}

// Select the provider first. A CLI override must switch the model and key together.
export function resolveConfig({ config, provider, model, effort, timeoutMs }) {
  const file = load(config);
  checkFields(file, ['defaultProvider', ...providers]);
  for (const name of providers) {
    const entry = file[name];
    if (entry === undefined) continue;
    checkFields(entry, ['model', 'effort', 'timeoutMs', ...(name === 'codex' ? [] : ['apiKey'])]);
    if (entry.apiKey !== undefined && typeof entry.apiKey !== 'string')
      throw Error(name + '.apiKey must be a string.');
    if (entry.model !== undefined && (typeof entry.model !== 'string' || !entry.model.trim()))
      throw Error(name + '.model must be a nonempty string.');
    settings(name, { ...entry, model: entry.model?.trim() });
  }
  const { defaultProvider = 'deepseek' } = file;
  const selected = provider ?? defaultProvider;
  if (!providers.includes(selected)) throw Error('Choose provider deepseek, openai or codex.');
  const entry = file[selected];
  const id = (model ?? entry?.model)?.trim();
  const options = settings(selected, {
    model: id,
    effort: effort ?? entry?.effort,
    timeoutMs: timeoutMs ?? entry?.timeoutMs,
  });
  return { provider: selected, ...options, localKey: entry?.apiKey };
}
