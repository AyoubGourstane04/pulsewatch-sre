import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';

const owner = 'AyoubGourstane04';
const repo = owner + '/pulsewatch-sre';
const description = 'Synthetic HTTP monitoring on Kubernetes with Prometheus outage drills, Flux GitOps and AWS EKS infrastructure';
const topics = ['devops','kubernetes','gitops','fluxcd','prometheus','synthetic-monitoring',
  'github-actions','amazon-eks','cloudformation','nodejs','docker','trivy'];
const read = (cmd,...args) => execFileSync(cmd,args,{encoding:'utf8'}).trim();
const run = (cmd,...args) => execFileSync(cmd,args,{stdio:'inherit'});
const bundle = 'pulsewatch-sre.bundle';
if (!existsSync(bundle)) throw Error('Run from the prepared directory containing ' + bundle);
run('git','bundle','verify',bundle);
const [commit] = read('git','bundle','list-heads',bundle,'refs/heads/main').split(' ');
if (!/^[0-9a-f]{40}$/.test(commit)) throw Error('Missing bundled main branch');
if (process.argv[2] === '--check') {
  console.log({repo,description,topics,commit});
  process.exit(0);
}
if (read('gh','api','user','--jq','.login').toLowerCase() !== owner.toLowerCase())
  throw Error('Switch GitHub CLI to ' + owner);
if (read('git','branch','--show-current') !== 'main' || read('git','remote'))
  throw Error('Expected initial main branch without remotes');
const head = read('git','branch','--list','main');
if (!head) {
  if (read('git','ls-files')) throw Error('Unexpected staged files');
  run('git','fetch',bundle,'refs/heads/main');
  run('git','update-ref','refs/heads/main',commit,'0'.repeat(40));
  run('git','read-tree',commit);
}
if (read('git','rev-parse','HEAD') !== commit || read('git','status','--porcelain'))
  throw Error('Local project differs from the verified snapshot. Review changes before publishing.');
run('gh','repo','create',repo,'--public','--description',description);
run('git','remote','add','origin','https://github.com/' + repo + '.git');
run('git','-c','credential.helper=','-c','credential.helper=!gh auth git-credential','push','-u','origin','main');
run('gh','repo','edit',repo,'--add-topic',topics.join(','));
run('gh','repo','view',repo,'--json','url,visibility,repositoryTopics,defaultBranchRef');
