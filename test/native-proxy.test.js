'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { Duplex } = require('node:stream');
const { once, EventEmitter } = require('node:events');
const { createNativeProxy } = require('../src/capture/native-proxy');

// Only the proxy's loopback listener uses a real socket. Outbound connections
// are byte-preserving doubles: these checks cannot reach any external site.
class Tunnel extends Duplex {
  constructor() { super(); this.received = []; }
  _read() {}
  _write(chunk, encoding, callback) { this.received.push(Buffer.from(chunk)); this.emit('received'); callback(); }
  setTimeout() { return this; }
  setNoDelay() { return this; }
  unref() { return this; }
}

async function fixture(t, { connectError, connectionResults, ...overrides } = {}) {
  const calls = [];
  const tunnels = [];
  const dialed = new EventEmitter();
  const proxy = await createNativeProxy({
    timeout: 1000,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    ...overrides,
    connect(settings) {
      calls.push(settings);
      const tunnel = new Tunnel(); tunnels.push(tunnel);
      const result = connectionResults?.[calls.length - 1] ?? connectError;
      queueMicrotask(() => {
        dialed.emit('dial', tunnel);
        if (result !== 'stall') tunnel.emit(result instanceof Error ? 'error' : 'connect', result);
      });
      return tunnel;
    },
  });
  t.after(() => proxy.close());
  return { proxy, calls, tunnels, dialed };
}

async function connectTo(t, proxy, authority) {
  const url = new URL(proxy.url);
  const request = http.request({ hostname: url.hostname, port: url.port, method: 'CONNECT', path: authority, agent: false });
  t.after(() => request.destroy());
  const connected = once(request, 'connect');
  request.end();
  const [response, socket, head] = await connected;
  t.after(() => socket.destroy());
  return { response, socket, head };
}

test('native CONNECT proxy pins validated DNS and passes opaque browser TLS bytes in both directions', { timeout: 5000 }, async t => {
  const lookups = [];
  const { proxy, calls, tunnels } = await fixture(t, { lookup: async (hostname, options) => {
    lookups.push(hostname); assert.equal(options.all, true);
    return [{ address: '93.184.216.34', family: 4 }];
  } });
  const { response, socket } = await connectTo(t, proxy, 'public.example.test:443');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(lookups, ['public.example.test']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].host, '93.184.216.34');
  assert.equal(calls[0].family, 4);
  assert.equal(calls[0].port, 443);

  const browserBytes = Buffer.from([0x16, 0x03, 0x01, 0x00, 0xff, 0x80]);
  const received = once(tunnels[0], 'received');
  socket.write(browserBytes); await received;
  assert.deepEqual(Buffer.concat(tunnels[0].received), browserBytes);
  const originBytes = Buffer.from([0x17, 0x03, 0x03, 0xff, 0x00, 0x81]);
  const returned = once(socket, 'data');
  tunnels[0].push(originBytes);
  assert.deepEqual((await returned)[0], originBytes);
});

test('native proxy rejects private addresses and mixed DNS answers before opening any tunnel', { timeout: 5000 }, async t => {
  for (const authority of ['127.0.0.1:443', '2130706433:443', '0x7f000001:443', '10.0.0.1:443',
    '169.254.169.254:443', '[::1]:443', '[::ffff:127.0.0.1]:443', 'localhost:443', 'service.internal:443']) {
    const { proxy, calls } = await fixture(t);
    const { response } = await connectTo(t, proxy, authority);
    assert.ok(response.statusCode >= 400, authority);
    assert.equal(calls.length, 0, authority);
  }
  const { proxy, calls } = await fixture(t, { lookup: async () => [
    { address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 },
  ] });
  assert.ok((await connectTo(t, proxy, 'public.example.test:443')).response.statusCode >= 400);
  assert.equal(calls.length, 0);
});

test('native proxy validates each CONNECT separately when DNS changes', { timeout: 5000 }, async t => {
  let privateNow = false;
  const { proxy, calls } = await fixture(t, { lookup: async () => [
    { address: privateNow ? '127.0.0.1' : '93.184.216.34', family: 4 },
  ] });
  assert.equal((await connectTo(t, proxy, 'public.example.test:443')).response.statusCode, 200);
  privateNow = true;
  assert.ok((await connectTo(t, proxy, 'public.example.test:443')).response.statusCode >= 400);
  assert.equal(calls.length, 1);
});

test('native proxy rejects credentials, paths and malformed CONNECT ports without dialing', { timeout: 5000 }, async t => {
  const { proxy, calls } = await fixture(t);
  for (const authority of ['user:private-password@public.example.test:443', 'public.example.test:443/private',
    'public.example.test:443?token=private', 'public.example.test:443#fragment', 'https://public.example.test:443',
    'public.example.test', 'public.example.test:0', 'public.example.test:65536', 'public.example.test:nope',
    '[::1:443', 'public.example.test:443:444']) {
    const { response } = await connectTo(t, proxy, authority);
    assert.ok(response.statusCode >= 400, authority);
  }
  assert.equal(calls.length, 0);
});

test('native proxy does not forward ordinary HTTP proxy requests', { timeout: 5000 }, async t => {
  const { proxy, calls } = await fixture(t);
  const url = new URL(proxy.url);
  const request = http.get({ hostname: url.hostname, port: url.port, path: 'http://public.example.test/private', agent: false });
  t.after(() => request.destroy());
  const [response] = await once(request, 'response');
  assert.ok(response.statusCode >= 400);
  response.resume(); await once(response, 'end');
  assert.equal(calls.length, 0);
});

test('parser-rejected CONNECT syntax returns a bounded error without credentials or outbound traffic', { timeout: 5000 }, async t => {
  const { proxy, calls } = await fixture(t);
  const target = new URL(proxy.url);
  const socket = net.connect({ host: target.hostname, port: Number(target.port) });
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  let response = '';
  socket.on('data', chunk => { response += chunk.toString('ascii'); });
  const closed = once(socket, 'close');
  socket.write('CONNECT user:PRIVATE_CONNECT_VALUE@public.example.test:443 HTTP/1.Z\r\nHost: public.example.test:443\r\n\r\n');
  await closed;
  assert.equal(response, 'HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  assert.doesNotMatch(response, /PRIVATE_CONNECT_VALUE|public\.example\.test/);
  assert.equal(calls.length, 0);
});

test('explicit private-network opt-in permits a private CONNECT target', { timeout: 5000 }, async t => {
  const { proxy, calls } = await fixture(t, { allowPrivateNetwork: true });
  assert.equal((await connectTo(t, proxy, '127.0.0.1:443')).response.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].host, '127.0.0.1');
  assert.equal(calls[0].port, 443);
});

test('native proxy retains TLS bytes sent in the same packet as CONNECT headers', { timeout: 5000 }, async t => {
  const { proxy, tunnels } = await fixture(t);
  const url = new URL(proxy.url);
  const socket = net.connect({ host: url.hostname, port: Number(url.port) });
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  const tlsBytes = Buffer.from([0x16, 0x03, 0x01, 0x00, 0x03, 0xfa, 0x00, 0xff]);
  const reply = once(socket, 'data');
  socket.write(Buffer.concat([Buffer.from('CONNECT public.example.test:443 HTTP/1.1\r\nHost: public.example.test:443\r\n\r\n'), tlsBytes]));
  assert.match((await reply)[0].toString('ascii'), /^HTTP\/1\.1 200\b/);
  assert.equal(tunnels.length, 1);
  assert.deepEqual(Buffer.concat(tunnels[0].received), tlsBytes);
});

test('native proxy returns a bounded failure when outbound connection fails', { timeout: 5000 }, async t => {
  const { proxy, calls, tunnels } = await fixture(t, { connectError: new Error('PRIVATE_TRANSPORT_DETAILS') });
  const { response, head } = await connectTo(t, proxy, 'public.example.test:443');
  assert.ok(response.statusCode >= 400);
  assert.equal(calls.length, 1);
  assert.equal(tunnels[0].destroyed, true);
  assert.ok(!JSON.stringify(response.headers).includes('PRIVATE_TRANSPORT_DETAILS'));
  assert.ok(!head.toString().includes('PRIVATE_TRANSPORT_DETAILS'));
});

const dualStackLookup = async () => [
  { address: '2606:4700:4700::1111', family: 6 },
  { address: '93.184.216.34', family: 4 },
];

test('native proxy falls back from an unreachable validated IPv6 address to a validated IPv4 address', { timeout: 5000 }, async t => {
  const unavailable = Object.assign(new Error('PRIVATE_IPV6_DETAILS'), { code: 'ENETUNREACH' });
  const { proxy, calls, tunnels } = await fixture(t, { lookup: dualStackLookup, connectionResults: [unavailable, 'connect'] });
  const { response } = await connectTo(t, proxy, 'public.example.test:443');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(calls.map(call => ({ host: call.host, family: call.family })), [
    { host: '2606:4700:4700::1111', family: 6 }, { host: '93.184.216.34', family: 4 },
  ]);
  assert.ok(calls.every(call => call.port === 443));
  assert.equal(tunnels[0].destroyed, true);
  assert.equal(tunnels[1].destroyed, false);
});

test('native proxy races a second validated address when the first TCP connection stalls', { timeout: 5000 }, async t => {
  const { proxy, calls, tunnels } = await fixture(t, { lookup: dualStackLookup, connectionResults: ['stall', 'connect'] });
  const { response, socket } = await connectTo(t, proxy, 'public.example.test:443');
  assert.equal(response.statusCode, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].host, '93.184.216.34');
  assert.equal(tunnels[0].destroyed, true);
  const bytes = Buffer.from([0x16, 0x03, 0x01, 0xfe, 0x00]);
  const received = once(tunnels[1], 'received');
  socket.write(bytes); await received;
  assert.deepEqual(Buffer.concat(tunnels[1].received), bytes);
  assert.deepEqual(tunnels[0].received, []);
});

test('native proxy returns one safe failure after every validated address fails', { timeout: 5000 }, async t => {
  const { proxy, calls, tunnels } = await fixture(t, {
    lookup: dualStackLookup, connectError: new Error('PRIVATE_ALL_ADDRESSES_FAILED'),
  });
  const { response, head } = await connectTo(t, proxy, 'public.example.test:443');
  assert.ok(response.statusCode >= 400);
  assert.equal(calls.length, 2);
  assert.ok(tunnels.every(tunnel => tunnel.destroyed));
  assert.ok(!JSON.stringify(response.headers).includes('PRIVATE_ALL_ADDRESSES_FAILED'));
  assert.ok(!head.toString().includes('PRIVATE_ALL_ADDRESSES_FAILED'));
});

test('closing a native proxy cancels a pending connection race before another address is dialed', { timeout: 5000 }, async t => {
  const { proxy, calls, tunnels, dialed } = await fixture(t, { lookup: dualStackLookup, connectionResults: ['stall', 'connect'] });
  const firstDial = once(dialed, 'dial');
  const disconnected = assert.rejects(connectTo(t, proxy, 'public.example.test:443'));
  await firstDial;
  await proxy.close();
  await disconnected;
  // Wait beyond the address-race delay so a leaked retry would be observable.
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(calls.length, 1);
  assert.equal(tunnels[0].destroyed, true);
});

test('native proxy keeps a single overall CONNECT timeout for stalled addresses', { timeout: 5000 }, async t => {
  const { proxy, calls, tunnels } = await fixture(t, { lookup: dualStackLookup, timeout: 75,
    connectionResults: ['stall', 'stall'] });
  const { response } = await connectTo(t, proxy, 'public.example.test:443');
  assert.ok(response.statusCode >= 400);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(calls.length, 1);
  assert.ok(tunnels.every(tunnel => tunnel.destroyed));
});

test('closing a native proxy destroys active tunnels and is idempotent', { timeout: 5000 }, async t => {
  const { proxy, tunnels } = await fixture(t);
  const { socket } = await connectTo(t, proxy, 'public.example.test:443');
  const closed = once(socket, 'close');
  await proxy.close(); await closed;
  assert.equal(tunnels[0].destroyed, true);
  await proxy.close();
});
