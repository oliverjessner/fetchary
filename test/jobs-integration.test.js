'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const api = require('../src');

async function site(t, handler) {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, headers: request.headers });
    response.setHeader('content-type', 'text/html');
    handler(request, response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

test('library jobs snapshot client/domain/task options and stream existing results with stable work identities', async t => {
  const fixture = await site(t, (_request, response) => response.end('<title>Company</title><p>hello@example.test</p>'));
  const client = api.createExtractor({ mode:'http', allowPrivateNetwork:true, profiles:['mobile-1','desktop-1'],
    headers:{'x-config':'original'}, domainOptions:{'127.0.0.1':{profile:'mobile-2'}} });
  const options = {urls:[fixture.url,`${fixture.url}/second`],extract:['metadata','emails'],concurrency:2,
    metadata:{projectId:'before'}};
  const job = client.createJob(options);
  assert.equal(fixture.requests.length,0); assert.equal(job.status,'created'); assert.equal(client.getJob(job.id),job);
  options.urls[0] = 'https://invalid.example/'; options.extract[0] = 'text'; options.metadata.projectId = 'after';
  client.configure({headers:{'x-config':'new'},profile:'desktop-3',domainOptions:undefined});
  const events = [];
  job.subscribe(event => events.push(event));
  const completion = job.start(); assert.equal(job.start(),completion);
  const summary = await completion;
  assert.equal(summary.status,'completed'); assert.equal(summary.total,4); assert.equal(summary.completed,4);
  assert.equal(summary.failed,0); assert.equal(summary.cancelled,0);
  const starts = events.filter(event=>event.type==='taskStarted');
  assert.deepEqual(starts.map(event=>event.data.inputIndex),[0,0,1,1]);
  assert.deepEqual(starts.map(event=>event.data.extractionType),['metadata','emails','metadata','emails']);
  assert.equal(new Set(starts.map(event=>event.taskId)).size,4);
  const results = events.filter(event=>event.type==='result');
  assert.equal(results.length,4);
  for (const event of results) {
    assert.equal(event.data.result.profile.id,'mobile-2'); assert.equal(event.data.result.type,event.data.extractionType);
    assert.equal(event.data.result.cache.ttlMs,0);
  }
  assert.ok(fixture.requests.every(request=>request.headers['x-config']==='original'));
  assert.equal(job.metadata.projectId,'before');
  assert.ok(!JSON.stringify(job.getStatus()).includes('x-config')); assert.ok(!JSON.stringify(summary).includes('hello@example.test'));
  for (const event of events.filter(event=>event.type==='progress')) {
    const p = event.data.progress;
    assert.equal(p.total,p.pending+p.running+p.completed+p.failed+p.cancelled);
  }
  assert.equal((await client.extractText(fixture.url)).profile.id,'desktop-3');
});

test('jobs share the owning profile manager without introducing capture rotations inside analyse', async t => {
  const fixture = await site(t, (request, response) => {
    if (request.url.endsWith('.svg')) {response.setHeader('content-type','image/svg+xml');response.end('<svg width="32" height="32"></svg>');}
    else response.end('<title>Analysis</title><link rel="icon" href="/icon.svg"><p>hello@example.test</p>');
  });
  const client = api.createExtractor({mode:'http',allowPrivateNetwork:true,profiles:['mobile-1','desktop-1','tablet-1']});
  const job = client.createJob({tasks:[{url:fixture.url,extract:['analyse','metadata']}],concurrency:1});
  const results = []; job.on('result',event=>results.push(event.data.result));
  const summary = await job.start(); assert.equal(summary.completed,2);
  assert.equal(results[0].type,'analyse'); assert.equal(results[0].profile.id,'mobile-1');
  for (const result of Object.values(results[0].results)) if (result) assert.equal(result.profile.id,'mobile-1');
  assert.equal(results[1].profile.id,'desktop-1');
  assert.equal((await client.extractText(fixture.url)).profile.id,'tablet-1');
});

test('registry retains a bounded number of terminal jobs and supports explicit cleanup without removing active jobs', async () => {
  const client = api.createExtractor({maxCompletedJobs:1});
  const created = client.createJob({urls:[],extract:['text']});
  assert.throws(()=>client.removeJob(created.id),api.FetcharyValidationError);
  const first = client.createJob({urls:[],extract:['text']}); await first.start();
  const second = client.createJob({urls:[],extract:['text']}); await second.start();
  assert.equal(client.getJob(first.id),undefined); assert.equal(client.getJob(second.id),second);
  const list = client.listJobs(); list[0].status='changed'; assert.equal(created.status,'created');
  assert.equal(client.clearJobs(),1); assert.equal(client.listJobs().length,1);
  assert.equal(client.removeJob('missing'),false);
  await created.cancel(); assert.equal(client.removeJob(created.id),true);
  const zero = api.createExtractor({maxCompletedJobs:0}); const discarded=zero.createJob({urls:[],extract:['text']});
  await discarded.start(); assert.equal(zero.listJobs().length,0); assert.equal(discarded.status,'completed');
  for (const maxCompletedJobs of [-1,1.5,'100',Infinity]) assert.throws(()=>api.createExtractor({maxCompletedJobs}),api.FetcharyValidationError);
  assert.throws(()=>client.configure({maxCompletedJobs:2}),api.FetcharyValidationError);
});

test('operational failures are serialized safely, URL secrets are redacted and other tasks continue', async t => {
  const fixture = await site(t, (request,response) => {
    if (request.url.startsWith('/restricted')) {response.writeHead(403);response.end('Restricted');}
    else response.end('<title>Success</title>');
  });
  const client = api.createExtractor({mode:'http',allowPrivateNetwork:true,profileRotation:'off',headers:{Authorization:'Bearer private-header-value'}});
  const job = client.createJob({urls:[`${fixture.url}/restricted?token=private-url-value#private-fragment`,`${fixture.url}/ok`],extract:['metadata']});
  const events = []; job.subscribe(event=>events.push(event));
  const summary = await job.start();
  assert.equal(summary.status,'completed'); assert.equal(summary.completed,1); assert.equal(summary.failed,1);
  const failure = events.find(event=>event.type==='taskFailed');
  assert.equal(failure.data.error.status,403); assert.equal(failure.data.error.retryable,false);
  const lifecycle = JSON.stringify(events.filter(event=>event.type!=='result'));
  for (const secret of ['private-header-value','private-url-value','private-fragment']) assert.ok(!lifecycle.includes(secret));
  assert.ok(!JSON.stringify(job.getTasks()).includes('private-url-value'));
});

test('job cancellation propagates through active HTTP cleanup and never dispatches pending work', async t => {
  let received;
  const started = new Promise(resolve=>{received=resolve;});
  let connectionClosed;
  const closed = new Promise(resolve=>{connectionClosed=resolve;});
  const fixture = await site(t, (request,response) => {
    response.on('close',connectionClosed); response.write('<main>'); received();
  });
  const client = api.createExtractor({mode:'http',allowPrivateNetwork:true});
  const controller = new AbortController();
  const job = client.createJob({urls:[fixture.url,`${fixture.url}/pending`],extract:['text'],signal:controller.signal});
  const results = [];job.on('result',event=>results.push(event));
  const pending = job.start(); await started; controller.abort(new Error('private cancellation reason'));
  const summary = await pending; await closed;
  assert.equal(summary.status,'cancelled'); assert.equal(summary.cancelled,2); assert.equal(summary.failed,0);
  assert.equal(fixture.requests.length,1); assert.equal(results.length,0);
  assert.ok(!JSON.stringify(summary).includes('private cancellation reason'));
});

test('jobs preserve private-network restrictions and explicit TLS policy', async t => {
  let requests=0;
  const client = api.createExtractor({mode:'http',fetch:async()=>{requests++;return new Response('<title>Private</title>');}});
  const job = client.createJob({urls:['http://127.0.0.1:9/'],extract:['metadata']});
  const summary = await job.start(); assert.equal(summary.failed,1); assert.equal(requests,0);
  const fixture = name=>fs.readFileSync(path.join(__dirname,'fixtures/tls',name),'utf8');
  const server = https.createServer({key:fixture('leaf-key.pem'),cert:fixture('selfsigned.pem')},(_request,response)=>{
    requests++;response.end('<title>TLS fixture</title>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const secure = api.createExtractor({mode:'http',allowPrivateNetwork:true});
  const tlsJob=secure.createJob({tasks:[
    {url:`https://127.0.0.1:${server.address().port}`,extract:['metadata'],options:{insecure:false}},
    {url:`https://127.0.0.1:${server.address().port}`,extract:['metadata'],options:{insecure:true}},
  ]});
  const tlsSummary=await tlsJob.start();assert.equal(tlsSummary.completed,1);assert.equal(tlsSummary.failed,1);assert.equal(requests,1);
});

test('result notifications preserve Buffer payloads and are isolated between consumers', async () => {
  const client = api.createExtractor({mode:'http',allowPrivateNetwork:true,profileRotation:'off',fetch:async url=>new Response(
    url.endsWith('.svg')?'<svg width="32" height="32"></svg>':'<link rel="icon" href="/icon.svg">',
    {headers:{'content-type':url.endsWith('.svg')?'image/svg+xml':'text/html'}})});
  const job=client.createJob({urls:['https://fixture.test/'],extract:['favicon'],options:{binary:true}});
  let observed;
  job.on('result',event=>{assert.ok(Buffer.isBuffer(event.data.result.data));event.data.result.data.fill(0);});
  job.on('result',event=>{observed=event.data.result.data;});
  const summary=await job.start();assert.equal(summary.completed,1);assert.ok(Buffer.isBuffer(observed));assert.match(observed.toString(),/^<svg/);
});

test('job cancellation signals bypass capture reuse without changing ordinary client cache contents', async () => {
  let requests=0;
  const client=api.createExtractor({mode:'http',allowPrivateNetwork:true,profileRotation:'off',fetch:async()=>{
    requests++;return new Response('<main class="chosen">Chosen</main><p>Other</p>',{headers:{'content-type':'text/html'}});
  }});
  const url='https://job-cache.example.test/';
  await client.extractText(url);
  const job=client.createJob({tasks:[{url,extract:['selector'],options:{selector:'.chosen'}}]});
  let result;job.on('result',event=>{result=event.data.result;});
  assert.equal((await job.start()).completed,1);assert.deepEqual(result.data.values,['Chosen']);assert.equal(result.cache.ttlMs,0);
  assert.equal(requests,2);assert.equal((await client.extractText(url)).cache.hit,true);assert.equal(requests,2);
});

test('structured-data result streams safely preserve source keys named constructor, prototype and __proto__', async () => {
  const source='{"@type":"Thing","constructor":"source value","prototype":{"name":"ordinary data"},"__proto__":{"jobPolluted":true}}';
  const client=api.createExtractor({mode:'http',allowPrivateNetwork:true,fetch:async()=>new Response(
    `<script type="application/ld+json">${source}</script>`,{headers:{'content-type':'text/html'}})});
  const job=client.createJob({urls:['https://structured.example.test/'],extract:['structured-data']});
  let result;let warnings=0;
  job.on('result',event=>{result=event.data.result;});job.on('warning',()=>{warnings++;});
  const summary=await job.start();assert.equal(summary.completed,1);assert.equal(warnings,0);
  assert.ok(result);assert.deepEqual(result.data.jsonLd[0],JSON.parse(source));
  assert.equal({}.jobPolluted,undefined);
});
