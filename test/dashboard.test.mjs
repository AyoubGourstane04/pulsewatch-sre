import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('dashboard renders failure history and removes stale data when disconnected', async () => {
  const node = () => ({
    children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; }
  });
  const sync = node(), section = node();
  let retry, online = true;
  const body = {fresh:true,rows:[{name:'checkout',checks:2,failures:1,history:[
    {outcome:'ok',ms:12,at:1},{outcome:'http',status:503,ms:4,at:2}
  ]}]};
  await runInNewContext(readFileSync('src/board.js','utf8'), {
    document:{createElement:node,querySelector:key=>key==='#sync'?sync:section},
    setTimeout:fn=>{retry=fn;}, AbortSignal,
    fetch:async()=>{ if (!online) throw Error(); return {json:async()=>body}; }
  });
  const [title,strip,details] = section.children[0].children;
  assert.equal(title.children[1].textContent,'Failed · 503');
  assert.equal(strip.children.length,60);
  assert.equal(strip.children.at(-1).className,'bad');
  assert.equal(details.children[2].textContent,'50.00% success');
  online = false;
  await retry();
  assert.equal(section.children.length,0);
  assert.match(sync.textContent,/unreachable/);
});
