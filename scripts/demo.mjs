import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';

const host = '127.0.0.1';
let down = false;
const target = createServer((req, res) => {
  res.writeHead(down ? 503 : 200);
  res.end();
}).listen(0, host);
await once(target, 'listening');
const monitor = fork(new URL('../src/main.mjs', import.meta.url), [], {env: {
  ...process.env, HOST:host, PORT:'8080', INTERVAL_MS:'1500', TIMEOUT_MS:'900',
  TARGETS:JSON.stringify({checkout: 'http://' + host + ':' + target.address().port})
}});
monitor.on('exit', code => process.exit(code ?? 0));
monitor.once('message', () => console.log('Open http://127.0.0.1:8080 • Enter toggles outage • Ctrl+C quits'));
process.stdin.on('data', () => { down = !down; console.log(down ? 'Returning 503' : 'Restored'); });
process.once('SIGINT', () => monitor.disconnect());
