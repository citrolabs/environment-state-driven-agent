import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { missingCLI } from '../environments/ego/driver.js';
import { inspectKey } from './credentials.js';

// Match the native executable the driver spawns. A PATH check must never
// launch an unknown binary, start a browser or forward a credential.
export function requireEgo() {
  const name = process.platform === 'win32' ? 'ego-browser.exe' : 'ego-browser';
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, name);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return;
    } catch {
      // Missing or inaccessible entries do not prevent a later match.
    }
  }
  throw Error(missingCLI);
}

export async function loadBrowser(doctor) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 18)) throw Error('Install Node.js 22.18 or later.');
  if (doctor) console.log('OK    Node.js ' + process.versions.node);
  try {
    const runtime = await import('./browser.js');
    if (doctor) console.log('OK    Browser dependencies loaded.');
    return runtime;
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' && !error.message.includes('sharp')) throw error;
    throw Error('Cannot load browser dependencies. Run npm ci --ignore-scripts in the source checkout.', {
      cause: error,
    });
  }
}

export function diagnose({ provider, model, effort, timeoutMs, localKey }) {
  const { key, source, valid } = inspectKey(provider, localKey);
  const label = `${provider} (${model}, reasoning ${effort}, ${timeoutMs} ms timeout)`;
  if (!key) console.log('INFO  ' + label + ' will use a hidden prompt in an interactive terminal.');
  else if (valid) console.log('OK    ' + label + ' uses ' + source + ' (format only).');
  else {
    console.error('FAIL  ' + source + ' has an invalid key format.');
    process.exitCode = 1;
  }
  requireEgo();
  console.log('OK    Found ego-browser on PATH. Run ego-browser skill to check setup.');
}
