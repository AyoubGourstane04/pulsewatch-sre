import {readFileSync, writeFileSync} from 'node:fs';
const digest = process.argv[2];
if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw Error('Supply the full published sha256 digest');
const file = 'deploy/live/kustomization.yaml';
const current = readFileSync(file, 'utf8');
if (!/^    (newTag|digest): /m.test(current)) throw Error('Missing image selector');
writeFileSync(file, current.replace(/^    (newTag|digest): .*$/m, '    digest: ' + digest));
