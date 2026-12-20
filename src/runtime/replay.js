import { existsSync, mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const escape = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const ms = (n) => (Number.isFinite(n) ? n + ' ms' : '—');

function timing({ ms: total, network: n = {} }) {
  // The interval before headers includes network transit and server queueing.
  // Keep it distinct from local encoding and never label it pure inference.
  const upload = n.uploadMs ?? 0;
  const phases = [['Image upload', n.uploadMs]];
  if (Number.isFinite(n.sentMs)) {
    phases.push(
      ['Encode', n.encodeMs - upload],
      ['Connect', n.sendStartMs - n.encodeMs],
      ['Send', n.sentMs - n.sendStartMs],
      ['Wait', n.headersMs - n.sentMs],
      ['Read', n.readMs - n.headersMs],
    );
  } else phases.push(['Request', total - upload]);
  return phases
    .filter(([, value]) => Number.isFinite(value) && value >= 0)
    .map(([name, value]) => `<span>${name} <b>${ms(value)}</b></span>`)
    .join('');
}

function section(round, data, dir) {
  const { request, response = {}, execute = {}, invalid, reply, dispatch } = data;
  // A completed model call says nothing about the subsequent input.
  const incomplete = dispatch?.state === 'sending' ? 'unconfirmed' : 'interrupted';
  const fallback = response.status && response.status !== 'ok' ? response.status : incomplete;
  const status = execute.status ?? (invalid ? 'invalid' : fallback);
  const detail = {
    unconfirmed: 'No receipt for step ' + dispatch?.step + '. Check the page before resuming.',
    interrupted: 'Execution did not return a result.',
    steered: 'New user instruction. Confirmed steps · ' + (execute.steps?.join(' → ') || 'none'),
    back_unavailable: 'Skipped back. No previous history entry or verified source tab.',
  }[status];
  const images = request.frames.map(({ id, width, height }) => {
    const file = `${id}.model.webp`;
    if (!existsSync(join(dir, file))) return '<p>Model input image unavailable</p>';
    return `<a href="${file}"><img loading="lazy" width="${width}" height="${height}" alt="Model input frame ${id}" src="${file}"></a>`;
  });
  const checks = (execute.checks ?? []).map((check) => {
    const link = (file, label) => (existsSync(join(dir, file)) ? ` · <a href="${file}">${label}</a>` : '');
    const passed = check.reviewed ? 'reviewed' : 'passed';
    const label =
      check.reason ?? (check.identityOnly ? 'page and viewport verified (pixel check skipped)' : passed);
    return `<li>Step ${check.step} · ${escape(label)} · ${ms(check.age)}
      ${link(check.frame + '.png', 'Raw')}${link(check.frame + '.heat.png', 'Motion')}</li>`;
  });
  const details = checks.length
    ? `<details><summary>Preflight checks</summary><ul>${checks.join('')}</ul></details>`
    : '';
  return `<article id="r${round}">
    <header><a href="#r${round}">#${round}</a><strong>${escape(status)}</strong>
      <span>Model ${ms(response.ms)} · Execution ${ms(execute.ms)}</span>
    </header>
    <div class="shots">${images.join('')}</div>
    <div class="detail">
      <div class="time">${timing(response)}</div>
      <pre>${escape(reply?.text ?? 'No accepted response')}</pre>
      <p>${escape(invalid?.reason ?? detail ?? (execute.steps ?? []).join(' → '))}</p>
      ${details}
    </div>
  </article>`;
}

// Replay is deliberately opt-in. Render untrusted model output as escaped
// text, without loading external resources or running scripts.
export function createReplay(session) {
  const dir = join(session.dir, 'replay');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'index.html');
  return {
    dir,
    path,
    async request(_round, frames) {
      await Promise.all(
        frames.map((f) => writeFile(join(dir, f.id + '.model.webp'), f.webp, { mode: 0o600 })),
      );
    },
    reply(round, text) {
      writeFileSync(join(dir, round + '.json'), JSON.stringify({ text }), { mode: 0o600 });
    },
    render() {
      const rows = session.read();
      const readReply = (round) => {
        const file = join(dir, round + '.json');
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
      };
      const turns = new Map();
      for (const row of rows) {
        if (row.op === 'request' && row.round)
          turns.set(row.round, { request: row, reply: readReply(row.round) });
        else if (turns.has(row.round) && ['response', 'execute', 'invalid'].includes(row.op))
          turns.get(row.round)[row.op] = row;
        else if (row.state === 'sending' || row.state === 'sent') {
          const turn = turns.get(Number(row.request));
          if (turn) turn.dispatch = row;
        }
      }
      copyFileSync(fileURLToPath(new URL('./replay.css', import.meta.url)), join(dir, 'replay.css'));
      const elapsed = rows.findLast((r) => r.elapsed != null)?.elapsed ?? 0;
      const html = `<!doctype html><html lang="en"><head>
        <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'self'">
        <title>ESDA · ${session.id}</title><link rel="stylesheet" href="replay.css">
      </head><body><main><small>ESDA / LOCAL REPLAY</small><h1>Session ${session.id}</h1>
        <p>${turns.size} model attempts · ${(elapsed / 1000).toFixed(2)} s</p>
        ${[...turns].map(([round, data]) => section(round, data, dir)).join('\n')}
      </main></body></html>`;
      writeFileSync(path, html, { mode: 0o600 });
    },
  };
}
