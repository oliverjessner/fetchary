'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseCookieFile, createCookieJar } = require('../src/capture/cookies');

const root = 'https://example.test/account/profile';
const cookie = (extra = {}) => ({
  name: 'session', value: 'saved', domain: 'example.test', hostOnly: true,
  path: '/', secure: true, httpOnly: true, expires: -1, ...extra,
});
const snapshot = entries => parseCookieFile(JSON.stringify(entries));
const jarFor = (entries = [cookie()]) => createCookieJar(snapshot(entries), root);
function headers(...values) {
  const result = new Headers();
  for (const value of values) result.append('set-cookie', value);
  return result;
}
const sent = (jar, url = root) => jar.header(url).split('; ').filter(Boolean);

test('response cookies replace the saved identity and update browser-import metadata', () => {
  const jar = jarFor();
  jar.storeFromResponse(root, headers('session=rotated; Path=/; Secure; HttpOnly; SameSite=Lax'));
  assert.deepEqual(sent(jar), ['session=rotated']);
  assert.deepEqual(jar.browserCookies(), [{
    name: 'session', value: 'rotated', domain: 'example.test', path: '/',
    secure: true, httpOnly: true, sameSite: 'Lax',
  }]);
});

test('hostOnly controls delivery but is not part of a cookie replacement identity', () => {
  const jar = jarFor();
  const child = 'https://sub.example.test/account/profile';
  assert.equal(jar.header(child), '');
  jar.storeFromResponse(root, headers('session=domain; Domain=.EXAMPLE.TEST; Path=/; Secure'));
  assert.deepEqual(sent(jar), ['session=domain']);
  assert.deepEqual(sent(jar, child), ['session=domain']);
  jar.storeFromResponse(root, headers('session=host; Path=/; Secure'));
  assert.deepEqual(sent(jar), ['session=host']);
  assert.equal(jar.header(child), '');
  jar.storeFromResponse(root, headers('session=deleted; Domain=example.test; Path=/; Max-Age=0; Secure'));
  assert.equal(jar.header(root), '');
});

test('same-named cookies on different domains and paths keep independent identities', () => {
  const jar = jarFor([cookie({ hostOnly: false }), cookie({ value: 'account', path: '/account' })]);
  const child = 'https://sub.example.test/account/profile';
  jar.storeFromResponse(child, headers('session=child; Path=/account; Secure'));
  assert.deepEqual(sent(jar), ['session=account', 'session=saved']);
  assert.deepEqual(sent(jar, child), ['session=child', 'session=saved']);
  jar.storeFromResponse(child, headers('session=gone; Path=/account; Secure; Max-Age=0'));
  assert.deepEqual(sent(jar, child), ['session=saved']);
  assert.deepEqual(sent(jar), ['session=account', 'session=saved']);
  jar.storeFromResponse(root, headers('session=root-new; Domain=example.test; Path=/; Secure'));
  assert.deepEqual(sent(jar), ['session=account', 'session=root-new']);
  assert.deepEqual(sent(jar, 'https://example.test/accounting'), ['session=root-new']);
});

test('deletions remain deleted through later responses and browser imports', () => {
  for (const expiration of ['Max-Age=0', 'Max-Age=-1', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT']) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=deleted; Path=/; Secure; ${expiration}`));
    jar.storeFromResponse(root, headers('other=retained; Path=/; Secure'));
    assert.deepEqual(sent(jar), ['other=retained']);
    assert.deepEqual(jar.browserCookies().map(item => item.name), ['other']);
    jar.storeFromResponse(root, headers());
    assert.deepEqual(sent(jar), ['other=retained']);
  }
});

test('expired response cookies accept a deletion placeholder containing spaces', () => {
  for (const expiration of ['Max-Age=0', 'Max-Age=-1', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT']) {
    const jar = jarFor([cookie(), cookie({ name: 'other', value: 'retained' })]);
    jar.storeFromResponse(root, headers(`session=delete me; Path=/; Secure; HttpOnly; SameSite=None; ${expiration}`));
    assert.deepEqual(sent(jar), ['other=retained']);
    assert.deepEqual(jar.browserCookies().map(item => item.name), ['other']);
    jar.storeFromResponse(root, headers('later=retained; Path=/; Secure'));
    assert.deepEqual(sent(jar), ['other=retained', 'later=retained']);
  }
});

test('deletion placeholders respect Max-Age precedence in either attribute order', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2030, 0, 1) });
  for (const attributes of [
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=10',
    'Max-Age=10; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ]) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=delete me; Path=/; Secure; ${attributes}`));
    // This is an active cookie, so the invalid value cannot replace or delete it.
    assert.deepEqual(sent(jar), ['session=saved']);
    jar.storeFromResponse(root, headers(`session=renewed; Path=/; Secure; ${attributes}`));
    assert.deepEqual(sent(jar), ['session=renewed']);
    assert.equal(jar.browserCookies()[0].expires, Date.now() / 1000 + 10);
  }
  for (const attributes of [
    'Expires=Thu, 01 Jan 2099 00:00:00 GMT; Max-Age=0',
    'Max-Age=0; Expires=Thu, 01 Jan 2099 00:00:00 GMT',
  ]) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=delete me; Path=/; Secure; ${attributes}`));
    assert.equal(jar.header(root), '');
    assert.deepEqual(jar.browserCookies(), []);
  }
});

test('invalid active response cookie values remain rejected without changing saved cookies', () => {
  for (const expiration of ['', '; Max-Age=60', '; Expires=Thu, 01 Jan 2099 00:00:00 GMT']) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(
      `session=delete me; Path=/; Secure${expiration}`,
      `new=delete me; Path=/; Secure${expiration}`,
    ));
    assert.deepEqual(sent(jar), ['session=saved']);
    assert.equal(jar.browserCookies().length, 1);
  }
});

test('spaced deletion placeholders remove only the exact domain-path-name identity', () => {
  const child = 'https://sub.example.test/account/profile';
  const jar = jarFor([
    cookie({ hostOnly: false }),
    cookie({ value: 'account', path: '/account' }),
    cookie({ value: 'child', domain: 'sub.example.test', hostOnly: false }),
    cookie({ value: 'sibling', domain: 'other.example.test' }),
    cookie({ name: 'other', value: 'retained' }),
  ]);
  const before = jar.browserCookies();
  jar.storeFromResponse(child, headers('session=delete me; Domain=.SUB.EXAMPLE.TEST; Path=/; Secure; Max-Age=0'));
  assert.deepEqual(jar.browserCookies(), before.filter(item => item.domain !== '.sub.example.test'));
  assert.deepEqual(sent(jar, child), ['session=saved']);
  assert.deepEqual(sent(jar), ['session=account', 'session=saved', 'other=retained']);
  jar.storeFromResponse(root, headers('session=delete me; Path=/account; Secure; Expires=Thu, 01 Jan 1970 00:00:00 GMT'));
  assert.deepEqual(jar.browserCookies(), before.filter(item => item.domain !== '.sub.example.test' && item.path !== '/account'));
  assert.deepEqual(sent(jar, 'https://other.example.test/'), ['session=saved', 'session=sibling']);
});

test('spaced deletion placeholders preserve host-only delivery and replacement identity rules', () => {
  const child = 'https://sub.example.test/';
  for (const hostOnly of [true, false]) {
    const jar = jarFor([cookie({ hostOnly })]);
    assert.equal(jar.header(child), hostOnly ? '' : 'session=saved');
    // HostOnly is a delivery boundary, not part of the replacement key.
    const domain = hostOnly ? '; Domain=.example.test' : '';
    jar.storeFromResponse(root, headers(`session=delete me; Path=/; Secure; Max-Age=0${domain}`));
    assert.equal(jar.header(root), '');
    assert.equal(jar.header(child), '');
    assert.deepEqual(jar.browserCookies(), []);
  }
});

test('expired placeholders still enforce cookie identities, attributes and prefix restrictions', () => {
  const entries = [cookie(), cookie({ name: '__Secure-session' }), cookie({ name: '__Host-session' })];
  const values = [
    'bad name=delete me; Path=/; Secure',
    'session=delete me; Domain=other.test; Path=/; Secure',
    'session=delete me; Domain=example.test/invalid; Path=/; Secure',
    'session=delete me; Domain=example.test:80; Path=/; Secure',
    'session=delete me; Domain=example%2Etest; Path=/; Secure',
    'session=delete me; Domain=example.test.; Path=/; Secure',
    'session=delete me; Path=/bad path; Secure',
    'session=delete me; Path=/; SameSite=None',
    'session=delete me; Path=/; Secure; Partitioned',
    '__Secure-session=delete me; Path=/',
    '__Host-session=delete me; Path=/; Secure; Domain=example.test',
    '__Host-session=delete me; Path=/account; Secure',
    '__Host-session=delete me; Secure',
  ];
  for (const value of values) {
    const jar = jarFor(entries);
    const before = jar.browserCookies();
    assert.doesNotThrow(() => jar.storeFromResponse(root, headers(`${value}; Max-Age=0`)));
    assert.deepEqual(jar.browserCookies(), before);
  }
});

test('spaced deletion placeholders cannot bypass HTTPS downgrade protections', () => {
  const downgrade = 'http://example.test/account/profile';
  for (const attributes of [
    'Path=/; Max-Age=0',
    'Domain=example.test; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'Path=/; Max-Age=0; Secure',
  ]) {
    const jar = jarFor();
    jar.storeFromResponse(downgrade, headers(`session=delete me; ${attributes}`));
    assert.deepEqual(sent(jar), ['session=saved']);
    assert.equal(jar.header(downgrade), '');
  }
});

test('expired placeholders retain original value control-character and size limits', () => {
  const controls = [...Array.from({ length: 32 }, (_, code) => String.fromCharCode(code)),
    ...Array.from({ length: 33 }, (_, code) => String.fromCharCode(127 + code))];
  for (const control of controls) {
    const jar = jarFor();
    const value = `session=delete${control}me; Path=/; Secure; Max-Age=0`;
    // Avoid Headers normalizing or rejecting raw values before the jar sees them.
    assert.doesNotThrow(() => jar.storeFromResponse(root, { getSetCookie: () => [value] }));
    assert.deepEqual(sent(jar), ['session=saved']);
  }
  const maximum = 4096 - 'session'.length;
  for (const deletionValue of [`delete ${'x'.repeat(maximum)}`, `"${'x'.repeat(maximum)}"`]) {
    const jar = jarFor();
    jar.storeFromResponse(root, { getSetCookie: () => [`session=${deletionValue}; Path=/; Secure; Max-Age=0`] });
    assert.deepEqual(sent(jar), ['session=saved']);
  }
  const jar = jarFor();
  const boundary = `delete ${'x'.repeat(maximum - 'delete '.length)}`;
  jar.storeFromResponse(root, headers(`session=${boundary}; Path=/; Secure; Max-Age=0`));
  assert.equal(jar.header(root), '');
});

test('Max-Age takes precedence over Expires in either attribute order and expires at request time', t => {
  const now = Date.UTC(2030, 0, 1);
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const attributes of [
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=10',
    'Max-Age=10; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ]) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=renewed; Path=/; Secure; ${attributes}`));
    assert.deepEqual(sent(jar), ['session=renewed']);
    assert.equal(jar.browserCookies()[0].expires, Math.floor(Date.now() / 1000) + 10);
    t.mock.timers.tick(10000);
    assert.equal(jar.header(root), '');
    assert.deepEqual(jar.browserCookies(), []);
  }
  for (const attributes of [
    'Expires=Thu, 01 Jan 2099 00:00:00 GMT; Max-Age=0',
    'Max-Age=0; Expires=Thu, 01 Jan 2099 00:00:00 GMT',
  ]) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=deleted; Path=/; Secure; ${attributes}`));
    assert.equal(jar.header(root), '');
  }
});

test('Max-Age preserves the full lifetime when the response arrives between whole seconds', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2030, 0, 1) + 750 });
  const jar = jarFor();
  jar.storeFromResponse(root, headers('session=one-second; Path=/; Secure; Max-Age=1'));
  t.mock.timers.tick(999);
  assert.deepEqual(sent(jar), ['session=one-second']);
  t.mock.timers.tick(1);
  assert.equal(jar.header(root), '');
  assert.deepEqual(jar.browserCookies(), []);
});

test('invalid Max-Age falls back to Expires and invalid expiration attributes leave a session cookie', () => {
  for (const maxAge of ['invalid', '+10', '1.5', '', '10seconds']) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=deleted; Path=/; Secure; Max-Age=${maxAge}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`));
    assert.equal(jar.header(root), '');
  }
  const jar = jarFor();
  jar.storeFromResponse(root, headers('session=session-only; Path=/; Secure; Max-Age=invalid; Expires=invalid'));
  assert.deepEqual(sent(jar), ['session=session-only']);
  assert.equal(jar.browserCookies()[0].expires, undefined);
});

test('absolute response expiration is checked for each later request', t => {
  const now = Date.UTC(2030, 0, 1);
  t.mock.timers.enable({ apis: ['Date'], now });
  const jar = jarFor();
  const expires = new Date(now + 5000).toUTCString();
  jar.storeFromResponse(root, headers(`session=short-lived; Path=/; Secure; Expires=${expires}`));
  t.mock.timers.tick(4999);
  assert.deepEqual(sent(jar), ['session=short-lived']);
  t.mock.timers.tick(1);
  assert.equal(jar.header(root), '');
  assert.deepEqual(jar.browserCookies(), []);
});

test('default paths use the response directory and path matching respects segment boundaries', () => {
  const jar = jarFor();
  jar.storeFromResponse('https://example.test/account/settings/edit?ignored=/elsewhere', headers(
    'directory=default; Secure',
    'invalidPath=default; Path=relative; Secure',
    'explicit=root; Path=/; Secure',
  ));
  assert.deepEqual(sent(jar, 'https://example.test/account/settings/view'), [
    'directory=default', 'invalidPath=default', 'session=saved', 'explicit=root',
  ]);
  assert.deepEqual(sent(jar, 'https://example.test/account/settings'), [
    'directory=default', 'invalidPath=default', 'session=saved', 'explicit=root',
  ]);
  assert.deepEqual(sent(jar, 'https://example.test/account/settings-other'), ['session=saved', 'explicit=root']);
  jar.storeFromResponse('https://example.test/top', headers('top=root; Secure'));
  assert.ok(sent(jar).includes('top=root'));
});

test('multiple Set-Cookie fields and combined fallback headers preserve Expires commas and order', () => {
  const values = [
    'session=first; Path=/; Secure; Expires=Thu, 01 Jan 2099 00:00:00 GMT',
    'csrf="ajax:token"; Path=/; Secure; Expires=Thu, 01 Jan 2099 00:00:00 GMT',
    'session=last; Path=/; Secure',
    'temporary=gone; Path=/; Secure; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  for (const responseHeaders of [
    headers(...values),
    { get: name => name.toLowerCase() === 'set-cookie' ? values.join(', ') : null },
    // getSetCookie is authoritative; a lossy generic get must not be used.
    { getSetCookie: () => values, get: () => 'session=wrong; Path=/; Secure' },
  ]) {
    const jar = jarFor();
    jar.storeFromResponse(root, responseHeaders);
    assert.deepEqual(sent(jar), ['session=last', 'csrf="ajax:token"']);
  }
});

test('authoritative Set-Cookie fields preserve commas and equals signs inside a legal Path', () => {
  const value = 'pathCookie=value; Path=/account,shadow=value; Secure';
  for (const responseHeaders of [
    headers(value),
    { getSetCookie: () => [value], get: () => { throw new Error('must use separate fields'); } },
  ]) {
    const jar = jarFor();
    jar.storeFromResponse(root, responseHeaders);
    assert.deepEqual(sent(jar), ['session=saved']);
    assert.deepEqual(sent(jar, 'https://example.test/account,shadow=value'), ['pathCookie=value', 'session=saved']);
    assert.deepEqual(sent(jar, 'https://example.test/account,shadow=value/child'), ['pathCookie=value', 'session=saved']);
    assert.deepEqual(sent(jar, 'https://example.test/account,shadow=value-other'), ['session=saved']);
    assert.deepEqual(jar.browserCookies().map(item => item.name), ['session', 'pathCookie']);
  }
});

test('legacy cookie dates normalize two-digit years without treating arbitrary numbers as dates', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2030, 0, 1) });
  for (const [expires, year] of [
    ['Wednesday, 01-Jan-38 00:00:00 GMT', 2038],
    ['Wed, 01 Jan 69 00:00:00 GMT', 2069],
  ]) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=legacy; Path=/; Secure; Expires=${expires}`));
    assert.deepEqual(sent(jar), ['session=legacy']);
    assert.equal(jar.browserCookies()[0].expires, Date.UTC(year, 0, 1) / 1000);
  }
  for (const expires of ['Thu, 01 Jan 70 00:00:00 GMT', 'Friday, 01-Jan-99 00:00:00 GMT']) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=expired; Path=/; Secure; Expires=${expires}`));
    assert.equal(jar.header(root), '');
  }
  const jar = jarFor();
  jar.storeFromResponse(root, headers('session=session-only; Path=/; Secure; Expires=0'));
  assert.deepEqual(sent(jar), ['session=session-only']);
  assert.equal(jar.browserCookies()[0].expires, undefined);
});

test('impossible calendar dates are ignored while leap-day expiration and Max-Age remain effective', t => {
  const now = Date.UTC(2030, 0, 1);
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const expires of ['Tue, 31 Feb 2099 00:00:00 GMT', 'Mon, 29 Feb 2100 00:00:00 GMT']) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=session-only; Path=/; Secure; Expires=${expires}`));
    assert.deepEqual(sent(jar), ['session=session-only']);
    assert.equal(jar.browserCookies()[0].expires, undefined);
    jar.storeFromResponse(root, headers(`session=renewed; Path=/; Secure; Expires=${expires}; Max-Age=60`));
    assert.deepEqual(sent(jar), ['session=renewed']);
    assert.equal(jar.browserCookies()[0].expires, now / 1000 + 60);
    jar.storeFromResponse(root, headers(`session=deleted; Path=/; Secure; Max-Age=0; Expires=${expires}`));
    assert.equal(jar.header(root), '');
  }
  const jar = jarFor();
  jar.storeFromResponse(root, headers('session=leap-day; Path=/; Secure; Expires=Sun, 29 Feb 2032 00:00:00 GMT'));
  assert.deepEqual(sent(jar), ['session=leap-day']);
  assert.equal(jar.browserCookies()[0].expires, Date.UTC(2032, 1, 29) / 1000);
});

test('very large Max-Age values saturate rather than rejecting renewal or creating an infinite expiration', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2030, 0, 1) });
  for (const maxAge of ['9223372036854775807', '9'.repeat(1000)]) {
    const jar = jarFor();
    jar.storeFromResponse(root, headers(`session=long-lived; Path=/; Secure; Max-Age=${maxAge}`));
    assert.deepEqual(sent(jar), ['session=long-lived']);
    assert.equal(jar.browserCookies()[0].expires, 253402300799);
  }
  const jar = jarFor();
  jar.storeFromResponse(root, headers(`session=deleted; Path=/; Secure; Max-Age=-${'9'.repeat(1000)}`));
  assert.equal(jar.header(root), '');
});

test('response cookies enforce host-only scope, valid Domain matching and the original hostname tree', () => {
  const jar = jarFor();
  jar.storeFromResponse('https://sub.example.test/account/profile', headers(
    'host=child-only; Path=/; Secure',
    'domain=descendants; Domain=sub.example.test; Path=/; Secure',
    'parent=shared; Domain=.example.test; Path=/; Secure',
    'foreign=blocked; Domain=other.test; Path=/; Secure',
    'suffix=blocked; Domain=ample.test; Path=/; Secure',
  ));
  assert.deepEqual(sent(jar), ['session=saved', 'parent=shared']);
  assert.deepEqual(sent(jar, 'https://sub.example.test/'), ['host=child-only', 'domain=descendants', 'parent=shared']);
  assert.deepEqual(sent(jar, 'https://nested.sub.example.test/'), ['domain=descendants', 'parent=shared']);
  for (const url of ['https://other.test/', 'https://example.test.evil.test/']) assert.equal(jar.header(url), '');
  jar.storeFromResponse('https://other.test/', headers('session=poisoned; Domain=example.test; Path=/; Secure'));
  assert.deepEqual(sent(jar), ['session=saved', 'parent=shared']);
});

test('Secure cookies are not sent over HTTP and HTTP responses cannot set Secure cookies', () => {
  const jar = jarFor();
  jar.storeFromResponse(root, headers('secure=private; Path=/; Secure', 'plain=public; Path=/'));
  const downgrade = 'http://example.test/account/profile';
  assert.deepEqual(sent(jar, downgrade), ['plain=public']);
  jar.storeFromResponse(downgrade, headers('secure=injected; Path=/; Secure', 'httpSecure=blocked; Path=/; Secure'));
  assert.deepEqual(sent(jar), ['session=saved', 'secure=private', 'plain=public']);
});

test('HTTP downgrade responses cannot overwrite or delete stored Secure credentials without a Secure attribute', () => {
  const jar = jarFor();
  const downgrade = 'http://example.test/account/profile';
  for (const value of [
    'session=attacker; Path=/',
    'session=attacker; Domain=example.test; Path=/',
    'session=deleted; Path=/; Max-Age=0',
    'session=deleted; Domain=example.test; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ]) {
    jar.storeFromResponse(downgrade, headers(value));
    assert.deepEqual(sent(jar), ['session=saved']);
    assert.equal(jar.header(downgrade), '');
  }
  jar.storeFromResponse(downgrade, headers('plain=allowed; Path=/'));
  assert.deepEqual(sent(jar, downgrade), ['plain=allowed']);
  assert.deepEqual(sent(jar), ['session=saved', 'plain=allowed']);
});

test('response cookie prefixes require their Secure, host-only and explicit root-path constraints', () => {
  const jar = jarFor();
  jar.storeFromResponse('https://example.test/', headers(
    '__Secure-valid=accepted; Secure; Path=/',
    '__Secure-invalid=blocked; Path=/',
    '__Host-valid=accepted; Secure; Path=/',
    '__Host-domain=blocked; Secure; Path=/; Domain=example.test',
    '__Host-path=blocked; Secure; Path=/account',
    '__Host-default=blocked; Secure',
  ));
  assert.deepEqual(sent(jar), ['session=saved', '__Secure-valid=accepted', '__Host-valid=accepted']);
  jar.storeFromResponse('http://example.test/', headers(
    '__Secure-http=blocked; Secure; Path=/', '__Host-http=blocked; Secure; Path=/',
  ));
  assert.deepEqual(sent(jar), ['session=saved', '__Secure-valid=accepted', '__Host-valid=accepted']);
});

test('invalid response cookies are ignored independently without exposing values through errors', () => {
  const jar = jarFor();
  const secret = 'PRIVATE_COOKIE_VALUE';
  const values = [
    `bad name=${secret}; Path=/; Secure`,
    `injection=${secret}\r\nInjected: yes; Path=/; Secure`,
    `foreign=${secret}; Domain=attacker.test; Path=/; Secure`,
    `badDomain=${secret}; Domain=example.test/invalid; Path=/; Secure`,
    `portDomain=${secret}; Domain=example.test:80; Path=/; Secure`,
    `encodedDomain=${secret}; Domain=example%2Etest; Path=/; Secure`,
    `oversized=${secret}${'x'.repeat(4096)}; Path=/; Secure`,
    'valid=accepted; Path=/; Secure',
  ];
  assert.doesNotThrow(() => jar.storeFromResponse(root, { getSetCookie: () => values }));
  assert.deepEqual(sent(jar), ['session=saved', 'valid=accepted']);
});

test('IPv4 and bracketed IPv6 cookies remain host-only and accept only the exact response host', () => {
  for (const [domain, other] of [
    ['203.0.113.8', '203.0.113.80'],
    ['[2001:db8::1]', '[2001:db8::2]'],
  ]) {
    const target = `https://${domain}/account/profile`;
    const saved = snapshot([cookie({ domain, hostOnly: false })]);
    assert.equal(saved[0].hostOnly, true);
    const jar = createCookieJar(saved, target);
    assert.equal(jar.header(target), 'session=saved');
    jar.storeFromResponse(target, headers(
      `session=updated; Domain=${domain}; Path=/; Secure`,
      `foreign=blocked; Domain=${other}; Path=/; Secure`,
    ));
    assert.equal(jar.header(target), 'session=updated');
    assert.equal(jar.header(`https://${other}/account/profile`), '');
    assert.deepEqual(jar.browserCookies().map(item => item.domain), [domain]);
  }
});

test('response mutations do not alter the original snapshot or another jar made from it', () => {
  const saved = snapshot([cookie()]);
  const before = structuredClone(saved);
  const first = createCookieJar(saved, root);
  const second = createCookieJar(saved, root);
  first.storeFromResponse(root, headers('session=rotated; Path=/; Secure'));
  assert.deepEqual(sent(first), ['session=rotated']);
  assert.deepEqual(sent(second), ['session=saved']);
  first.storeFromResponse(root, headers('session=deleted; Path=/; Secure; Max-Age=0'));
  assert.equal(first.header(root), '');
  assert.deepEqual(sent(second), ['session=saved']);
  assert.deepEqual(saved, before);
  assert.deepEqual(sent(createCookieJar(saved, root)), ['session=saved']);
});

test('imported HostOnly and Domain duplicates normalize to one name-domain-path identity', () => {
  for (const entries of [
    [cookie({ value: 'host' }), cookie({ value: 'domain', domain: '.example.test', hostOnly: false })],
    [cookie({ value: 'domain', domain: '.example.test', hostOnly: false }), cookie({ value: 'host' })],
  ]) {
    const saved = snapshot(entries);
    const final = entries.at(-1);
    assert.equal(saved.length, 1);
    const jar = createCookieJar(saved, root);
    assert.deepEqual(sent(jar), [`session=${final.value}`]);
    assert.equal(jar.header('https://sub.example.test/'), final.hostOnly ? '' : `session=${final.value}`);
  }
});
