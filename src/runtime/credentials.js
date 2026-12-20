import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

// The length floor catches obvious fragments. Only the provider can verify a key.
const keyFormat = /^sk-[A-Za-z0-9_-]{16,}$/;
const retry = 'Invalid API key format. Enter the complete sk- key and try again.';

// Inspect the same source and format for both doctor and interactive runs.
export function inspectKey(provider, localKey, env = process.env) {
  const name = provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY';
  const override = env[name]?.trim();
  const key = override || localKey?.trim() || undefined;
  return { name, key, source: override ? name : provider + '.apiKey', valid: keyFormat.test(key) };
}

// Never pass a secret on the command line, persist it, or echo it in a TTY.
export async function readKey(
  provider,
  { localKey, env = process.env, input = process.stdin, output = process.stderr } = {},
) {
  const { name, key: configured, source, valid } = inspectKey(provider, localKey, env);
  let key = configured;
  delete env.OPENAI_API_KEY;
  delete env.DEEPSEEK_API_KEY;
  if (valid) return key;
  if (!input.isTTY) {
    if (!key) throw Error('Set ' + name + ', configure ' + source + ' or use an interactive terminal.');
    throw Error(source + ' must be a complete sk- key.');
  }

  // Keep the same muted reader open across retries, including accidental log pastes.
  const sink = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const reader = createInterface({ input, output: sink, terminal: true, historySize: 0 });
  const abort = new AbortController();
  reader.once('SIGINT', () => abort.abort());
  reader.once('close', () => abort.abort());
  try {
    for (;;) {
      if (key !== undefined) output.write(retry + '\n');
      output.write((provider === 'openai' ? 'OpenAI' : 'DeepSeek') + ' API key (hidden, for this run only) ');
      key = (await reader.question('', { signal: abort.signal })).trim();
      output.write('\n');
      if (keyFormat.test(key) && !reader.line) return key;
      // A multiline paste can leave its unterminated tail in the editor.
      // Clear both fields so the next key starts at an empty prompt.
      reader.line = '';
      reader.cursor = 0;
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error;
    output.write('\n');
    throw Error('Key entry cancelled.', { cause: error });
  } finally {
    reader.close();
  }
}
