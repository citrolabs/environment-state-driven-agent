import { spawn as startProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { requestBody } from './messages.js';
import { retryableHttp, settings, timedModel } from './settings.js';

const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

// The app server takes completed turns as Responses messages and the current
// turn as Codex input items. Use the same image budget and ordering as HTTP.
function context(input) {
  const { input: messages } = requestBody(input, {}, true);
  const current = messages
    .pop()
    .content.map((part) =>
      part.type === 'input_text'
        ? { type: 'text', text: part.text, text_elements: [] }
        : { type: 'image', url: part.image_url, detail: part.detail },
    );
  const history = messages.map(({ role, content }) => ({
    type: 'message',
    role,
    content: role === 'assistant' ? [{ type: 'output_text', text: content }] : content,
  }));
  return { current, history };
}

// One short-lived process per decision keeps cancelled and invalid turns out
// of future prompts. Codex owns the login. Never forward provider API keys.
async function exchange({ spawn, model, effort }, input, signal) {
  signal.throwIfAborted();
  const binary = process.platform === 'darwin' && existsSync(bundled) ? bundled : 'codex';
  const { HOME, PATH, CODEX_HOME, SystemRoot, USERPROFILE } = process.env;
  const child = spawn(binary, ['app-server', '--stdio'], {
    cwd: tmpdir(),
    env: { HOME, PATH, CODEX_HOME, SystemRoot, USERPROFILE, TMPDIR: tmpdir() },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout });
  const stop = () => lines.close();
  child.once('error', stop);
  child.stdin.once('error', stop);
  signal.addEventListener('abort', stop, { once: true });
  const stream = lines[Symbol.asyncIterator]();
  async function read() {
    const { value, done } = await stream.next();
    signal.throwIfAborted();
    if (done) throw Error('Codex app server unavailable. Check your Codex installation and ChatGPT login.');
    let packet;
    try {
      packet = JSON.parse(value);
    } catch {
      throw Error('Invalid Codex app server response.');
    }
    if (packet.method === 'model/rerouted') throw Error('Codex switched models. The reply was discarded.');
    if (packet.method && packet.id != null) throw Error('Unexpected Codex tool or approval request.');
    return packet;
  }
  // Each method runs at most once and in order, so its name is a unique RPC ID.
  function send(method, params, id) {
    signal.throwIfAborted();
    child.stdin.write(JSON.stringify({ method, params, id }) + '\n');
  }
  async function rpc(method, params) {
    send(method, params, method);
    for (;;) {
      const packet = await read();
      if (packet.id !== method) continue;
      if (packet.error) throw Error('Codex rejected ' + method + '. Check app server compatibility.');
      return packet.result;
    }
  }

  let usage;
  try {
    await rpc('initialize', {
      clientInfo: { name: 'esda', title: 'ESDA', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    send('initialized');
    const { account } = await rpc('account/read', { refreshToken: false });
    if (account?.type !== 'chatgpt') throw Error('Sign in to Codex with ChatGPT to use --provider codex.');
    const thread = await rpc('thread/start', {
      model,
      modelProvider: 'openai',
      allowProviderModelFallback: false,
      config: { model_reasoning_effort: effort },
      ephemeral: true,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      isolatedDynamicTools: true,
      dynamicTools: [],
      environments: [],
      baseInstructions: input?.instructions || 'Use only the supplied observations.',
      developerInstructions: 'Reply with one browser DSL batch. Use only the provided messages and images.',
    });
    if (
      !thread.isolatedDynamicTools ||
      !thread.thread?.ephemeral ||
      !thread.thread.id ||
      thread.model !== model ||
      thread.modelProvider !== 'openai' ||
      thread.reasoningEffort !== effort
    )
      throw Error(`Codex must confirm an isolated ${model} thread with effort ${effort}.`);
    if (!input) return; // Doctor stops before submitting a model turn.

    const threadId = thread.thread.id;
    const { history, current } = context(input);
    if (history.length) await rpc('thread/inject_items', { threadId, items: history });
    await rpc('turn/start', { threadId, effort, input: current });
    let text, reasoning;
    for (;;) {
      const { method, params } = await read();
      if (method === 'item/completed' && params.item.type === 'agentMessage') text = params.item.text;
      if (method === 'thread/tokenUsage/updated') {
        const last = params.tokenUsage.last;
        reasoning = last.reasoningOutputTokens;
        usage = {
          total: last.totalTokens,
          input: last.inputTokens,
          output: last.outputTokens,
          cached: last.cachedInputTokens,
        };
      }
      if (method !== 'turn/completed') continue;
      if (params.turn.status !== 'completed' || typeof text !== 'string') {
        // Only the structured status is safe to expose. Provider messages may contain task data.
        const failure = params.turn.error?.codexErrorInfo?.httpConnectionFailed;
        if (failure) {
          const http = failure.httpStatusCode;
          throw Object.assign(Error('Codex connection failed.'), {
            kind: 'transport',
            http,
            retry: http == null || retryableHttp(http),
          });
        }
        throw Error('Codex did not complete the turn. Check subscription limits and model availability.');
      }
      if (effort === 'none' && reasoning !== 0)
        throw Error('Codex did not confirm zero reasoning tokens. The reply was discarded.');
      return { text, usage };
    }
  } catch (error) {
    throw Object.assign(error, { usage });
  } finally {
    signal.removeEventListener('abort', stop);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

export function codex({ spawn = startProcess, ...options } = {}) {
  const config = { ...settings('codex', options), spawn };
  const request = timedModel(config, (input, signal) => exchange(config, input, signal));
  request.route = 'codex://chatgpt#' + config.model;
  request.check = () => request();
  return request;
}
