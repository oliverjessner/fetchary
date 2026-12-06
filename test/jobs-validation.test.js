'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeJobOptions, EXTRACTION_TYPES } = require('../src/jobs/validation');
const { snapshot, snapshotData, safeUrl } = require('../src/jobs/snapshot');
const { normalizeJobError } = require('../src/jobs/errors');
const { FetcharyValidationError, FetcharyFetchError, FetcharyBrowserError, FetcharyNotFoundError } = require('../src/errors');

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const valid = () => ({ urls: ['https://example.test/one', 'https://example.test/two'], extract: ['metadata', 'emails', 'analyse'] });

test('job normalization flattens work in stable input/type order without executing transport', () => {
  let requests = 0;
  const input = { ...valid(), name: 'Research', metadata: { projectId: 'research-2026' }, options: {
    fetch: async () => { requests++; }, headers: { 'x-fixture': 'original' }, profile: { id: 'inline', viewport: { width: 800, height: 600 } },
  } };
  const job = normalizeJobOptions(input);
  assert.match(job.id, uuid); assert.ok(Number.isFinite(Date.parse(job.createdAt)));
  assert.equal(job.concurrency, 1); assert.equal(job.tasks.length, 6); assert.equal(requests, 0);
  assert.deepEqual(job.tasks.map(task => [task.inputIndex, task.extractionIndex, task.workIndex, task.extractionType]),
    [[0,0,0,'metadata'], [0,1,1,'emails'], [0,2,2,'analyse'], [1,0,3,'metadata'], [1,1,4,'emails'], [1,2,5,'analyse']]);
  assert.equal(new Set(job.tasks.map(task => task.id)).size, 6);
  for (const task of job.tasks) { assert.match(task.id, uuid); assert.equal(task.jobId, job.id); }
  input.options.headers['x-fixture'] = 'mutated'; input.options.profile.viewport.width = 1; input.metadata.projectId = 'mutated';
  assert.equal(job.tasks[0].options.headers['x-fixture'], 'original'); assert.equal(job.tasks[0].options.profile.viewport.width, 800);
  assert.equal(job.metadata.projectId, 'research-2026');
  job.tasks[0].options.profile.viewport.width = 2;
  assert.equal(job.tasks[1].options.profile.viewport.width, 800);
});

test('advanced task definitions preserve common settings and profile override precedence', () => {
  const calls = [];
  const job = normalizeJobOptions({ options: { mode: 'auto', profiles: ['mobile-1', 'desktop-1'], profileRotation: 'random' }, tasks: [
    { url: 'https://one.test/', extract: ['price', 'metadata'], options: { mode: 'http', profile: 'mobile-2' } },
    { url: 'https://two.test/', extract: ['emails'], options: { mode: 'browser' } },
  ], concurrency: 5 }, { validateOptions(options, task) { calls.push(task.extractionType); return { ...options, timeout: 50 }; } });
  assert.equal(job.tasks.length, 3); assert.equal(job.concurrency, 5); assert.deepEqual(calls, ['price', 'metadata', 'emails']);
  assert.equal(job.tasks[0].options.profile, 'mobile-2'); assert.equal(job.tasks[0].options.profiles, undefined);
  assert.equal(job.tasks[0].options.profileRotation, undefined); assert.equal(job.tasks[0].options.mode, 'http');
  assert.equal(job.tasks[2].options.mode, 'browser'); assert.deepEqual(job.tasks[2].options.profiles, ['mobile-1', 'desktop-1']);
  assert.equal(job.tasks[2].options.profileRotation, 'random'); assert.equal(job.tasks[2].options.timeout, 50);
});

test('empty input jobs and all existing extraction types are supported', () => {
  assert.equal(normalizeJobOptions({ urls: [], extract: ['metadata'] }).tasks.length, 0);
  assert.equal(normalizeJobOptions({ tasks: [] }).tasks.length, 0);
  const job = normalizeJobOptions({ urls: ['https://example.test/'], extract: [...EXTRACTION_TYPES] });
  assert.equal(job.tasks.length, 19);
  assert.deepEqual(job.tasks.map(task => task.extractionType), [...EXTRACTION_TYPES]);
});

test('invalid and ambiguous job configurations fail synchronously with actionable errors', () => {
  const invalid = [null, [], 'job', {}, { ...valid(), tasks: [] }, { tasks: [], extract: ['metadata'] },
    { ...valid(), urls: undefined }, { ...valid(), urls: 'https://example.test' }, { ...valid(), extract: [] },
    { ...valid(), extract: ['metadata', 'metadata'] }, { ...valid(), extract: ['unknown'] },
    { ...valid(), concurrency: null }, { ...valid(), concurrency: 0 }, { ...valid(), concurrency: 257 },
    { ...valid(), concurrency: 1.5 }, { ...valid(), concurrency: '1' }, { ...valid(), signal: {} },
    { ...valid(), name: '' }, { ...valid(), name: 'bad\nname' }, { ...valid(), name: 'x'.repeat(257) },
    { ...valid(), options: null }, { ...valid(), unexpected: true },
    { tasks: [{ url: 'https://example.test', extract: ['metadata'], unexpected: true }] },
    { tasks: [null] }, { ...valid(), urls: ['file:///tmp/test'] }, { ...valid(), urls: ['https://user:pass@example.test/'] },
  ];
  for (const input of invalid) assert.throws(() => normalizeJobOptions(input), FetcharyValidationError);
  assert.throws(() => normalizeJobOptions(valid(), { validateOptions: true }), FetcharyValidationError);
  assert.throws(() => normalizeJobOptions(valid(), { validateOptions: () => { throw new FetcharyValidationError('invalid custom settings'); } }), /invalid custom settings/);
});

test('metadata rejects secrets, malformed JSON values and oversized structures without exposing values', () => {
  const sensitive = ['authorization', 'cookie', 'password', 'secret', 'apiKey', 'accessToken', 'refresh_token', 'session-token', 'privateKey'];
  for (const field of sensitive) assert.throws(() => normalizeJobOptions({ ...valid(), metadata: { nested: [{ [field]: 'DO-NOT-EXPOSE' }] } }),
    error => error instanceof FetcharyValidationError && !error.message.includes('DO-NOT-EXPOSE'));
  const cyclic = {}; cyclic.self = cyclic;
  const deep = {}; let current = deep; for (let i = 0; i < 66; i++) current = current.next = {};
  for (const metadata of [[], 'text', null, { invalid: undefined }, { invalid: NaN }, { invalid: Infinity },
    { invalid: 1n }, { invalid: () => {} }, { invalid: new Date() }, cyclic, deep, { large: 'x'.repeat(64 * 1024) }, { large: Array(100_000) }]) {
    assert.throws(() => normalizeJobOptions({ ...valid(), metadata }), FetcharyValidationError);
  }
  const original = { nested: [{ value: null, finite: 0, flag: true, text: 'safe' }] };
  assert.deepEqual(normalizeJobOptions({ ...valid(), metadata: original }).metadata, original);
  assert.throws(() => normalizeJobOptions({ ...valid(), metadata: JSON.parse('{"__proto__":{"polluted":true}}') }), /forbidden/);
  assert.equal({}.polluted, undefined);
});

test('normalization bounds work item counts before materializing huge task lists', () => {
  assert.throws(() => normalizeJobOptions({ urls: Array(100_001).fill('https://example.test/'), extract: ['metadata'] }), /at most 100000/);
  assert.throws(() => normalizeJobOptions({ urls: Array(6000).fill('https://example.test/'), extract: [...EXTRACTION_TYPES] }), /at most 100000/);
  assert.throws(() => normalizeJobOptions({ tasks: Array(100_001).fill({}) }), /at most 100000/);
});

test('snapshots preserve native transport values and Buffer payloads without shared mutable plain data', () => {
  const controller = new AbortController(); const owner = { state: [] }; const symbol = Symbol('owner');
  const input = { buffer: Buffer.from([1,2]), bytes: new Uint8Array([3,4]), view: new DataView(new Uint8Array([5,6]).buffer),
    headers: new Headers({ 'x-value': 'old' }), signal: controller.signal, fn: () => {}, nested: [{ text: 'old' }], [symbol]: owner };
  const copy = snapshot(input);
  assert.ok(Buffer.isBuffer(copy.buffer)); assert.deepEqual(copy.buffer, input.buffer);
  assert.equal(copy.signal, input.signal); assert.equal(copy.fn, input.fn); assert.equal(copy[symbol], owner);
  copy.buffer[0] = 0; copy.bytes[0] = 0; copy.view.setUint8(0,0); copy.headers.set('x-value', 'new'); copy.nested[0].text = 'new';
  assert.equal(input.buffer[0],1); assert.equal(input.bytes[0],3); assert.equal(input.view.getUint8(0),5);
  assert.equal(input.headers.get('x-value'),'old'); assert.equal(input.nested[0].text,'old');
  const accessors = Object.defineProperty({}, 'value', { enumerable: true, get: () => assert.fail('getter must not run') });
  assert.throws(() => snapshot(accessors), /accessor/);
  assert.throws(() => snapshot(JSON.parse('{"constructor":{"polluted":true}}')), /forbidden/);
  assert.throws(() => normalizeJobOptions(Object.assign(accessors, valid())), /accessor/);
});

test('public task URLs retain ordinary query context while redacting secrets and fragments', () => {
  const result = new URL(safeUrl('https://user:secret@example.test/path?page=2&access_token=secret&sessionId=secret#secret'));
  assert.equal(result.username,''); assert.equal(result.password,''); assert.equal(result.hash,'');
  assert.equal(result.searchParams.get('page'),'2'); assert.equal(result.searchParams.get('access_token'),'[REDACTED]');
  assert.equal(result.searchParams.get('sessionId'),'[REDACTED]'); assert.ok(!result.href.includes('secret'));
  assert.equal(safeUrl('not a URL'),'[invalid URL]');
});

test('data snapshots preserve arbitrary JSON keys without prototype mutation', () => {
  const input = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":"source data"},"prototype":["value"]}');
  const result = snapshotData({ data: input });
  assert.deepEqual(result, {data:input});
  assert.equal(Object.getPrototypeOf(result.data),Object.prototype);
  assert.equal(Object.hasOwn(result.data,'__proto__'),true);
  assert.equal(result.data.__proto__.polluted,true);
  assert.equal(result.data.constructor.prototype,'source data');
  assert.deepEqual(result.data.prototype,['value']);
  assert.equal({}.polluted,undefined);
  assert.equal(JSON.stringify(result.data),JSON.stringify(input));
  result.data.__proto__.polluted = false;
  assert.equal(input.__proto__.polluted,true);
  assert.throws(() => snapshot(input),/forbidden/);
});

test('job errors classify actual failures and never copy private error details or custom properties', () => {
  const cases = [
    [new FetcharyValidationError('private config'), 'VALIDATION_ERROR'],
    [new FetcharyFetchError('private page', { status:404 }), 'HTTP_ERROR'],
    [new FetcharyFetchError('private auth', { status:401 }), 'AUTHENTICATION_ERROR'],
    [new FetcharyFetchError('private forbidden', { status:403 }), 'ACCESS_RESTRICTED'],
    [new FetcharyFetchError('private limited', { status:429 }), 'ACCESS_RESTRICTED'],
    [new FetcharyBrowserError('private browser', { phase:'navigation' }), 'BROWSER_ERROR'],
    [new FetcharyFetchError('private response exceeds maxResponseBytes'), 'RESOURCE_LIMIT'],
    [new FetcharyFetchError('private could not resolve host', { cause:Object.assign(new Error('private'), { code:'ENOTFOUND' }) }), 'DNS_ERROR'],
    [new FetcharyFetchError('private wrapper', { cause:new Error('private request timed out') }), 'TIMEOUT'],
    [new FetcharyNotFoundError('private result'), 'EXTRACTION_ERROR'],
    [new DOMException('private abort reason','AbortError'), 'CANCELLED'],
  ];
  for (const [error, code] of cases) {
    error.headers = {authorization:'DO-NOT-EXPOSE'}; error.url = 'https://example.test/?token=DO-NOT-EXPOSE';
    const result = normalizeJobError(error);
    assert.equal(result.code,code); assert.equal(result.retryable,false);
    assert.ok(!JSON.stringify(result).includes('private')); assert.ok(!JSON.stringify(result).includes('DO-NOT-EXPOSE'));
    assert.doesNotThrow(() => JSON.stringify(result));
  }
  assert.equal(normalizeJobError(new Error('secret'),{fatal:true}).code,'FATAL_JOB_ERROR');
  assert.equal(normalizeJobError(new Error('secret'),{cancelled:true}).code,'CANCELLED');
  const malicious = Object.defineProperties(new Error('secret'), { cause:{get(){throw new Error('secret');}}, status:{get(){throw new Error('secret');}} });
  assert.doesNotThrow(() => normalizeJobError(malicious));
  const cyclic = new Error('secret'); cyclic.cause = cyclic;
  assert.equal(normalizeJobError(cyclic).code,'EXTRACTION_ERROR');
  const revoked = Proxy.revocable({}, {}); revoked.revoke();
  assert.equal(normalizeJobError(revoked.proxy).code,'EXTRACTION_ERROR');
});
