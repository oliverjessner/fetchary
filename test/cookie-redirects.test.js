'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { inspect } = require('node:util');
const api = require('../src');
const { main } = require('../cli');
const { parseCookieFile, createCookieJar } = require('../src/capture/cookies');
const { readResource } = require('../src/capture/http');
const { saveSession } = require('../src/auth/sessions');

const origin = 'https://www.redirect.test';
const start = `${origin}/profile/start`;
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const cookie = (extra = {}) => ({ name: 'li_at', value: 'old-fixture-session', domain: 'www.redirect.test', hostOnly: true,
  path: '/', secure: true, httpOnly: true, expires: -1, ...extra });
const settings = { mode: 'http', profileRotation: 'off', lookup: publicLookup, cacheTtlMs: 0 };

function directory(t) {
  const result = fs.mkdtempSync(path.join(os.tmpdir(), 'fetchary-redirect-cookie-'));
  fs.chmodSync(result, 0o700);
  t.after(() => fs.rmSync(result, { recursive: true, force: true }));
  return result;
}
function cookieFile(t, cookies = [cookie()]) {
  const file = path.join(directory(t), 'cookies.json');
  fs.writeFileSync(file, JSON.stringify(cookies), { mode: 0o600 });
  return file;
}
function redirect(location, cookies = [], status = 302) {
  const headers = new Headers({ location });
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(null, { status, headers });
}
function page(text = 'Reached target') {
  return new Response(`<html><body><p>${text}</p></body></html>`, { headers: { 'content-type': 'text/html' } });
}
function tokens(header) { return header ? header.split('; ').sort() : []; }

// These fixtures deliberately contain no real credentials or external requests.
test('every supported redirect applies a response cookie before requesting the target', async t => {
  for (const status of [301, 302, 303, 307, 308]) await t.test(String(status), async t => {
    const file = cookieFile(t); const before = fs.readFileSync(file); const seen = [];
    const result = await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
      seen.push(options.headers.cookie);
      if (target === start) return redirect('/profile/end', ['li_at=renewed-fixture-session; HttpOnly; Secure; Path=/'], status);
      assert.equal(target, `${origin}/profile/end`);
      // The old implementation repeats this loop until its redirect limit.
      return options.headers.cookie === 'li_at=renewed-fixture-session' ? page() : redirect('/profile/start');
    } });
    assert.equal(result.data, 'Reached target');
    assert.deepEqual(seen, ['li_at=old-fixture-session', 'li_at=renewed-fixture-session']);
    assert.equal(result.cache.ttlMs, 0);
    assert.ok(!JSON.stringify(result).includes('fixture-session'));
    assert.deepEqual(fs.readFileSync(file), before);
  });
});

test('deletion removes only the matching cookie and cannot resurrect the saved value on later hops', async t => {
  const file = cookieFile(t, [cookie(), cookie({ name: 'retained', value: 'keep' })]); const seen = [];
  await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
    seen.push(options.headers.cookie);
    if (target === start) return redirect('/profile/middle', ['li_at=deleted; Max-Age=0; Expires=Thu, 01 Jan 2099 00:00:00 GMT; Secure; Path=/']);
    if (target.endsWith('/middle')) return redirect('/profile/end');
    return page();
  } });
  assert.deepEqual(seen, ['li_at=old-fixture-session; retained=keep', 'retained=keep', 'retained=keep']);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].value, 'old-fixture-session');
});

test('302 deletions with spaced placeholders remove domain cookies before every following redirect', async t => {
  const origin = 'https://www.example.test'; const start = `${origin}/profile/start`;
  const file = cookieFile(t, [
    cookie({ name: 'session', domain: '.www.example.test', hostOnly: false }),
    cookie({ name: 'login', value: 'old-parent-session', domain: '.example.test', hostOnly: false }),
    cookie({ name: 'retained', value: 'keep', domain: '.example.test', hostOnly: false }),
  ]);
  const before = fs.readFileSync(file); const seen = [];
  const result = await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
    seen.push(options.headers.cookie);
    if (target === start) return redirect('/profile/middle', [
      'session=delete me; Domain=.www.example.test; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=None',
      'login=delete me; Domain=.example.test; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; SameSite=None',
    ]);
    // Repeating either stale credential recreates the original redirect loop.
    if (options.headers.cookie !== 'retained=keep') return redirect('/profile/start');
    return target.endsWith('/middle') ? redirect('/profile/end') : page();
  } });
  assert.equal(result.data, 'Reached target');
  assert.deepEqual(seen, ['session=old-fixture-session; login=old-parent-session; retained=keep', 'retained=keep', 'retained=keep']);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('Max-Age takes precedence over Expires, while invalid Max-Age falls back to Expires', async t => {
  for (const [attributes, expected] of [
    ['Max-Age=3600; Expires=Thu, 01 Jan 1970 00:00:00 GMT', 'li_at=updated'],
    ['Max-Age=0; Expires=Thu, 01 Jan 2099 00:00:00 GMT', undefined],
    ['Max-Age=-30; Expires=Thu, 01 Jan 2099 00:00:00 GMT', undefined],
    ['Expires=Thu, 01 Jan 1970 00:00:00 GMT', undefined],
    ['Expires=Thu, 01 Jan 2099 00:00:00 GMT', 'li_at=updated'],
    ['Max-Age=invalid; Expires=Thu, 01 Jan 1970 00:00:00 GMT', undefined],
    ['Max-Age=1.5; Expires=Thu, 01 Jan 2099 00:00:00 GMT', 'li_at=updated'],
  ]) await t.test(attributes, async t => {
    const file = cookieFile(t); let requests = 0;
    await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
      requests++;
      if (target === start) return redirect('/profile/end', [`li_at=updated; ${attributes}; Path=/; Secure`]);
      assert.equal(options.headers.cookie, expected);
      return page();
    } });
    assert.equal(requests, 2);
  });
});

test('cookie identity is name/domain/path and HostOnly changes replace that identity', async t => {
  const file = cookieFile(t, [
    cookie({ value: 'host-root' }),
    cookie({ domain: '.redirect.test', hostOnly: false, value: 'parent-root' }),
    cookie({ path: '/profile', value: 'host-profile' }),
    cookie({ name: 'other', value: 'untouched' }),
  ]);
  const seen = [];
  await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
    seen.push(tokens(options.headers.cookie));
    if (target === start) return redirect('/profile/second', [
      'li_at=domain-root; Domain=www.redirect.test; Secure; Path=/',
      'li_at=remove-parent; Domain=redirect.test; Secure; Path=/; Max-Age=0',
    ]);
    if (target.endsWith('/second')) return redirect('/profile/end', ['li_at=host-again; Secure; Path=/']);
    return page();
  } });
  assert.deepEqual(seen, [
    ['li_at=host-profile', 'li_at=host-root', 'li_at=parent-root', 'other=untouched'].sort(),
    ['li_at=domain-root', 'li_at=host-profile', 'other=untouched'].sort(),
    ['li_at=host-again', 'li_at=host-profile', 'other=untouched'].sort(),
  ]);
});

test('default response paths, path boundaries and longer path ordering survive redirects', async t => {
  const file = cookieFile(t); const seen = [];
  await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
    seen.push(options.headers.cookie);
    if (target === start) return redirect('/profile/next', [
      'li_at=path-specific; Secure',
      'defaulted=invalid-path-falls-back; Path=relative; Secure',
    ]);
    if (target.endsWith('/next')) return redirect('/profileish/end');
    return page();
  } });
  assert.equal(seen[0], 'li_at=old-fixture-session');
  assert.deepEqual(tokens(seen[1]), ['defaulted=invalid-path-falls-back', 'li_at=old-fixture-session', 'li_at=path-specific'].sort());
  assert.ok(seen[1].indexOf('li_at=path-specific') < seen[1].indexOf('li_at=old-fixture-session'));
  assert.equal(seen[2], 'li_at=old-fixture-session');
});

test('response cookies obey domain, HostOnly, Secure and the original hostname boundary', async t => {
  const file = cookieFile(t); const seen = [];
  const child = 'https://child.www.redirect.test/profile/child';
  const downgrade = 'http://www.redirect.test/profile/plain';
  const unrelated = 'https://attacker.test/profile/foreign';
  await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
    seen.push({ target, cookie: tokens(options.headers.cookie) });
    if (target === start) return redirect(child, [
      'shared=domain-cookie; Domain=www.redirect.test; Secure; Path=/',
      'local=host-cookie; Secure; Path=/',
      'foreign=do-not-send; Domain=attacker.test; Secure; Path=/',
      'lookalike=do-not-send; Domain=redirect.test.evil.test; Secure; Path=/',
    ]);
    if (target === child) return redirect(downgrade);
    if (target === downgrade) return redirect(unrelated, ['plain=allowed-http; Path=/']);
    if (target === unrelated) return redirect(`${origin}/profile/end`, [
      'li_at=foreign-overwrite; Domain=www.redirect.test; Secure; Path=/',
    ]);
    return page();
  } });
  assert.deepEqual(seen[1].cookie, ['shared=domain-cookie']);
  assert.deepEqual(seen[2].cookie, []);
  assert.deepEqual(seen[3].cookie, []);
  assert.deepEqual(seen[4].cookie, ['li_at=old-fixture-session', 'local=host-cookie', 'plain=allowed-http', 'shared=domain-cookie'].sort());
});

test('one extraction shares final response updates with its subsequent favicon downloads', async t => {
  const file = cookieFile(t); const seen = [];
  const result = await api.extractFavicon(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
    seen.push({ target, cookie: options.headers.cookie });
    if (target === start) return new Response('<html><head><link rel="icon" href="/icon.svg"></head><body>Account</body></html>', {
      headers: { 'content-type': 'text/html', 'set-cookie': 'li_at=asset-session; Secure; Path=/' },
    });
    if (target === `${origin}/icon.svg`) return new Response('<svg width="64" height="64"></svg>', { headers: { 'content-type': 'image/svg+xml' } });
    return new Response('', { status: 404 });
  } });
  assert.equal(result.image.url, `${origin}/icon.svg`);
  assert.equal(seen.find(request => request.target === `${origin}/icon.svg`).cookie, 'li_at=asset-session');
});

test('independent extractions reload the same cookie snapshot without sharing mutations', async t => {
  const file = cookieFile(t); const before = fs.readFileSync(file); const client = api.createExtractor(settings);
  const run = name => client.extractText(`${origin}/profile/${name}`, { cookieFile: file, fetch: async (target, options) => {
    if (target.endsWith(`/${name}`)) {
      assert.equal(options.headers.cookie, 'li_at=old-fixture-session');
      return redirect(`/profile/${name}/end`, [`li_at=${name}; Secure; Path=/`]);
    }
    assert.equal(options.headers.cookie, `li_at=${name}`);
    return page(name);
  } });
  const results = await Promise.all([run('first'), run('second')]);
  assert.deepEqual(results.map(result => result.data), ['first', 'second']);
  assert.equal((await run('third')).data, 'third');
  assert.deepEqual(fs.readFileSync(file), before);
});

test('saved-session redirects remain in memory and separate subsequent calls and sessions', async t => {
  const sessionDir = directory(t);
  for (const [name, value] of [['one', 'saved-one'], ['two', 'saved-two']]) await saveSession(name, {
    version: 1, origin, savedAt: new Date().toISOString(), cookies: [cookie({ value })],
  }, { sessionDir });
  const before = new Map(['one', 'two'].map(name => [name, fs.readFileSync(path.join(sessionDir, `${name}.json`))]));
  const run = name => api.extractText(start, { ...settings, session: name, sessionDir, fetch: async (target, options) => {
    if (target === start) {
      assert.equal(options.headers.cookie, `li_at=saved-${name}`);
      return redirect('/profile/end', [`li_at=updated-${name}; Secure; Path=/`]);
    }
    assert.equal(options.headers.cookie, `li_at=updated-${name}`);
    return page(name);
  } });
  assert.deepEqual((await Promise.all([run('one'), run('two')])).map(result => result.data), ['one', 'two']);
  assert.equal((await run('one')).data, 'one');
  for (const [name, content] of before) assert.deepEqual(fs.readFileSync(path.join(sessionDir, `${name}.json`)), content);
  assert.deepEqual(fs.readdirSync(sessionDir).sort(), ['one.json', 'two.json']);
});

test('browser-provided cookies stay authoritative after response updates and browser deletions', async () => {
  const jar = createCookieJar(parseCookieFile(JSON.stringify([cookie()])), start);
  const seen = [];
  const options = { ...settings, cookieJar: jar, cookieHeaderFromBrowser: true, followRedirects: false,
    timeout: 5000, userAgent: 'Fetchary regression fixture', maxResponseBytes: 1024,
    fetch: async (target, request) => {
      seen.push(request.headers.cookie);
      return new Response('<p>Browser resource</p>', { headers: { 'set-cookie': 'li_at=server-update; Path=/; Secure' } });
    } };
  await readResource(start, { ...options, headers: { cookie: 'li_at=browser-current; runtime=browser-script' } });
  await readResource(`${origin}/profile/end`, { ...options, headers: { cookie: 'runtime=browser-script' } });
  await readResource(`${origin}/profile/deleted`, { ...options, headers: {} });
  await readResource('https://unrelated.test/', { ...options, headers: { cookie: 'li_at=browser-current' } });
  assert.deepEqual(seen, ['li_at=browser-current; runtime=browser-script', 'runtime=browser-script', undefined, undefined]);
});

test('native HTTP preserves separate Set-Cookie fields and Expires commas across a redirect', async t => {
  const file = cookieFile(t, [cookie({ domain: '127.0.0.1', secure: false })]); const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(request.headers.cookie);
    if (request.url === '/profile/start') {
      response.writeHead(302, { location: '/profile/end', 'set-cookie': [
        'li_at=native-update; Path=/; HttpOnly; Expires=Thu, 01 Jan 2099 00:00:00 GMT',
        'liap=true; Path=/; Expires=Thu, 01 Jan 2099 00:00:00 GMT',
      ] });
      response.end();
    } else { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<p>Native redirect target</p>'); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const target = `http://127.0.0.1:${server.address().port}/profile/start`;
  const result = await api.extractText(target, { ...settings, cookieFile: file, allowPrivateNetwork: true });
  assert.equal(result.data, 'Native redirect target');
  assert.deepEqual(seen, ['li_at=old-fixture-session', 'li_at=native-update; liap=true']);
});

test('custom headers without getSetCookie retain Expires dates and every cookie in a combined field', async t => {
  const file = cookieFile(t);
  await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
    if (target === start) return { status: 302, body: null, headers: {
      get(name) {
        if (name === 'location') return '/profile/end';
        if (name === 'set-cookie') return 'li_at=combined-update; Path=/; Secure; Expires=Thu, 01 Jan 2099 00:00:00 GMT, liap=true; Path=/; Secure; Expires=Thu, 01 Jan 2099 00:00:00 GMT';
        return null;
      },
    } };
    assert.deepEqual(tokens(options.headers.cookie), ['li_at=combined-update', 'liap=true']);
    return page();
  } });
});

test('response-cookie updates preserve redirect SSRF checks, limits, byte budgets and cancellation', async t => {
  await t.test('a cookie-bearing redirect cannot reach a private destination', async t => {
    const file = cookieFile(t); let requests = 0;
    await assert.rejects(api.extractText(start, { ...settings, cookieFile: file, fetch: async () => {
      requests++;
      return redirect('http://127.0.0.1/private', ['li_at=updated; Secure; Path=/']);
    } }), api.FetcharyValidationError);
    assert.equal(requests, 1);
  });
  await t.test('changing cookies cannot reset the redirect budget', async t => {
    const file = cookieFile(t); let requests = 0;
    await assert.rejects(api.extractText(start, { ...settings, cookieFile: file, fetch: async () => {
      requests++;
      return redirect('/profile/start', [`li_at=attempt-${requests}; Secure; Path=/`]);
    } }), error => error instanceof api.FetcharyFetchError && error.cause?.message === 'too many redirects');
    assert.equal(requests, 11);
  });
  await t.test('the final updated-cookie response still respects maxResponseBytes', async t => {
    const file = cookieFile(t); let requests = 0;
    await assert.rejects(api.extractText(start, { ...settings, cookieFile: file, maxResponseBytes: 128, fetch: async target => {
      requests++;
      return target === start ? redirect('/profile/end', ['li_at=updated; Secure; Path=/']) : page('x'.repeat(256));
    } }), /response exceeds maxResponseBytes/);
    assert.equal(requests, 2);
  });
  await t.test('aborting after Set-Cookie prevents the next request', async t => {
    const file = cookieFile(t); const controller = new AbortController(); let requests = 0;
    await assert.rejects(api.extractText(start, { ...settings, cookieFile: file, signal: controller.signal, fetch: async () => {
      requests++;
      controller.abort();
      return redirect('/profile/end', ['li_at=updated; Secure; Path=/']);
    } }), api.FetcharyFetchError);
    assert.equal(requests, 1);
  });
});

test('a response cookie expires during one extraction without falling back to the original snapshot', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2030, 0, 1) });
  const file = cookieFile(t); const seen = [];
  await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
    seen.push(options.headers.cookie);
    if (target === start) return redirect('/profile/middle', ['li_at=short-lived; Secure; Path=/; Max-Age=5']);
    if (target.endsWith('/middle')) {
      t.mock.timers.tick(6000);
      return redirect('/profile/end');
    }
    return page();
  } });
  assert.deepEqual(seen, ['li_at=old-fixture-session', 'li_at=short-lived', undefined]);
});

test('a custom transport response from another validated host cannot update the original host cookie', async t => {
  const file = cookieFile(t); const seen = [];
  await api.extractText(start, { ...settings, cookieFile: file, fetch: async (target, options) => {
    seen.push(options.headers.cookie);
    if (target === start) return { status: 302, body: null, url: 'https://foreign.redirect.test/automatic-follow',
      headers: new Headers({ location: `${origin}/profile/end`, 'set-cookie': 'li_at=foreign-host-value; Secure; Path=/' }) };
    return page();
  } });
  assert.deepEqual(seen, ['li_at=old-fixture-session', 'li_at=old-fixture-session']);
});

const queryToken = 'PRIVATE_AUTHENTICATED_QUERY_TOKEN';
const transportSecret = 'PRIVATE_TRANSPORT_COOKIE_VALUE';
const authenticatedUrl = `${origin}/profile/private?token=${queryToken}`;
function assertPrivateDiagnostics(error) {
  const diagnostics = [error.message, error.stack, JSON.stringify(error), inspect(error, { depth: 8 }),
    error.cause?.message, error.cause?.stack, JSON.stringify(error.cause)].join('\n');
  for (const secret of [authenticatedUrl, queryToken, transportSecret, 'old-fixture-session']) {
    assert.ok(!diagnostics.includes(secret), 'authenticated diagnostics must not contain credentials or the requested URL');
  }
}

test('authenticated redirect-loop diagnostics redact URLs, tokens and cookie values in API and CLI output', async t => {
  const file = cookieFile(t);
  const options = { ...settings, cookieFile: file, fetch: async () => redirect(authenticatedUrl, [
    `li_at=${transportSecret}; Secure; Path=/`,
  ]) };
  await assert.rejects(api.extractText(authenticatedUrl, options), error => {
    assert.ok(error instanceof api.FetcharyFetchError);
    assert.equal(error.cause?.message, 'too many redirects');
    assertPrivateDiagnostics(error);
    return true;
  });
  for (const extra of [[], ['--json'], ['--verbose']]) {
    let stdout = ''; let stderr = '';
    const code = await main(['extract', 'text', authenticatedUrl, '--mode', 'http', '--cookies', file, '--no-history', ...extra], {
      options, stdout: { write: value => { stdout += value; } }, stderr: { write: value => { stderr += value; } },
    });
    assert.equal(code, 3); assert.equal(stdout, '');
    assert.match(stderr, /too many redirects/);
    for (const secret of [authenticatedUrl, queryToken, transportSecret, 'old-fixture-session']) assert.ok(!stderr.includes(secret));
  }
});

test('authenticated custom-transport errors redact message, stack and nested cause while preserving safe metadata', async t => {
  const file = cookieFile(t);
  for (const method of ['extractText', 'analyse']) {
    for (const typed of [false, true]) await t.test(`${method}, ${typed ? 'typed' : 'native'} error`, async () => {
      const options = { ...settings, cookieFile: file, fetch: async () => {
        const cause = new Error(`nested ${transportSecret} ${authenticatedUrl}`);
        const message = `transport failed at ${authenticatedUrl} with ${transportSecret} and old-fixture-session`;
        throw typed ? new api.FetcharyFetchError(message, { cause, url: authenticatedUrl, status: 429, phase: 'resource' })
          : new Error(message, { cause });
      } };
      await assert.rejects(api[method](authenticatedUrl, options), error => {
        assert.ok(error instanceof api.FetcharyFetchError);
        assertPrivateDiagnostics(error);
        if (typed) { assert.equal(error.status, 429); assert.equal(error.phase, 'resource'); }
        return true;
      });
    });
  }
  await t.test('browser navigation errors retain their type and phase without exposing nested transport details', async () => {
    const options = { ...settings, mode: 'browser', waitAfterLoad: 0, cookieFile: file, fetch: async () => page(),
      launchBrowser: async () => ({
        createBrowserContext: async () => ({ setCookie: async () => {}, close: async () => {}, newPage: async () => ({
          setRequestInterception: async () => {}, on() {}, close: async () => {},
          goto: async () => { throw Object.assign(new Error(`navigation ${authenticatedUrl} ${transportSecret}`, {
            cause: new Error(`nested ${transportSecret}`),
          }), { status: 403 }); },
        }) }), close: async () => {},
      }),
    };
    await assert.rejects(api.extractText(authenticatedUrl, options), error => {
      assert.ok(error instanceof api.FetcharyBrowserError);
      assert.equal(error.phase, 'navigation'); assert.equal(error.status, 403);
      assertPrivateDiagnostics(error);
      return true;
    });
  });
});

test('HTTP cookie updates and deletions seed the browser context without restoring the imported snapshot', async t => {
  const file = cookieFile(t, [cookie(), cookie({ name: 'another', value: 'delete-before-rendering' })]);
  const before = fs.readFileSync(file); const requests = []; const imports = [];
  const result = await api.extractText(start, { ...settings, mode: 'browser', waitAfterLoad: 0, cookieFile: file,
    fetch: async (target, options) => {
      requests.push(options.headers.cookie);
      if (target === start) return redirect('/profile/end', [
        'li_at=browser-handoff-new; Secure; HttpOnly; Path=/',
        'another=delete me; Max-Age=0; Secure; Path=/',
      ]);
      return page('Raw handoff target');
    },
    launchBrowser: async () => ({
      createBrowserContext: async () => ({
        setCookie: async (...cookies) => { imports.push(cookies); },
        newPage: async () => ({
          setRequestInterception: async () => {}, on() {}, close: async () => {},
          goto: async () => ({ status: () => 200 }),
          content: async () => '<html><body><p>Rendered handoff target</p></body></html>',
          url: () => `${origin}/profile/end`,
        }), close: async () => {},
      }), close: async () => {},
    }),
  });
  assert.equal(result.captureMode, 'browser'); assert.equal(result.data, 'Rendered handoff target');
  assert.deepEqual(requests, ['li_at=old-fixture-session; another=delete-before-rendering', 'li_at=browser-handoff-new']);
  assert.equal(imports.length, 1);
  assert.deepEqual(imports[0].map(({ name, value }) => ({ name, value })), [{ name: 'li_at', value: 'browser-handoff-new' }]);
  assert.equal(imports[0][0].httpOnly, true); assert.equal(imports[0][0].secure, true);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('pre-aborted authenticated API calls keep abort reasons and setup failures private', async t => {
  const file = cookieFile(t); let requests = 0;
  const signal = AbortSignal.abort(new Error(`cancelled ${authenticatedUrl} ${transportSecret}`, {
    cause: new Error(`nested ${queryToken}`),
  }));
  for (const method of ['extractText', 'analyse']) {
    await assert.rejects(api[method](authenticatedUrl, { ...settings, cookieFile: file, signal,
      fetch: async () => { requests++; return page(); },
    }), error => {
      assert.ok(error instanceof api.FetcharyFetchError);
      assertPrivateDiagnostics(error);
      return true;
    });
  }
  assert.equal(requests, 0);
});

test('authenticated transport timeouts keep a safe timeout reason without raw transport details', async t => {
  const file = cookieFile(t);
  await assert.rejects(api.extractText(authenticatedUrl, { ...settings, cookieFile: file, fetch: async () => {
    const error = new Error(`timeout at ${authenticatedUrl} with ${transportSecret}`);
    error.name = 'TimeoutError';
    throw error;
  } }), error => {
    assert.ok(error instanceof api.FetcharyFetchError);
    assert.match(error.message, /request timed out/);
    assert.equal(error.cause?.message, 'request timed out');
    assertPrivateDiagnostics(error);
    return true;
  });
});
