import { stripVTControlCharacters } from 'node:util';

export function report(event) {
  const { op, round, status, ms, network: n } = event;
  if (op === 'response') {
    const upload = n?.uploadMs == null ? '' : ' · upload ' + n.uploadMs + ' ms · reused ' + n.reused;
    console.error('#' + round + ' · model ' + status + ' · ' + ms + ' ms' + upload);
  } else if (op === 'execute') {
    console.error(
      '  ' + (event.steps.join(' → ') || 'no steps executed') + ' · ' + status + ' · ' + ms + ' ms',
    );
  } else if (op === 'steer') console.error(event.replaced ? '  Goal replaced.' : '  User update received.');
  else if (op === 'invalid') console.error('  Rejected · ' + event.reason);
  else if (op === 'retry') console.error('  Retry in ' + event.delay + ' ms');
}

export function summarize({ requests, inputs, elapsed, tokens: t }) {
  const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');
  const lines = [
    count(requests, 'request') + ' · ' + count(inputs, 'input') + ' · ' + (elapsed / 1000).toFixed(3) + ' s',
  ];
  if (t.reported)
    lines.push(
      t.total +
        ' tokens (' +
        (t.input ?? '?') +
        ' in, ' +
        (t.output ?? '?') +
        ' out) · ' +
        t.reported +
        '/' +
        requests +
        ' requests reported',
    );
  else if (requests) lines.push('Token usage unavailable · 0/' + requests + ' requests reported');
  if (t.cacheInput) lines.push('Input cache hit rate ' + ((100 * t.cached) / t.cacheInput).toFixed(2) + '%');
  if (t.priced)
    lines.push(
      'Estimated cost CNY ' +
        (t.costNanoCny / 1e9).toFixed(8) +
        ' · ' +
        t.priced +
        '/' +
        requests +
        ' requests priced',
    );
  else if (requests) lines.push('Estimated cost unavailable · 0/' + requests + ' requests priced');
  return lines.join('\n');
}

export const printable = (value) => stripVTControlCharacters(String(value));
