'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const modulePath = require.resolve('../src/capture/linkedin');

async function child(directory, mode = 'ok') {
  const script = `
    const {createLinkedInCoordinator}=require(process.argv[1]);
    const lane=createLinkedInCoordinator();
    const mode=process.argv[3];
    lane.configure({stateDir:process.argv[2],minIntervalMs:30,windowMs:1000,requestsPerWindow:100,maxAttempts:1,maxElapsedMs:mode==='blocked'?100:10000});
    const events=[];
    lane.createOperation().request('https://www.linkedin.com/in/example',undefined,async()=>{
      events.push({start:Date.now()});
      await new Promise(resolve=>setTimeout(resolve,80));
      events[0].finish=Date.now();
      return {url:'https://www.linkedin.com/in/example',status:mode==='limit'?429:200,headers:new Headers(mode==='limit'?{'retry-after':'60'}:{}),body:''};
    }).then(()=>console.log(JSON.stringify({events})),error=>console.log(JSON.stringify({events,linkedin:error.linkedin})));`;
  const result = await run(process.execPath, ['-e', script, modulePath, directory, mode], { timeout: 15000 });
  return JSON.parse(result.stdout);
}

test('independent processes share request leases, concurrency and spacing', { timeout: 20000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fetchary-linkedin-process-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const results = await Promise.all(Array.from({ length: 3 }, () => child(directory)));
  const requests = results.flatMap(result => result.events).sort((a, b) => a.start - b.start);
  assert.equal(requests.length, 3);
  for (let i = 1; i < requests.length; i++) {
    assert.ok(requests[i].start >= requests[i - 1].finish, 'one shared in-flight request across processes');
    assert.ok(requests[i].start - requests[i - 1].start >= 30);
  }
  const state = JSON.parse(await fs.readFile(path.join(directory, 'linkedin-web.json'), 'utf8'));
  assert.equal(Object.keys(state.leases).length, 0);
  assert.doesNotMatch(JSON.stringify(state), /example|cookie|authorization|token=/);
});

test('a process restart retains Retry-After and makes zero affected requests', { timeout: 20000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fetchary-linkedin-restart-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const first = await child(directory, 'limit');
  assert.equal(first.linkedin.state, 'rate_limited'); assert.equal(first.events.length, 1);
  const restarted = await child(directory, 'blocked');
  assert.equal(restarted.events.length, 0); assert.equal(restarted.linkedin.state, 'rate_limited');
  assert.ok(restarted.linkedin.retryAt >= first.linkedin.retryAt);
});

test('corrupt persistent state fails closed instead of silently clearing a cooldown', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fetchary-linkedin-corrupt-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, 'linkedin-web.json'), '{broken');
  const result = await child(directory);
  assert.equal(result.events.length, 0);
});
