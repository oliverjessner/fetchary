'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { observeNativeResponses, createPostResponseCollector } = require('../src/capture/native-responses');

const profile = 'https://www.tiktok.com/@creator';
const endpoint = 'https://www.tiktok.com/api/post/item_list/?private=request-query';
const root = { status_code: 0, itemList: [{ id: '7500000000000000001', author: { uniqueId: 'creator' } }] };
const body = JSON.stringify(root);
const options = overrides => ({ url: profile, capturePostResponses: true, maxResponseBytes: 1024,
  signal: new AbortController().signal, ...overrides });

async function harness(overrides = {}, send) {
  const session = new EventEmitter();
  const commands = []; const failures = []; const metrics = []; const cache = [];
  let detached = 0;
  session.send = async (method, params) => {
    commands.push({ method, params });
    if (send) return send(method, params);
    if (method === 'Network.getResponseBody') return { body, base64Encoded: false };
  };
  session.detach = async () => { detached++; };
  const page = { createCDPSession: async () => session, setCacheEnabled: async value => cache.push(value) };
  const observer = await observeNativeResponses(page, options({ observeResource: event => metrics.push(event), ...overrides }), error => failures.push(error));
  const request = (id = 'post', values = {}) => {
    const url = values.url ?? endpoint;
    session.emit('Network.requestWillBeSent', { requestId: id, request: { url }, type: values.type ?? 'Fetch' });
    session.emit('Network.responseReceived', { requestId: id, type: values.type ?? 'Fetch', response: {
      url, status: values.status ?? 200, mimeType: values.mime ?? 'application/json', headers: values.headers ?? {},
    } });
  };
  return { observer, session, commands, failures, metrics, cache, request, detached: () => detached };
}

test('post response collector retains parsed endpoint objects without request metadata', () => {
  const collector = createPostResponseCollector(options());
  collector.add(endpoint, 200, 'application/json; charset=utf-8', Buffer.from(body));
  assert.deepEqual(collector.postResponses, [root]);
  assert.equal(JSON.stringify(collector.postResponses).includes('request-query'), false);
});

test('post response collector requires the exact HTTPS endpoint, profile and successful JSON response', () => {
  const collector = createPostResponseCollector(options());
  for (const [url, status, mime, value] of [
    ['http://www.tiktok.com/api/post/item_list/', 200, 'application/json', body],
    ['https://tiktok.com.evil.example/api/post/item_list/', 200, 'application/json', body],
    ['https://user:secret@www.tiktok.com/api/post/item_list/', 200, 'application/json', body],
    ['https://www.tiktok.com/api/recommend/item_list/', 200, 'application/json', body],
    ['https://www.tiktok.com/api/post/item_list', 200, 'application/json', body],
    [endpoint, 403, 'application/json', body], [endpoint, 200, 'text/html', body],
    [endpoint, 200, 'application/json', '{malformed}'], [endpoint, 200, 'application/json', '[]'],
  ]) collector.add(url, status, mime, value);
  assert.deepEqual(collector.postResponses, []);
  for (const overrides of [{ capturePostResponses: false }, { url: 'https://x.com/creator' },
    { url: `${profile}/video/7500000000000000001` }, { url: 'https://www.tiktok.com/@creator%C2%A0' }]) {
    const disabled = createPostResponseCollector(options(overrides));
    disabled.add(endpoint, 200, 'application/json', body);
    assert.deepEqual(disabled.postResponses, []);
  }
});

test('post response retention has independent count and total body-byte limits', () => {
  const counted = createPostResponseCollector(options());
  for (let index = 0; index < 20; index++) counted.add(endpoint, 200, 'application/json', '{}');
  assert.equal(counted.postResponses.length, 16);
  const bytes = createPostResponseCollector(options({ maxResponseBytes: Buffer.byteLength(body) }));
  bytes.add(endpoint, 200, 'application/json', body);
  bytes.add(endpoint, 200, 'application/json', '{}');
  assert.deepEqual(bytes.postResponses, [root]);
});

test('native response observation bounds CDP buffers and collects decoded JSON bodies', async () => {
  const h = await harness({}, method => method === 'Network.getResponseBody'
    ? { body: Buffer.from(body).toString('base64'), base64Encoded: true } : undefined);
  assert.deepEqual(h.commands, [
    { method: 'Network.enable', params: { maxTotalBufferSize: 4096, maxResourceBufferSize: 1024 } },
    { method: 'Network.setBypassServiceWorker', params: { bypass: true } },
  ]);
  assert.deepEqual(h.cache, [false]);
  h.request();
  h.session.emit('Network.dataReceived', { requestId: 'post', dataLength: Buffer.byteLength(body) });
  h.session.emit('Network.loadingFinished', { requestId: 'post' });
  await h.observer.flush();
  assert.deepEqual(h.observer.postResponses, [root]);
  assert.deepEqual(h.metrics, [{ phase: 'request' }, { phase: 'response', bytes: Buffer.byteLength(body) }]);
  assert.deepEqual(h.failures, []);
  await h.observer.close();
  assert.equal(h.detached(), 1);
  assert.equal(h.session.eventNames().length, 0);
  assert.deepEqual(h.observer.postResponses, [root], 'closing keeps the completed snapshot records');
  await h.observer.close();
  assert.equal(h.detached(), 1);
});

test('native response observation reads bodies only for qualifying XHR and Fetch responses', async () => {
  const h = await harness();
  for (const [index, values] of [
    { type: 'Document' }, { type: 'Image' }, { url: 'https://example.test/api/post/item_list/' },
    { url: 'https://www.tiktok.com/api/recommend/item_list/' }, { status: 500 }, { mime: 'text/html' },
  ].entries()) {
    h.request(String(index), values);
    h.session.emit('Network.loadingFinished', { requestId: String(index) });
  }
  await h.observer.flush();
  assert.equal(h.commands.some(command => command.method === 'Network.getResponseBody'), false);
  await h.observer.close();
  const disabled = await harness({ capturePostResponses: false });
  disabled.request();
  disabled.session.emit('Network.loadingFinished', { requestId: 'post' });
  await disabled.observer.flush();
  assert.equal(disabled.commands.some(command => command.method === 'Network.getResponseBody'), false);
  await disabled.observer.close();
});

test('native response observation rejects oversized declared and decoded resources', async () => {
  for (const declared of [true, false]) {
    const h = await harness({ maxResponseBytes: 10 });
    h.request('large', { headers: declared ? { 'Content-Length': '11' } : {} });
    if (!declared) h.session.emit('Network.dataReceived', { requestId: 'large', dataLength: 11 });
    h.session.emit('Network.dataReceived', { requestId: 'large', dataLength: 30 });
    assert.deepEqual(h.failures.map(error => error.message), ['response exceeds maxResponseBytes']);
    await assert.rejects(h.observer.flush(), /response exceeds maxResponseBytes/);
    await h.observer.close();
  }
});

test('completed native JSON body reads cannot bypass the resource byte limit', async () => {
  const h = await harness({ maxResponseBytes: 10 });
  h.request();
  h.session.emit('Network.loadingFinished', { requestId: 'post' });
  await assert.rejects(h.observer.flush(), /response exceeds maxResponseBytes/);
  assert.deepEqual(h.failures.map(error => error.message), ['response exceeds maxResponseBytes']);
  assert.deepEqual(h.observer.postResponses, []);
  await h.observer.close();
});

test('native response observation enforces the aggregate decoded resource budget', async () => {
  const h = await harness({ maxResponseBytes: 10 });
  for (let index = 0; index < 5; index++) {
    h.request(String(index));
    h.session.emit('Network.dataReceived', { requestId: String(index), dataLength: 9 });
  }
  assert.deepEqual(h.failures.map(error => error.message), ['browser resource budget exceeded']);
  await assert.rejects(h.observer.flush(), /browser resource budget exceeded/);
  await h.observer.close();
});

test('native response observation bounds unfinished and ignored request metadata', async () => {
  for (const mode of ['unfinished', 'ignored']) {
    const h = await harness();
    for (let index = 0; index <= 10000; index++) {
      if (mode === 'ignored') h.observer.ignore(String(index));
      else h.session.emit('Network.requestWillBeSent', { requestId: String(index), request: { url: endpoint }, type: 'Fetch' });
    }
    assert.deepEqual(h.failures.map(error => error.message), ['browser request metadata budget exceeded']);
    await h.observer.close();
  }
});

test('native observation rejects WebSockets and EventSource streams', async () => {
  for (const mode of ['websocket', 'eventsource', 'mime']) {
    const h = await harness();
    if (mode === 'websocket') h.session.emit('Network.webSocketCreated', { requestId: 'stream', url: 'wss://example.test/private' });
    else h.request('stream', mode === 'eventsource' ? { type: 'EventSource' } : { mime: 'text/event-stream' });
    assert.equal(h.failures.length, 1);
    assert.match(h.failures[0].message, /does not support (?:WebSockets|EventSource streams)/);
    await h.observer.close();
  }
});

test('native transport failures omit URLs and ignore cancellations and browser policy blocks', async () => {
  const h = await harness();
  h.observer.ignore('ignored');
  for (const event of [
    { requestId: 'ignored' }, { requestId: 'cancelled', canceled: true },
    { requestId: 'csp', blockedReason: 'csp' }, { requestId: 'cors', corsErrorStatus: { corsError: 'DisallowedByMode' } },
  ]) h.session.emit('Network.loadingFailed', event);
  assert.deepEqual(h.failures, []);
  h.request('transport');
  h.session.emit('Network.loadingFailed', { requestId: 'transport', errorText: endpoint + ' net::ERR_CONNECTION_RESET' });
  assert.deepEqual(h.failures.map(error => error.message), ['native browser resource request failed']);
  await assert.rejects(h.observer.flush(), /native browser resource request failed/);
  await h.observer.close();
});

test('unavailable and malformed native response bodies stay unavailable', async () => {
  for (const mode of ['evicted', 'malformed']) {
    const h = await harness({}, method => {
      if (method !== 'Network.getResponseBody') return;
      if (mode === 'evicted') throw new Error('No resource with given identifier found');
      return { body: '{invalid}', base64Encoded: false };
    });
    h.request();
    h.session.emit('Network.loadingFinished', { requestId: 'post' });
    await h.observer.flush();
    assert.deepEqual(h.observer.postResponses, []);
    assert.deepEqual(h.failures, []);
    await h.observer.close();
  }
});

test('flush waits for completed body reads and aborts with the capture signal', async () => {
  let release;
  const h = await harness({}, method => method === 'Network.getResponseBody'
    ? new Promise(resolve => { release = resolve; }) : undefined);
  h.request();
  h.session.emit('Network.loadingFinished', { requestId: 'post' });
  let flushed = false;
  const flushing = h.observer.flush().then(() => { flushed = true; });
  await Promise.resolve();
  assert.equal(flushed, false);
  release({ body, base64Encoded: false });
  await flushing;
  assert.deepEqual(h.observer.postResponses, [root]);
  await h.observer.close();

  const controller = new AbortController();
  const aborted = await harness({ signal: controller.signal }, method => method === 'Network.getResponseBody'
    ? new Promise(() => {}) : undefined);
  aborted.request();
  aborted.session.emit('Network.loadingFinished', { requestId: 'post' });
  const waiting = aborted.observer.flush();
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  await aborted.observer.close();
  assert.deepEqual(aborted.observer.postResponses, []);
});

test('native body reads have a bounded number of pending requests', async () => {
  const releases = [];
  const h = await harness({}, method => method === 'Network.getResponseBody'
    ? new Promise(resolve => releases.push(resolve)) : undefined);
  for (let index = 0; index < 20; index++) {
    h.request(String(index));
    h.session.emit('Network.loadingFinished', { requestId: String(index) });
  }
  assert.equal(releases.length, 16);
  for (const release of releases) release({ body: '{}', base64Encoded: false });
  await h.observer.flush();
  assert.equal(h.observer.postResponses.length, 16);
  await h.observer.close();
});

test('native observation fails closed without CDP and cleans up failed initialization', async () => {
  await assert.rejects(observeNativeResponses({}, options(), () => {}), /requires a CDP session/);
  const session = new EventEmitter(); let detached = false;
  session.send = async () => { throw new Error('protocol initialization unavailable'); };
  session.detach = async () => { detached = true; };
  await assert.rejects(observeNativeResponses({ createCDPSession: async () => session }, options(), () => {}), /initialization unavailable/);
  assert.equal(detached, true);
  assert.equal(session.eventNames().length, 0);
});

test('native observation detaches a CDP session that appears after capture cancellation', async () => {
  const controller = new AbortController(); let release; let detached = false;
  const session = new EventEmitter(); session.send = async () => {};
  session.detach = async () => { detached = true; };
  const pending = observeNativeResponses({ createCDPSession: () => new Promise(resolve => { release = resolve; }) },
    options({ signal: controller.signal }), () => {});
  await Promise.resolve();
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  release(session);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(detached, true);
  assert.equal(session.eventNames().length, 0);
});
