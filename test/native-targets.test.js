'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { guardNativeTargets } = require('../src/capture/native-targets');

const main = { targetId: 'main-page', type: 'page', url: 'about:blank' };

// TargetFilter uses the first matching rule. Chromium's browser-level
// SetAutoAttach rejects filters matching both tab and page; pages attach via
// their tab targets. This double models that protocol rule rather than
// accepting every command sent by the implementation under test.
function filterAllows(filter, type) {
  const entries = filter ?? [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}];
  const entry = entries.find(candidate => candidate.type === undefined || candidate.type === type);
  return entry !== undefined && entry.exclude !== true;
}

function fixture({ targets = [main], rejectCommand } = {}) {
  const childSessions = new Map();
  const calls = [];
  class Session extends EventEmitter {
    constructor(name, type = 'page') { super(); this.name = name; this.type = type; this.detached = 0; }
    async send(method, params) {
      calls.push({ session: this.name, method, params });
      if (method === rejectCommand) throw new Error('injected CDP failure');
      if (method === 'Target.setAutoAttach' && this.type === 'browser' && params.autoAttach
        && filterAllows(params.filter, 'tab') && filterAllows(params.filter, 'page')) {
        throw Object.assign(new Error('Protocol error (Target.setAutoAttach): Filter should not simultaneously allow "tab" and "page", page targets are attached via tab targets'), { name: 'ProtocolError' });
      }
      if (this.type === 'tab' && method === 'Runtime.runIfWaitingForDebugger') {
        throw new Error('Protocol error (Runtime.runIfWaitingForDebugger): method was not found');
      }
      if (method === 'Target.getTargetInfo') return { targetInfo: main };
      if (method === 'Target.getTargets') return { targetInfos: targets };
      return {};
    }
    connection() { return { session: id => childSessions.get(id) }; }
    async detach() { this.detached++; }
  }
  const pageSession = new Session('page');
  const browserSession = new Session('browser', 'browser');
  const page = {
    createCDPSession: async () => pageSession,
    browser: () => ({ target: () => ({ createCDPSession: async () => browserSession }) }),
    browserContext: () => ({ id: 'isolated-context' }),
  };
  const failures = [];
  return { page, pageSession, browserSession, calls, failures, childSessions, Session };
}

test('native target guard pauses child and top-level targets and denies context downloads', async () => {
  const f = fixture();
  const guard = await guardNativeTargets(f.page, {}, error => f.failures.push(error));
  for (const session of ['page', 'browser']) {
    const config = f.calls.find(call => call.session === session && call.method === 'Target.setAutoAttach');
    assert.equal(config.params.autoAttach, true);
    assert.equal(config.params.waitForDebuggerOnStart, true);
    assert.equal(config.params.flatten, true);
    assert.equal(filterAllows(config.params.filter, 'browser'), false);
    assert.equal(filterAllows(config.params.filter, 'worker'), true);
    assert.equal(filterAllows(config.params.filter, 'iframe'), true);
    assert.equal(filterAllows(config.params.filter, 'tab'), session === 'browser');
    assert.equal(filterAllows(config.params.filter, 'page'), session !== 'browser');
  }
  assert.deepEqual(f.calls.find(call => call.method === 'Browser.setDownloadBehavior').params,
    { behavior: 'deny', browserContextId: 'isolated-context' });
  assert.equal(f.failures.length, 0);
  await guard.close();
});

test('the CDP double rejects the previous invalid browser filter using Chromium first-match semantics', async () => {
  const f = fixture();
  const invalid = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
    filter: [{ type: 'browser', exclude: true }, {}] };
  await assert.rejects(f.browserSession.send('Target.setAutoAttach', invalid), /Filter should not simultaneously allow "tab" and "page"/);
  // The rejection is specific to the browser target, rather than a blanket
  // prohibition on page or tab sessions recursively observing descendants.
  await f.pageSession.send('Target.setAutoAttach', invalid);
});

test('native target guard rejects workers, child frames and popups without resuming them', async () => {
  for (const type of ['worker', 'service_worker', 'shared_worker', 'iframe', 'page', 'tab']) {
    const f = fixture();
    const guard = await guardNativeTargets(f.page, {}, error => f.failures.push(error));
    const child = new f.Session('rejected-child');
    f.childSessions.set('child-session', child);
    f.pageSession.emit('Target.attachedToTarget', {
      sessionId: 'child-session',
      targetInfo: { targetId: 'extra', type, url: 'https://private.example/?token=do-not-expose' },
    });
    assert.equal(f.failures.length, 1, type);
    assert.equal(f.failures[0].message, 'native browser capture does not support additional targets');
    assert.equal(f.failures[0].targetType, type);
    assert.ok(!f.calls.some(call => call.method === 'Target.closeTarget'), type);
    assert.ok(!f.calls.some(call => call.session === 'rejected-child'), type);
    await guard.close();
  }
});

test('native target guard allows only startup inert target IDs and still rejects a new blank popup', async () => {
  const inert = { targetId: 'startup-blank', type: 'page', url: 'about:blank' };
  const tab = { targetId: 'startup-tab', type: 'tab', url: '' };
  const f = fixture({ targets: [main, inert, tab, { targetId: 'browser', type: 'browser', url: '' }] });
  const guard = await guardNativeTargets(f.page, {}, error => f.failures.push(error));
  for (const info of [main, inert, tab]) {
    const child = new f.Session(info.targetId, info.type);
    f.childSessions.set(info.targetId, child);
    f.browserSession.emit('Target.attachedToTarget', { sessionId: info.targetId, targetInfo: info, waitingForDebugger: true });
  }
  await new Promise(resolve => setImmediate(resolve));
  for (const info of [main, inert, tab]) {
    const commands = f.calls.filter(call => call.session === info.targetId).map(call => call.method);
    assert.deepEqual(commands, info.type === 'tab' ? ['Target.setAutoAttach'] : ['Target.setAutoAttach', 'Runtime.runIfWaitingForDebugger']);
  }
  assert.equal(f.failures.length, 0);
  f.browserSession.emit('Target.targetCreated', { targetInfo: { targetId: 'new-blank', type: 'page', url: 'about:blank' } });
  assert.equal(f.failures.length, 1);
  assert.equal(f.failures[0].targetType, 'page');
  assert.ok(!f.calls.some(call => call.method === 'Target.closeTarget'));
  await guard.close();
});

test('browser to tab to page attachment keeps recursive guards before resuming the page and rejects its worker', async () => {
  const tab = { targetId: 'startup-tab', type: 'tab', url: '' };
  const f = fixture({ targets: [main, tab] });
  const guard = await guardNativeTargets(f.page, {}, error => f.failures.push(error));
  const tabSession = new f.Session('tab-child', 'tab');
  const pageSession = new f.Session('page-child', 'page');
  const workerSession = new f.Session('worker-child', 'worker');
  f.childSessions.set('tab-session', tabSession);
  f.childSessions.set('page-session', pageSession);
  f.childSessions.set('worker-session', workerSession);
  f.browserSession.emit('Target.attachedToTarget', { sessionId: 'tab-session', targetInfo: tab, waitingForDebugger: true });
  await new Promise(resolve => setImmediate(resolve));
  const tabConfig = f.calls.find(call => call.session === 'tab-child' && call.method === 'Target.setAutoAttach');
  assert.ok(tabConfig);
  assert.equal(filterAllows(tabConfig.params.filter, 'page'), true);
  assert.equal(filterAllows(tabConfig.params.filter, 'tab'), false);
  assert.ok(!f.calls.some(call => call.session === 'tab-child' && call.method.startsWith('Runtime.')));
  tabSession.emit('Target.attachedToTarget', { sessionId: 'page-session', targetInfo: main, waitingForDebugger: true });
  await new Promise(resolve => setImmediate(resolve));
  const pageCalls = f.calls.filter(call => call.session === 'page-child');
  assert.deepEqual(pageCalls.map(call => call.method), ['Target.setAutoAttach', 'Runtime.runIfWaitingForDebugger']);
  assert.equal(filterAllows(pageCalls[0].params.filter, 'worker'), true);
  assert.equal(f.failures.length, 0);
  pageSession.emit('Target.attachedToTarget', { sessionId: 'worker-session',
    targetInfo: { targetId: 'new-worker', type: 'worker', url: 'https://example.test/worker.js' }, waitingForDebugger: true });
  assert.equal(f.failures.length, 1);
  assert.equal(f.failures[0].targetType, 'worker');
  assert.ok(!f.calls.some(call => call.method === 'Target.closeTarget'));
  assert.ok(!f.calls.some(call => call.session === 'worker-child'));
  await guard.close();
  assert.equal(tabSession.detached, 1);
  assert.equal(pageSession.detached, 1);
});

test('native target guard fails closed without required browser CDP support or with pre-existing active targets', async () => {
  await assert.rejects(guardNativeTargets({ createCDPSession: async () => ({}) }), /requires browser target interception/);
  const malformed = fixture();
  malformed.page.browser = () => ({ target: () => ({ createCDPSession: async () => ({}) }) });
  await assert.rejects(guardNativeTargets(malformed.page), /requires browser target interception/);
  assert.equal(malformed.pageSession.detached, 1);
  const f = fixture({ targets: [main, { targetId: 'existing-worker', type: 'worker', url: 'https://example.test/worker.js' }] });
  await assert.rejects(guardNativeTargets(f.page), /does not support additional targets/);
  assert.equal(f.pageSession.detached, 1);
  assert.equal(f.browserSession.detached, 1);
});

test('native target guard cleans listeners and sessions on setup failure and idempotent close', async () => {
  const failed = fixture({ rejectCommand: 'Browser.setDownloadBehavior' });
  await assert.rejects(guardNativeTargets(failed.page), /injected CDP failure/);
  assert.equal(failed.pageSession.detached, 1);
  assert.equal(failed.browserSession.detached, 1);

  const f = fixture();
  const guard = await guardNativeTargets(f.page, {}, error => f.failures.push(error));
  await guard.close(); await guard.close();
  assert.equal(f.pageSession.listenerCount('Target.attachedToTarget'), 0);
  assert.equal(f.browserSession.listenerCount('Target.targetCreated'), 0);
  assert.equal(f.browserSession.listenerCount('Target.attachedToTarget'), 0);
  assert.equal(f.pageSession.detached, 1);
  assert.equal(f.browserSession.detached, 1);
  f.browserSession.emit('Target.targetCreated', { targetInfo: { targetId: 'late', type: 'page', url: 'about:blank' } });
  assert.equal(f.failures.length, 0);
});

test('closing a standalone target guard does not wait forever for a pending child protocol command', { timeout: 1000 }, async () => {
  const f = fixture();
  const guard = await guardNativeTargets(f.page, {}, error => f.failures.push(error));
  const child = new f.Session('pending-child');
  child.send = () => new Promise(() => {});
  f.childSessions.set('pending-session', child);
  f.browserSession.emit('Target.attachedToTarget', { sessionId: 'pending-session', targetInfo: main, waitingForDebugger: true });
  await new Promise(resolve => setImmediate(resolve));
  await guard.close();
  assert.equal(child.detached, 1);
  assert.equal(f.failures.length, 0);
});

test('a synchronous capture abort retains its target failure without dispatching a late close RPC', async () => {
  const f = fixture();
  const controller = new AbortController();
  const originalSend = f.browserSession.send.bind(f.browserSession);
  let closeCommands = 0;
  f.browserSession.send = (method, params) => {
    if (method !== 'Target.closeTarget') return originalSend(method, params);
    closeCommands++;
    const late = new Promise((resolve, reject) => setImmediate(() => reject(
      Object.assign(new Error('session closed after capture abort'), { name: 'TargetCloseError' }))));
    // Keep an unexpected regression local to this assertion; the isolated
    // abortable tests separately enforce real strict unhandled rejection rules.
    late.catch(() => {});
    return late;
  };
  const guard = await guardNativeTargets(f.page, { signal: controller.signal }, error => {
    f.failures.push(error);
    controller.abort(error);
  });
  f.browserSession.emit('Target.targetCreated', {
    targetInfo: { targetId: 'new-worker', type: 'worker', url: 'https://example.test/?token=PRIVATE_TARGET_URL' },
  });
  const failure = f.failures[0];
  assert.equal(controller.signal.reason, failure);
  assert.equal(failure.message, 'native browser capture does not support additional targets');
  assert.equal(failure.targetType, 'worker');
  assert.ok(!JSON.stringify(failure).includes('PRIVATE_TARGET_URL'));
  // Further target events after cancellation cannot replace the original cause.
  f.browserSession.emit('Target.targetCreated', { targetInfo: { targetId: 'another-target', type: 'page', url: 'about:blank' } });
  await new Promise(resolve => setImmediate(resolve));
  await guard.close();
  assert.equal(f.failures.length, 1);
  assert.equal(f.failures[0], failure);
  assert.equal(closeCommands, 0);
  assert.equal(f.pageSession.detached, 1);
  assert.equal(f.browserSession.detached, 1);
});

test('cancellation before deferred child setup prevents protocol dispatch', async () => {
  const f = fixture();
  const controller = new AbortController();
  const guard = await guardNativeTargets(f.page, { signal: controller.signal }, error => f.failures.push(error));
  const child = new f.Session('cancelled-child');
  f.childSessions.set('cancelled-session', child);
  f.browserSession.emit('Target.attachedToTarget', { sessionId: 'cancelled-session', targetInfo: main, waitingForDebugger: true });
  controller.abort(new Error('fixture cancellation'));
  await guard.close();
  assert.ok(!f.calls.some(call => call.session === 'cancelled-child'));
  assert.equal(child.detached, 1);
  assert.equal(f.failures.length, 0);
});
