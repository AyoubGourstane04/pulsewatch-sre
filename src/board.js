const sync = document.querySelector('#sync');
function element(tag, text, style = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = style;
  return node;
}
function card({name, checks, failures, history}, fresh) {
  const sample = history.at(-1);
  const panel = element('article', '');
  const title = element('div', '');
  const label = !fresh ? 'Waiting for fresh checks' : sample.outcome === 'ok'
    ? 'Healthy' : 'Failed · ' + (sample.status || sample.outcome);
  title.append(element('h2', name), element('b', label, label === 'Healthy' ? 'ok' : ''));
  const strip = element('div', '', 'strip');
  for (let k = -60; k < 0; k++) {
    const s = history.at(k);
    const bar = element('i', '', !s ? '' : s.outcome === 'ok' ? 'ok' : 'bad');
    if (s) bar.title = new Date(s.at).toLocaleTimeString() + ' · ' + s.outcome + ' · ' + s.ms + ' ms';
    strip.append(bar);
  }
  const details = element('div', '');
  for (const fact of [checks + ' checks', failures + ' failed',
    checks ? (100 * (checks - failures) / checks).toFixed(2) + '% success' : 'No samples',
    sample ? sample.ms + ' ms last probe' : '']) details.append(element('small', fact));
  panel.append(title, strip, details);
  return panel;
}
async function refresh() {
  try {
    const response = await fetch('/api/status', {signal: AbortSignal.timeout(4000)});
    const {rows, fresh} = await response.json();
    document.querySelector('section').replaceChildren(...rows.map(row => card(row, fresh)));
    sync.textContent = 'Updated ' + new Date().toLocaleTimeString();
  } catch {
    document.querySelector('section').replaceChildren();
    sync.textContent = 'Monitor unreachable. Retrying…';
  }
  setTimeout(refresh, 2000);
}
refresh();
