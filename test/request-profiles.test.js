'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const api = require('../src');
const { createProfileManager, profileManagerOption } = require('../src/profiles');

async function site(t, handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ path: req.url, headers: req.headers });
    res.setHeader('content-type', 'text/html');
    if (handler) return handler(req, res);
    res.end('<main>Readable content</main>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}
const base = { mode: 'http', allowPrivateNetwork: true };

test('default clients complete the thirteen-profile cycle and own independent cursors', async t => {
  const fixture = await site(t);
  const client = api.createExtractor(base);
  const other = api.createExtractor(base);
  const expected = ['notebook-1','notebook-2','notebook-3','desktop-1','desktop-2','desktop-3',
    'mobile-1','mobile-2','mobile-3','tablet-1','tablet-2','tablet-3','fetchary-native','notebook-1'];
  const profiles = [];
  for (let i = 0; i < expected.length; i++) profiles.push((await client.extractText(fixture.url)).profile.id);
  assert.deepEqual(profiles, expected);
  assert.equal((await other.extractText(fixture.url)).profile.id, 'notebook-1');
  assert.equal(fixture.requests.length, 14); // A full cycle reuses only the matching first capture.
  const hit = await client.extractText(fixture.url, { profile: 'notebook-1' });
  assert.equal(hit.cache.hit, true);
  assert.equal(hit.profile.rotation, 'off');
  hit.profile.viewport.width = 1;
  assert.equal((await client.extractText(fixture.url, { profile: 'notebook-1' })).profile.viewport.width, 1280);
});

test('concurrent extractions reserve profiles once, never deduplicating different configurations', async t => {
  const fixture = await site(t);
  const client = api.createExtractor({ ...base, profiles: ['mobile-1','desktop-1'] });
  const results = await Promise.all(Array.from({length: 10}, () => client.extractText(fixture.url)));
  assert.deepEqual(results.map(result => result.profile.id), Array.from({length:10}, (_, i) => i % 2 ? 'desktop-1' : 'mobile-1'));
  assert.equal(fixture.requests.length, 2);
  assert.equal(client.getCacheStats().deduplicated, 8);
  assert.ok(fixture.requests.every(request => /Fetchary|fetchary/.test(request.headers['user-agent'])));
});

test('HTTP headers and redirects use the selected profile while caller settings take precedence', async t => {
  const fixture = await site(t, (req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, {location:'/final'}); res.end(); }
    else res.end('<main>Finished</main>');
  });
  const profile = { id:'custom-http', locale:'de-AT', headers:{'Accept-Language':'de-AT,de;q=0.9','x-device':'profile'},
    viewport:{width:900,height:600}, userAgent:'fetchary/custom' };
  const client = api.createExtractor({ ...base, profile });
  const result = await client.extractText(`${fixture.url}/redirect`, { headers:{'x-device':'caller'}, userAgent:'fetchary/caller' });
  assert.equal(result.profile.id, 'custom-http');
  assert.equal(result.profile.rotation, 'off');
  assert.ok(result.profile.ignored.includes('viewport'));
  assert.equal(result.captureMode, 'http');
  for (const request of fixture.requests) {
    assert.equal(request.headers['user-agent'], 'fetchary/caller');
    assert.equal(request.headers['x-device'], 'caller');
    assert.equal(request.headers['accept-language'], 'de-AT,de;q=0.9');
  }
  const headerUA = await client.extractText(fixture.url, { headers:{'User-Agent':'fetchary/header'} });
  assert.equal(headerUA.profile.id, 'custom-http');
  assert.equal(fixture.requests.at(-1).headers['user-agent'], 'fetchary/header');
});

test('all analysis sections and auxiliary resources share one profile reservation', async t => {
  const fixture = await site(t, (req, res) => {
    if (req.url === '/site.webmanifest') { res.setHeader('content-type','application/manifest+json'); res.end('{"icons":[{"src":"/icon.svg"}]}'); }
    else if (req.url === '/icon.svg') { res.setHeader('content-type','image/svg+xml'); res.end('<svg width="64" height="64"></svg>'); }
    else if (req.url === '/style.css') { res.setHeader('content-type','text/css'); res.end('body{background-image:url(/photo.png)}'); }
    else res.end('<html lang="en"><head><title>Example</title><link rel="manifest" href="/site.webmanifest"><link rel="stylesheet" href="/style.css"></head><body><p>hello@example.test</p><a href="/guide.pdf">Guide</a><a href="https://github.com/example">GitHub</a><img src="/photo.png"><script type="application/ld+json">{"@type":"Article","name":"Example"}</script></body></html>');
  });
  const client = api.createExtractor({ ...base, profiles:['mobile-2','desktop-3'] });
  const result = await client.analyse(fixture.url);
  assert.equal(result.profile.id, 'mobile-2');
  assert.equal(Object.keys(result.results).length, 11);
  for (const section of Object.values(result.results)) if (section) assert.equal(section.profile.id, 'mobile-2');
  assert.equal(result.diagnostics.profile.id, 'mobile-2');
  assert.equal(fixture.requests.filter(request => request.path === '/').length, 1);
  assert.ok(fixture.requests.some(request => request.path === '/site.webmanifest'));
  assert.ok(fixture.requests.some(request => request.path === '/style.css'));
  assert.equal(new Set(fixture.requests.map(request => request.headers['user-agent'])).size, 1);
  assert.equal((await client.extractText(fixture.url)).profile.id, 'desktop-3');
});

test('profile configuration, domain overrides and per-call overrides are snapshotted', async t => {
  const fixture = await site(t);
  const profile = { id:'mutable-input', viewport:{width:640,height:480}, headers:{'x-profile':'original'} };
  const rules = {'127.0.0.1':{profile:{id:'domain-profile',viewport:{width:800,height:600},headers:{'x-profile':'domain'}}}};
  const client = api.createExtractor({ ...base, profile, domainOptions: rules });
  profile.viewport.width = 1; profile.headers['x-profile'] = 'mutated';
  rules['127.0.0.1'].profile.viewport.width = 1;
  const domain = await client.extractText(fixture.url);
  assert.equal(domain.profile.id, 'domain-profile'); assert.equal(domain.profile.viewport.width, 800);
  const override = await client.extractText(fixture.url, { profile:'mobile-1' });
  assert.equal(override.profile.id, 'mobile-1');
  client.configure({domainOptions:undefined});
  const original = await client.extractText(fixture.url);
  assert.equal(original.profile.viewport.width, 640);
  assert.equal(fixture.requests.at(-1).headers['x-profile'], 'original');
  client.configure({profiles:['desktop-1','mobile-2'], profileRotation:'round-robin'});
  assert.equal((await client.extractText(fixture.url)).profile.id, 'desktop-1');
  client.configure({profile:'tablet-1'});
  assert.equal((await client.extractText(fixture.url)).profile.id, 'tablet-1');
});

test('cache hashes effective inline profile settings and refreshes changed stored profiles', async t => {
  const fixture = await site(t);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'fetchary-profile-cache-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const profile = {id:'same-id',viewport:{width:800,height:600},locale:'en-US'};
  const client = api.createExtractor(base);
  assert.equal((await client.extractText(fixture.url,{profile})).cache.hit,false);
  assert.equal((await client.extractText(fixture.url,{profile})).cache.hit,true);
  for (const patch of [{viewport:{width:801,height:600}},{locale:'de-AT'},{headers:{'x-layout':'new'}},{deviceScaleFactor:2}]) {
    assert.equal((await client.extractText(fixture.url,{profile:{...profile,...patch}})).cache.hit,false);
  }
  await api.createProfile({id:'stored',viewport:{width:900,height:600}},{profileDir:directory});
  const stored = api.createExtractor({...base,profile:'stored',[profileManagerOption]:createProfileManager({profileDir:directory})});
  const first = await stored.extractText(fixture.url);
  await api.updateProfile('stored',{viewport:{width:1200,height:800}},{profileDir:directory});
  const changed = await stored.extractText(fixture.url);
  assert.equal(first.profile.viewport.width,900); assert.equal(changed.profile.viewport.width,1200); assert.equal(changed.cache.hit,false);
});

test('authenticated operations default to native, allow fixed profiles and reject active rotation before fetching', async t => {
  const fixture = await site(t);
  const client = api.createExtractor(base);
  const auth = {headers:{Authorization:'Bearer fixture-secret'}};
  const native = await client.extractText(fixture.url,auth);
  assert.equal(native.profile.id,'fetchary-native'); assert.equal(native.profile.rotation,'off');
  assert.ok(!JSON.stringify(native).includes('fixture-secret'));
  const fixed = await client.extractText(fixture.url,{...auth,profile:'mobile-1'});
  assert.equal(fixed.profile.id,'mobile-1');
  for (const extra of [{profiles:['mobile-1']},{profileRotation:'round-robin'},{profileRotation:'random'}]) {
    await assert.rejects(client.extractText(fixture.url,{...auth,...extra}),api.FetcharyValidationError);
  }
  assert.equal(fixture.requests.length,2);
});

test('failed access restrictions and aborted requests never select a replacement profile', async t => {
  const fixture = await site(t, (_req,res) => {res.writeHead(429,{'Retry-After':'60'});res.end('Limited');});
  const client = api.createExtractor({...base,profiles:['mobile-1','desktop-1']});
  await assert.rejects(client.extractText(fixture.url),error => error.status === 429);
  assert.equal(fixture.requests.length,1);
  await assert.rejects(client.extractText(fixture.url),error => error.status === 429);
  assert.equal(fixture.requests.length,2);
  assert.notEqual(fixture.requests[0].headers['user-agent'],fixture.requests[1].headers['user-agent']);
  const controller = new AbortController();controller.abort();
  await assert.rejects(client.extractText(fixture.url,{signal:controller.signal}),api.FetcharyFetchError);
  assert.equal(fixture.requests.length,2);
});

test('avatar metadata keeps request profiles separate from the extracted social identity', async () => {
  const client = api.createExtractor({ ...base, profile:'mobile-2', fetch:async url => new Response(
    url.endsWith('.svg') ? '<svg width="64" height="64"></svg>' : '<div class="h-card"><img class="avatar-user" src="/avatar.svg"></div>',
    {headers:{'content-type':url.endsWith('.svg') ? 'image/svg+xml' : 'text/html'}}) });
  const result = await client.extractProfilePicture('https://github.com/example');
  assert.equal(result.profile.id,'mobile-2'); assert.equal(result.data.profile,'example'); assert.equal(result.socialProfile,'example');
});
