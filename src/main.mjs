import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {configure, monitor, metrics} from './monitor.mjs';

const port = Number(process.env.PORT ?? 8080);
const demo = process.argv[2] === 'target';
const app = demo ? null : monitor(configure(process.env));
const assets = new Map(['index.html','board.js','board.css'].map(name =>
  [name, readFileSync(new URL(name, import.meta.url))]));

const server = createServer((req, res) => {
  function send(code, body, type = 'text/plain') {
    res.writeHead(code, {'Content-Type': type + '; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; object-src 'none'"});
    res.end(body);
  }
  if (!['GET','HEAD'].includes(req.method)) return send(405, 'Method not allowed');
  if (req.url === '/healthz') return send(200, 'ok');
  if (demo) return req.url === '/checkout' ? send(200, 'available') : send(404, 'missing');
  switch (req.url) {
    case '/readyz': return app.ready() ? send(200, 'ready') : send(503, 'waiting');
    case '/metrics': return send(200, metrics(app.rows), 'text/plain; version=0.0.4');
    case '/api/status': return send(200, JSON.stringify({fresh:app.ready(), rows:app.rows}), 'application/json');
    case '/': return send(200, assets.get('index.html'), 'text/html');
    case '/board.js': return send(200, assets.get('board.js'), 'text/javascript');
    case '/board.css': return send(200, assets.get('board.css'), 'text/css');
    default: return send(404, 'missing');
  }
});
server.requestTimeout = 10000;
server.headersTimeout = 5000;
server.listen(port, process.env.HOST ?? '0.0.0.0', () => {
  process.send?.(server.address().port);
  app?.start();
});
function shutdown() {
  app?.close();
  server.close();
  setTimeout(() => process.exit(1), 8000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
process.once('disconnect', shutdown);
