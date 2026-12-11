'use strict';

const http = require('node:http');
const net = require('node:net');
const dns = require('node:dns/promises');
const { validateRemoteUrl } = require('../utils/url');
const { abortable } = require('./http');

// Chromium speaks TLS and HTTP itself. This proxy only connects a TCP tunnel
// to an already validated IP; it never terminates TLS or sees session cookies.
async function createNativeProxy(options = {}) {
  options = { ...options, signal: options.signal || new AbortController().signal };
  options.signal?.throwIfAborted();
  const sockets = new Set();
  let closed = false;
  let closing;
  const server = http.createServer((request, response) => {
    response.writeHead(403, { connection: 'close', 'content-length': '0' });
    response.end();
  });
  server.headersTimeout = Math.min(options.timeout ?? 30000, 30000);
  server.requestTimeout = options.timeout ?? 30000;
  server.maxConnections = 256;
  const track = socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    return socket;
  };
  server.on('connection', track);
  server.on('clientError', (error, socket) => {
    // Node can reject malformed CONNECT syntax before emitting 'connect'.
    // Return the same bounded failure shape without reflecting request bytes.
    if (socket.writable && !socket.destroyed && !socket.writableEnded) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
    } else socket.destroy();
  });
  server.on('connect', (request, client, head) => {
    let remote;
    let connected = false;
    let settled = false;
    let nextAttempt;
    const connecting = new Set();
    const clearTimers = () => { clearTimeout(timer); clearTimeout(nextAttempt); nextAttempt = undefined; };
    const destroyPending = () => {
      for (const socket of connecting) socket.destroy();
      connecting.clear();
    };
    const reject = () => {
      if (settled) return;
      settled = true;
      clearTimers();
      destroyPending();
      remote?.destroy();
      if (!client.destroyed) {
        if (connected) client.destroy();
        else client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => client.destroy());
      }
    };
    // Both endpoints and pending DNS work belong to this capture, never a pool.
    const timer = setTimeout(reject, options.timeout ?? 30000);
    timer.unref?.();
    client.once('close', () => {
      settled = true;
      clearTimers();
      destroyPending();
      remote?.destroy();
    });
    void (async () => {
      const authority = request.url;
      if (closed || !/^(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):[0-9]{1,5}$/.test(authority)) throw new Error('invalid CONNECT authority');
      const port = Number(authority.slice(authority.lastIndexOf(':') + 1));
      if (port < 1 || port > 65535) throw new Error('invalid CONNECT port');
      const checked = await validateRemoteUrl(`https://${authority}/`, options);
      const hostname = checked.url.hostname.replace(/^\[|\]$/g, '');
      const records = checked.addresses ?? (net.isIP(hostname)
        ? [{ address: hostname, family: net.isIP(hostname) }]
        : await abortable((options.lookup || dns.lookup)(hostname, { all: true, verbatim: true }), options.signal));
      if (closed || client.destroyed) return;
      options.signal?.throwIfAborted();
      if (!Array.isArray(records) || !records.length || records.some(record => !record || !net.isIP(record.address))) {
        throw new Error('invalid CONNECT destination');
      }
      const targets = [...new Map(records.map(record => [record.address, record])).values()];
      let nextIndex = 0;
      const startNext = () => {
        if (settled || closed || client.destroyed) return;
        clearTimeout(nextAttempt); nextAttempt = undefined;
        if (nextIndex === targets.length) {
          if (!connecting.size) reject();
          return;
        }
        const target = targets[nextIndex++];
        let socket;
        try {
          // Each candidate is an IP from the validated DNS result. Retrying
          // never asks the OS to resolve the original hostname a second time.
          socket = track((options.connect || net.connect)({ host: target.address, port, family: net.isIP(target.address) }));
        } catch { setImmediate(startNext); return; }
        connecting.add(socket);
        let pending = true;
        const failed = () => {
          if (remote === socket && connected) { if (!client.destroyed) client.destroy(); return; }
          if (!pending) return;
          pending = false;
          connecting.delete(socket);
          socket.destroy();
          if (!settled) startNext();
        };
        socket.once('error', failed);
        socket.once('close', failed);
        socket.once('connect', () => {
          if (!pending || settled || closed || client.destroyed) return socket.destroy();
          pending = false;
          connecting.delete(socket);
          settled = true;
          connected = true;
          remote = socket;
          clearTimers();
          destroyPending();
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length) remote.write(head);
          client.pipe(remote);
          remote.pipe(client);
        });
        if (nextIndex < targets.length) {
          // A black-holed first address must not consume the entire capture
          // timeout. Race the next validated candidate after a short delay.
          nextAttempt = setTimeout(startNext, 250);
          nextAttempt.unref?.();
        }
      };
      startNext();
    })().catch(reject);
  });
  const close = () => {
    if (closing) return closing;
    closed = true;
    options.signal?.removeEventListener('abort', aborted);
    for (const socket of sockets) socket.destroy();
    closing = new Promise(resolve => server.close(() => resolve()));
    return closing;
  };
  const aborted = () => { void close(); };
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    options.signal?.addEventListener('abort', aborted, { once: true });
    options.signal?.throwIfAborted();
    return { url: `http://127.0.0.1:${server.address().port}`, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { createNativeProxy };
