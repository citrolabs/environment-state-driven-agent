import { readFileSync } from 'node:fs';

// Anchor automatic discovery to this installation. An unrelated working
// directory must not silently select a different provider or credentials.
const local = new URL('../../config.local.json', import.meta.url);
const providers = ['deepseek', 'openai'];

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
export function resolveConfig({ config, provider, model }) {
  const settings = load(config);
  checkFields(settings, ['defaultProvider', ...providers]);
  for (const name of providers) {
    const entry = settings[name];
    if (entry === undefined) continue;
    checkFields(entry, ['model', 'apiKey']);
    if (entry.apiKey !== undefined && typeof entry.apiKey !== 'string')
      throw Error(name + '.apiKey must be a string.');
    if (entry.model !== undefined && (typeof entry.model !== 'string' || !entry.model.trim()))
      throw Error(name + '.model must be a nonempty string.');
  }
  const { defaultProvider = 'deepseek' } = settings;
  const selected = provider ?? defaultProvider;
  if (!providers.includes(selected)) throw Error('Choose provider openai or deepseek.');
  const entry = settings[selected];
  const id = (model ?? entry?.model)?.trim();
  // A model ID is visible in the route, progress output and recovery metadata.
  if (id !== undefined && (!id || /\s|^sk-/i.test(id))) throw Error('Invalid model ID.');
  return { provider: selected, model: id, localKey: entry?.apiKey };
}
