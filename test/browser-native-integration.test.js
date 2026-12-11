'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const zlib = require('node:zlib');
const api = require('../src');

const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures/tls', name), 'utf8');

test('real native Chromium uses CONNECT for Unicode POST and decodes a Brotli JSON response', { timeout: 25000 }, async t => {
  const posted = JSON.stringify({ text: 'Grüße 👋 aus Wien', continuation: 'native-browser-fixture' });
  const reply = { text: 'Antwort: Grüße 👋', comments: 14 };
  const compressed = zlib.brotliCompressSync(Buffer.from(JSON.stringify(reply)));
  let received;
  let nodeRequests = 0;
  const sockets = new Set();
  const server = https.createServer({ key: fixture('leaf-key.pem'), cert: fixture('selfsigned.pem') }, (request, response) => {
    if (request.url === '/next') {
      const chunks = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => {
        received = { method: request.method, headers: request.headers, body: Buffer.concat(chunks) };
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-encoding': 'br',
          'content-length': String(compressed.length), 'cache-control': 'no-store' });
        response.end(compressed);
      });
      return;
    }
    if (request.url !== '/page') { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'set-cookie': 'native_fixture=session-in-browser; Secure; HttpOnly; SameSite=Lax; Path=/' });
    response.end(`<!doctype html><html><head><meta charset="utf-8"><title>Native transport fixture</title></head><body>
      <main id="result">Loading</main><script>
        (async () => {
          try {
            const response = await fetch('/next', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(posted)} });
            const value = await response.json();
            document.querySelector('#result').textContent = value.text + ' · ' + value.comments + ' Kommentare';
            document.body.dataset.loaded = 'true';
          } catch (error) { document.body.dataset.failed = error.name; }
        })();
      </script></body></html>`);
  });
  server.on('connection', socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
    for (const socket of sockets) socket.destroy();
  }));
  const target = `https://127.0.0.1:${server.address().port}/page`;
  // This uses the bundled Chromium launcher and both native CDP guards. The
  // local TLS fixture is the only requested origin; no live platform is used.
  const result = await api.extractHtml(target, {
    mode: 'browser', browserTransport: 'native', allowPrivateNetwork: true, profileRotation: 'off',
    consent: 'off', insecure: true, waitAfterLoad: 500, timeout: 15000,
    fetch: async () => { nodeRequests++; assert.fail('native Chrome must fetch the document and resources itself'); },
  });
  assert.equal(nodeRequests, 0);
  assert.equal(result.captureMode, 'browser');
  assert.equal(result.status, 200);
  assert.equal(result.finalUrl, target);
  assert.match(result.data, /data-loaded="true"/);
  assert.ok(result.data.includes(`${reply.text} · ${reply.comments} Kommentare`));
  assert.ok(!result.data.includes('data-failed='));
  assert.ok(received, 'the local endpoint must receive Chromium\'s POST');
  assert.equal(received.method, 'POST');
  assert.deepEqual(received.body, Buffer.from(posted));
  assert.equal(received.headers['content-type'], 'application/json');
  assert.match(received.headers['accept-encoding'], /\bbr\b/);
  assert.match(received.headers.cookie || '', /(?:^|;\s*)native_fixture=session-in-browser(?:;|$)/);
  assert.equal(result.cache.hit, false);
  assert.equal(result.cache.ttlMs, 0);
});

test('native mode keeps private-network denial before launching a browser or sending HTTP', async () => {
  let launches = 0;
  let requests = 0;
  await assert.rejects(api.extractHtml('https://127.0.0.1/private', {
    mode: 'browser', browserTransport: 'native', profileRotation: 'off', consent: 'off',
    fetch: async () => { requests++; assert.fail('denied targets must not reach Node HTTP'); },
    launchBrowser: async () => { launches++; assert.fail('denied targets must not launch Chromium'); },
  }), api.FetcharyValidationError);
  assert.equal(launches, 0);
  assert.equal(requests, 0);
});

test('real native Chromium reports an unsupported worker as a normal capture error without an uncaught close rejection', { timeout: 25000 }, async t => {
  let nodeRequests = 0;
  const sockets = new Set();
  const server = https.createServer({ key: fixture('leaf-key.pem'), cert: fixture('selfsigned.pem') }, (request, response) => {
    if (request.url === '/worker.js') {
      response.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store' });
      response.end('self.postMessage("worker fixture");');
      return;
    }
    if (request.url !== '/page') { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end('<!doctype html><html><head><title>Worker fixture</title></head><body><main>Native worker test</main><script>window.worker = new Worker("/worker.js");</script></body></html>');
  });
  server.on('connection', socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
    for (const socket of sockets) socket.destroy();
  }));
  const target = `https://127.0.0.1:${server.address().port}/page`;
  await assert.rejects(api.extractHtml(target, {
    mode: 'browser', browserTransport: 'native', allowPrivateNetwork: true, profileRotation: 'off',
    consent: 'off', insecure: true, waitAfterLoad: 500, timeout: 15000,
    fetch: async () => { nodeRequests++; assert.fail('native worker capture must not use Node HTTP'); },
  }), error => {
    assert.ok(error instanceof api.FetcharyBrowserError);
    assert.equal(error.phase, 'resource');
    let targetFailure;
    for (let cause = error, depth = 0; cause && depth < 8; cause = cause.cause, depth++) {
      if (cause.targetType === 'worker') { targetFailure = cause; break; }
    }
    assert.ok(targetFailure, 'the original worker failure must survive cancellation and browser cleanup');
    assert.equal(targetFailure.message, 'native browser capture does not support additional targets');
    return true;
  });
  assert.equal(nodeRequests, 0);
  // node:test treats any late unhandled CDP rejection as a failure. Leave a
  // complete event-loop turn after cleanup for the original crash to surface.
  await new Promise(resolve => setImmediate(resolve));
});
