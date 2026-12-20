const astra = 'gpt-6.3-astra';
const terra = 'gpt-6.1-terra';
const gptEfforts = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const deepseekEfforts = ['none', 'low', 'high', 'max'];

export const retryableHttp = (status) => status === 408 || status === 429 || (status >= 500 && status < 600);

// Resolve "auto" locally so changing the model also changes the wire default.
// Never retry a rejected setting with an implicit provider default.
export function settings(provider, { model, effort = 'auto', timeoutMs = 60_000 } = {}) {
  const deepseek = provider === 'deepseek';
  if (model === undefined) model = deepseek ? 'deepseek-flash' : astra;
  if (typeof model !== 'string' || !model || /\s|^sk-/i.test(model)) throw Error('Invalid model ID.');
  if (provider === 'codex' && ![astra, terra].includes(model))
    throw Error('Choose gpt-6.3-astra or gpt-6.1-terra for Codex.');
  const isAstra = !deepseek && model === astra;
  if (effort === 'auto') effort = isAstra ? 'low' : 'none';
  if (isAstra && effort === 'none') throw Error('GPT-6.3 Astra requires effort low or higher.');
  if (!(deepseek ? deepseekEfforts : gptEfforts).includes(effort))
    throw Error('Invalid reasoning effort for ' + provider + '.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw Error('timeoutMs must be a positive integer up to 2147483647.');
  return { model, effort, timeoutMs };
}

// Let the core retry from a fresh observation. Cancellation by a watcher,
// user or overall task deadline always takes precedence over an attempt timeout.
export function timedModel({ effort, timeoutMs }, send) {
  const request = async (input) => {
    const outer = input?.signal;
    outer?.throwIfAborted();
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = outer ? AbortSignal.any([outer, deadline]) : deadline;
    try {
      const reply = await send(input, signal);
      signal.throwIfAborted();
      return reply;
    } catch (error) {
      if (outer?.aborted || !deadline.aborted) throw error;
      throw Object.assign(Error('Model request timed out after ' + timeoutMs + ' ms.'), {
        kind: 'timeout',
        retry: true,
        usage: error?.usage,
      });
    }
  };
  return Object.assign(request, { effort, timeoutMs });
}
