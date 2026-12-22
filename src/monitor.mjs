import { performance } from 'node:perf_hooks';

export function configure(env) {
  const targets = JSON.parse(env.TARGETS ?? '{}');
  if (!targets || typeof targets !== 'object' || Array.isArray(targets)
      || Object.keys(targets).length < 1 || Object.keys(targets).length > 32)
    throw Error('TARGETS must map 1-32 names to URLs');
  for (const [name, value] of Object.entries(targets)) {
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name) || typeof value !== 'string')
      throw Error('Invalid target');
    const url = URL.parse(value);
    if (!url || !['http:', 'https:'].includes(url.protocol)
        || url.username || url.password || url.hash)
      throw Error('Expected HTTP(S) URL without credentials or fragment');
  }
  const interval = Number(env.INTERVAL_MS ?? 5000);
  const timeout = Number(env.TIMEOUT_MS ?? 2000);
  if (![interval, timeout].every(Number.isSafeInteger) || timeout < 50
      || interval < 250 || timeout >= interval || interval > 300000)
    throw Error('Invalid probe timing');
  return {targets, interval, timeout};
}

export async function probe(url, timeout, stop) {
  const start = performance.now();
  const deadline = AbortSignal.timeout(timeout);
  let status = 0, outcome;
  try {
    const response = await fetch(url, {
      redirect: 'manual', signal: AbortSignal.any([deadline, stop]),
      headers: {'user-agent': 'Pulsewatch/1.0'}
    });
    status = response.status;
    outcome = response.ok ? 'ok' : 'http';
    await response.body?.cancel();
  } catch {
    outcome = deadline.aborted ? 'timeout' : 'network';
  }
  return {status, outcome, ms: Math.round(performance.now() - start), at: Date.now()};
}

export function monitor({targets, timeout, interval}, log = console.log) {
  const stop = new AbortController();
  const rows = Object.entries(targets).map(([name]) =>
    ({name, checks: 0, failures: 0, history: []}));
  let timer;
  async function cycle() {
    await Promise.all(rows.map(async row => {
      const sample = await probe(targets[row.name], timeout, stop.signal);
      if (stop.signal.aborted) return;
      row.checks++;
      if (sample.outcome !== 'ok') row.failures++;
      row.history = [...row.history.slice(-59), sample];
      log(JSON.stringify({target: row.name, ...sample}));
    }));
    if (!stop.signal.aborted) timer = setTimeout(cycle, interval);
  }
  return {
    rows, start: cycle,
    ready: () => rows.every(row => Date.now() - row.history.at(-1)?.at < 3 * interval),
    close() { stop.abort(); clearTimeout(timer); }
  };
}

export function metrics(rows) {
  const definitions = [
    ['success', 'gauge', 'Last response was HTTP 2xx.', (_, s) => Number(s.outcome === 'ok')],
    ['duration_seconds', 'gauge', 'Last probe duration.', (_, s) => s.ms / 1000],
    ['last_check_timestamp_seconds', 'gauge', 'Last completed probe.', (_, s) => s.at / 1000],
    ['checks_total', 'counter', 'Completed checks.', r => r.checks],
    ['failures_total', 'counter', 'Failed checks.', r => r.failures]
  ];
  return definitions.map(([key, type, help, value]) => {
    const id = 'pulsewatch_' + key;
    const samples = rows.filter(r => r.checks).map(r =>
      id + '{target="' + r.name + '"} ' + value(r, r.history.at(-1)));
    return ['# HELP ' + id + ' ' + help, '# TYPE ' + id + ' ' + type, ...samples].join('\n');
  }).join('\n') + '\n';
}
