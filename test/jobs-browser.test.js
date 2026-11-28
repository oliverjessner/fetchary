'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const api = require('../src');

async function site(t, html) {
  const requests=[];
  const server=http.createServer((request,response)=>{
    requests.push({url:request.url,headers:request.headers});
    response.setHeader('content-type','text/html');response.end(html);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  return {url:`http://127.0.0.1:${server.address().port}/`,requests};
}

test('browser and auto jobs preserve profiles, rendering and isolated contexts and finish after cleanup', async t=>{
  const fixture=await site(t,'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><script>document.querySelector("#app").textContent=`Width ${innerWidth}; previous ${localStorage.getItem("old")}`;localStorage.setItem("old","secret");document.cookie="old=secret";</script>');
  let launches=0;let closes=0;let contextCloses=0;
  const client=api.createExtractor({mode:'auto',allowPrivateNetwork:true,waitAfterLoad:0,timeout:15000,
    profiles:['mobile-1','desktop-1'],launchBrowser:async options=>{
      launches++;const browser=await require('../test-support/browser.cjs').launch(options);
      const close=browser.close.bind(browser);browser.close=async()=>{await close();closes++;};
      const create=browser.createBrowserContext.bind(browser);browser.createBrowserContext=async()=>{
        const context=await create();const close=context.close.bind(context);context.close=async()=>{await close();contextCloses++;};return context;
      };return browser;
    }});
  const job=client.createJob({tasks:[{url:fixture.url,extract:['text']},{url:fixture.url,extract:['text'],options:{mode:'browser'}}]});
  const results=[];job.on('result',event=>results.push(event.data.result));
  const summary=await job.start();
  assert.equal(summary.completed,2);assert.equal(summary.failed,0);
  assert.equal(results[0].profile.id,'mobile-1');assert.equal(results[1].profile.id,'desktop-1');
  assert.equal(results[0].captureMode,'browser');assert.equal(results[1].captureMode,'browser');
  assert.match(results[0].data,/Width 390; previous null/);assert.match(results[1].data,/Width 1920; previous null/);
  assert.equal(launches,2);assert.equal(closes,2);assert.equal(contextCloses,2);
  assert.equal(fixture.requests.filter(request=>request.url==='/').length,4);
});

test('cancelling a running browser job closes its page, context and process before resolving', async t=>{
  const fixture=await site(t,'<main>Ready</main>');
  let started;const navigated=new Promise(resolve=>{started=resolve;});
  let browserClosed=false;let contextClosed=false;let pageClosed=false;
  const client=api.createExtractor({mode:'browser',allowPrivateNetwork:true,waitAfterLoad:'10s',timeout:15000,
    launchBrowser:async options=>{
      const browser=await require('../test-support/browser.cjs').launch(options);
      const close=browser.close.bind(browser);browser.close=async()=>{await close();browserClosed=true;};
      const create=browser.createBrowserContext.bind(browser);browser.createBrowserContext=async()=>{
        const context=await create();const close=context.close.bind(context);context.close=async()=>{try {await close();} finally {contextClosed=true;}};
        const newPage=context.newPage.bind(context);context.newPage=async()=>{
          const page=await newPage();const close=page.close.bind(page);page.close=async()=>{try {await close();} finally {pageClosed=true;}};
          const goto=page.goto.bind(page);page.goto=async(...args)=>{const result=await goto(...args);started();return result;};return page;
        };return context;
      };return browser;
    }});
  const job=client.createJob({urls:[fixture.url,`${fixture.url}pending`],extract:['text']});
  const completion=job.start();await navigated;assert.equal(job.cancel(),completion);
  const summary=await completion;
  assert.equal(summary.status,'cancelled');assert.equal(summary.cancelled,2);assert.equal(summary.failed,0);
  assert.ok(browserClosed);assert.ok(contextClosed);assert.ok(pageClosed);
  assert.equal(fixture.requests.filter(request=>request.url==='/').length,2);
});

test('saved-session jobs retain native authentication, isolate origins and never publish cookie configuration', async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'fetchary-job-session-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const url='https://account.example.test/';const secret='private-saved-session';
  await require('../src/auth/sessions').saveSession('account',{version:1,origin:new URL(url).origin,savedAt:new Date().toISOString(),
    cookies:[{name:'session',value:secret,domain:'account.example.test',path:'/',secure:true,httpOnly:true,expires:-1}]},{sessionDir:directory});
  const headers=[];
  const client=api.createExtractor({mode:'http',allowPrivateNetwork:true,session:'account',sessionDir:directory,
    fetch:async(_url,init)=>{headers.push(init.headers);return new Response('<title>Account</title>',{headers:{'content-type':'text/html'}});}});
  const job=client.createJob({urls:[url,'https://other.example.test/'],extract:['metadata']});
  const events=[];job.subscribe(event=>events.push(event));
  const summary=await job.start();assert.equal(summary.completed,1);assert.equal(summary.failed,1);
  assert.equal(headers.length,1);assert.equal(headers[0].cookie,`session=${secret}`);
  const result=events.find(event=>event.type==='result').data.result;
  assert.equal(result.profile.id,'fetchary-native');assert.equal(result.profile.rotation,'off');assert.equal(result.cache.ttlMs,0);
  assert.ok(!JSON.stringify(events).includes(secret));assert.ok(!JSON.stringify(job.getStatus()).includes(directory));
});
