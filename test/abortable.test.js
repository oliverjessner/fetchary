'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { abortable } = require('../src/capture/http');

async function isolated(t, body) {
  // Strict rejection handling makes a dropped underlying promise fail this
  // child process without leaking its intentional regression into node:test.
  const source = String.raw`'use strict';
    const assert = require('node:assert/strict');
    const { abortable } = require(${JSON.stringify(path.join(__dirname, '../src/capture/http.js'))});
    (async () => {
      ${body}
      await new Promise(resolve => setTimeout(resolve, 30));
      process.stdout.write('observed\n');
    })().catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });`;
  const child = spawn(process.execPath, ['--unhandled-rejections=strict', '-e', source], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const [code, signal] = await once(child, 'close');
  assert.equal(signal, null, stderr);
  assert.equal(code, 0, stderr);
  assert.equal(stdout, 'observed\n');
  assert.equal(stderr, '');
}

test('abortable observes original rejected promises even when the signal was already aborted', { timeout: 5000 }, async t => {
  await isolated(t, `
    const reason = new Error('fixture cancellation');
    const controller = new AbortController(); controller.abort(reason);
    const alreadyRejected = Promise.reject(new Error('already rejected protocol command'));
    const lateRejected = new Promise((resolve, reject) => setImmediate(() => reject(new Error('late closed protocol session'))));
    await Promise.all([
      assert.rejects(abortable(alreadyRejected, controller.signal), error => error === reason),
      assert.rejects(abortable(lateRejected, controller.signal), error => error === reason),
    ]);
  `);
});

test('abortable retains the cancellation reason and observes a later pending-command rejection', { timeout: 5000 }, async t => {
  await isolated(t, `
    const reason = new Error('fixture cancellation');
    const controller = new AbortController();
    let rejectCommand;
    const command = new Promise((resolve, reject) => { rejectCommand = reject; });
    const result = abortable(command, controller.signal);
    const cancelled = assert.rejects(result, error => error === reason);
    controller.abort(reason);
    setImmediate(() => rejectCommand(new Error('TargetCloseError from cancelled command')));
    await cancelled;
  `);
});

test('abortable preserves normal values and original failures while the signal remains active', async () => {
  const signal = new AbortController().signal;
  assert.equal(await abortable(Promise.resolve('complete'), signal), 'complete');
  const failure = new Error('original command failure');
  await assert.rejects(abortable(Promise.reject(failure), signal), error => error === failure);
});
