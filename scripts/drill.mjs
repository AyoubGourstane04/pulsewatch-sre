import {execFileSync, spawn} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {createInterface} from 'node:readline';

const cluster = 'pulsewatch';
const context = 'kind-' + cluster;
const run = (cmd,...args) => execFileSync(cmd,args,{stdio:'inherit'});
const k = (...args) => run('kubectl','--context',context,'-n','pulsewatch',...args);
const scale = (name,n) => k('scale','deployment/'+name,'--replicas='+n);
let port, failure;
async function query(path) {
  const response = await fetch('http://127.0.0.1:' + port + '/api/v1/' + path,
    {signal:AbortSignal.timeout(3000)});
  if (!response.ok) throw Error(response.statusText);
  return (await response.json()).data;
}
async function expectState(expected) {
  const end = Date.now() + 120000;
  let last;
  while (Date.now() < end) {
    if (failure) throw failure;
    if (port) {
      try {
        const {alerts} = await query('alerts');
        const {result} = await query('query?query=pulsewatch_success');
        last = {alerts, samples:result};
        const healthy = result.length === 1 && result[0].value[1] === '1';
        if (expected ? alerts.length === 1 && alerts[0].labels.alertname === expected
            && alerts[0].state === 'firing' : healthy && alerts.length === 0) {
          console.log(new Date().toISOString(), expected ?? 'Healthy, no alerts');
          return;
        }
      } catch (e) { last = e.message; }
    }
    await wait(2000);
  }
  throw Error('Unexpected Prometheus state: ' + JSON.stringify(last));
}

run('kind','load','docker-image','pulsewatch:dev','--name',cluster);
k('apply','-f','deploy/namespace.yaml');
k('apply','-k','deploy/kind');
for (const name of ['checkout','monitor','prometheus'])
  k('rollout','status','deployment/'+name,'--timeout=180s');
const forward = spawn('kubectl',['--context',context,'-n','pulsewatch','port-forward',
  '--address','127.0.0.1','svc/prometheus',':9090'],{stdio:['ignore','pipe','inherit']});
createInterface({input:forward.stdout}).on('line', line => {
  const match = line.match(/127\.0\.0\.1:(\d+)/);
  if (match) port = match[1];
});
forward.on('exit', () => failure = Error('Port forwarding stopped'));
try {
  await expectState();
  for (const [service, alert] of [['checkout','TargetDown'],['monitor','MonitorUnavailable']]) {
    try {
      scale(service,0);
      await expectState(alert);
    } finally { scale(service,1); }
    await expectState();
  }
} catch (e) {
  k('get','pods','-o','wide');
  throw e;
} finally { forward.kill(); }
