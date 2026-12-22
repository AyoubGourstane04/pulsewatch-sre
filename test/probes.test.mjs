import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {fork} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {configure, monitor, probe, metrics} from '../src/monitor.mjs';

test('reject unsafe labels, malformed targets and overlapping timing', () => {
  for (const spec of [null, {}, [], {a:'file:///tmp'}, {a:'http://user:pw@example.org'},
    {'a"':'http://localhost'}, {a:'garbage'}]) {
    assert.throws(() => configure({TARGETS:JSON.stringify(spec)}));
  }
  assert.throws(() => configure({TARGETS:'{"a":"https://example.org"}', TIMEOUT_MS:'5000'}));
});

async function fixture(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('reject redirects, bound timeouts, classify transport failures', async t => {
  let requests = 0;
  const url = await fixture(t, (req, res) => {
    requests++;
    if (req.url === '/hang') return;
    if (req.url === '/reset') return req.socket.destroy();
    res.writeHead(302, {Location:'/elsewhere'}).end();
  });
  const check = (path, ms = 1000) => probe(url + path, ms, new AbortController().signal);
  assert.equal((await check('/')).outcome, 'http');
  assert.equal(requests, 1);
  assert.equal((await check('/hang', 80)).outcome, 'timeout');
  assert.equal((await check('/reset')).outcome, 'network');
});

test('parallel targets have independent metrics and URL-free logs', async t => {
  const url = await fixture(t, (req, res) => res.writeHead(req.url === '/' ? 204 : 404).end());
  const logs = [];
  const app = monitor({targets:{api:url, web:url + '/private'}, interval:5000, timeout:1000},
    line => logs.push(line));
  t.after(app.close);
  assert.equal(app.ready(), false);
  await app.start();
  assert.equal(app.ready(), true);
  assert.match(metrics(app.rows), /success\{target="api"\} 1/);
  assert.match(metrics(app.rows), /failures_total\{target="web"\} 1/);
  assert.equal(logs.length, 2);
  assert.doesNotMatch(logs.join(''), /private|127\.0/);
});

test('live process survives outage and recovers', {timeout:12000}, async t => {
  let status = 200;
  const url = await fixture(t, (_, res) => res.writeHead(status).end());
  const child = fork(new URL('../src/main.mjs', import.meta.url), [], {env:{
    ...process.env, PORT:'0', HOST:'127.0.0.1', TARGETS:JSON.stringify({cart:url}),
    INTERVAL_MS:'350', TIMEOUT_MS:'250'
  }});
  t.after(() => { if (child.connected) child.disconnect(); });
  const [port] = await once(child, 'message');
  const get = (path, method='GET') => fetch('http://127.0.0.1:' + port + path, {method});
  for (status of [200,503,200]) {
    let last;
    for (let i=0; i<30; i++) {
      last = (await (await get('/api/status')).json()).rows[0].history.at(-1);
      if (last?.status === status) break;
      await delay(75);
    }
    assert.equal(last?.status, status);
    assert.equal((await get('/readyz')).status, 200);
    assert.ok((await (await get('/metrics')).text()).includes('pulsewatch_success{target="cart"} ' + Number(status === 200)));
  }
  for (const path of ['/','/board.js','/board.css','/healthz']) assert.equal((await get(path)).status, 200);
  assert.equal((await get('/probe?url=foo')).status,404);
  assert.equal((await get('/', 'POST')).status,405);
  const exited = once(child, 'exit');
  child.disconnect();
  assert.deepEqual(await exited, [0,null]);
});
