import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const render = (overlay,cwd) => execFileSync('kubectl',['kustomize','deploy/'+overlay],{cwd,encoding:'utf8'});

test('overlays link config hashes and restrict all deployments', () => {
  for (const env of ['kind','live']) {
    const yaml = render(env);
    for (const text of ['kind: Deployment','kind: Service\n','readOnlyRootFilesystem: true',
      'automountServiceAccountToken: false','allowPrivilegeEscalation: false',
      'runAsNonRoot: true','type: RuntimeDefault','livenessProbe:', 'readinessProbe:'])
      assert.equal(yaml.split(text).length-1,3,text);
    for (const name of ['targets','prometheus-config']) {
      const hashes = yaml.match(new RegExp(name+'-[a-z0-9]{10}', 'g'));
      assert.equal(hashes.length,2);
      assert.equal(hashes[0],hashes[1]);
    }
    assert.equal(yaml.split('kind: NetworkPolicy').length-1,6);
    assert.doesNotMatch(yaml,/LoadBalancer|NodePort|:latest/);
    if (env === 'kind') assert.equal(yaml.split('image: pulsewatch:dev').length-1,2);
    else assert.equal(yaml.split('image: ghcr.io/ayoubgourstane04/pulsewatch-sre').length-1,2);
  }
});

test('promotion rejects mutable tags and pins both workloads idempotently', t => {
  const cwd = mkdtempSync(join(tmpdir(),'pulsewatch-'));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  cpSync('deploy',join(cwd,'deploy'),{recursive:true});
  const promote = resolve('scripts/promote.mjs');
  assert.equal(spawnSync(process.execPath,[promote,'latest'],{cwd}).status,1);
  const digest = 'sha256:' + 'a'.repeat(64);
  for(let i=0;i<2;i++) execFileSync(process.execPath,[promote,digest],{cwd});
  assert.equal(render('live',cwd).split('@'+digest).length-1,2);
});
