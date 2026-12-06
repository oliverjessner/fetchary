'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const api = require('../src');
const { postLinks } = require('../src/extract/posts');
const { main } = require('../cli');

const cases = [
  { platform: 'threads', profile: 'https://www.threads.com/@example', author: 'example',
    raw: 'https://threads.net/@Example/post/AbC123?ref=source', url: 'https://www.threads.com/@example/post/AbC123' },
  { platform: 'x', profile: 'https://x.com/example', author: 'example',
    raw: 'https://twitter.com/Example/status/123?ref=source', url: 'https://x.com/example/status/123' },
  { platform: 'instagram', profile: 'https://www.instagram.com/example/', author: 'example',
    raw: 'https://instagram.com/p/AbC123/?ref=source', url: 'https://www.instagram.com/p/AbC123/' },
  { platform: 'tiktok', profile: 'https://www.tiktok.com/@example', author: 'example',
    raw: 'https://www.tiktok.com/@Example/video/123?ref=source', url: 'https://www.tiktok.com/@example/video/123' },
  { platform: 'linkedin', profile: 'https://www.linkedin.com/company/example', author: 'company/example',
    raw: 'https://www.linkedin.com/posts/example_topic-activity-123-abc/', url: 'https://www.linkedin.com/feed/update/urn:li:activity:123/' },
];
const article = value => `<article><header><a rel="author" href="${value.profile}">Author</a></header>`
  + `<a href="${value.raw}"><time datetime="2026-12-05T12:00:00Z">Date</time></a><p>${value.platform} post.</p></article>`;
const read = (html, url = 'https://example.test/') => postLinks(parseHTML(html).document, url);
function options(html) {
  return { mode: 'http', allowPrivateNetwork: true, profileRotation: 'off', cacheTtlMs: 0,
    fetch: async () => new Response(html, { headers: { 'content-type': 'text/html' } }) };
}

test('all supported post platforms share one public library result contract and canonical URLs', async () => {
  const esm = await import('../src/index.js');
  assert.equal(esm.extractPosts, api.extractPosts);
  for (const value of cases) {
    const result = await api.extractPosts(value.profile, options(article(value)));
    assert.equal(result.type, 'posts'); assert.equal(result.posts, result.data);
    assert.equal(result.data.length, 1, value.platform);
    const post = result.data[0];
    assert.equal(post.platform, value.platform);
    assert.equal(post.url, value.url);
    assert.equal(post.rawUrl, value.raw);
    assert.equal(post.author, value.author);
    assert.equal(post.text, `${value.platform} post.`);
    assert.equal(post.publishedAt, '2026-12-05T12:00:00.000Z');
    assert.deepEqual(post.media, []);
  }
});

test('generic pages preserve cross-platform discovery order and never merge different platforms by shortcode or ID', () => {
  const html = cases.map(article).join('') + cases.map(article).join('');
  const result = read(html);
  assert.deepEqual(result.map(value => value.platform), cases.map(value => value.platform));
  assert.deepEqual(result.map(value => value.url), cases.map(value => value.url));
  assert.equal(result.length, 5);
});

test('hidden login and challenge markup does not suppress available posts or their normal auto fallback', async () => {
  const hidden = '<form hidden><input type="password"></form><div style="display:none" class="g-recaptcha"></div>';
  for (const value of cases) {
    const body = article(value) + hidden;
    const result = await api.extractPosts(value.profile, { ...options(body), mode: 'auto',
      launchBrowser: async () => assert.fail('usable public posts do not need rendering'),
    });
    assert.equal(result.data[0].url, value.url);
    assert.equal(result.captureMode, 'http');
    let launches = 0;
    const loading = `${hidden}<div id="app"></div><script src="/app.js"></script>`;
    const rendered = await api.extractPosts(value.profile, { ...options(loading), mode: 'auto', waitAfterLoad: 0,
      launchBrowser: async () => {
        launches++;
        return { newPage: async () => ({ goto: async () => {}, content: async () => body,
          url: () => value.profile, close: async () => {} }), close: async () => {} };
      },
    });
    assert.equal(rendered.captureMode, 'browser');
    assert.equal(rendered.data[0].url, value.url);
    assert.equal(launches, 1);
  }
});

test('profile requests reject another platform, unknown ownership and contradictory actor links', () => {
  const html = cases.map(article).join('');
  for (const value of cases) assert.deepEqual(read(html, value.profile).map(post => post.platform), [value.platform]);
  for (const platform of ['instagram', 'linkedin']) {
    const value = cases.find(item => item.platform === platform);
    const unknown = `<a href="${value.raw}">Unattributed post</a>`;
    assert.deepEqual(read(unknown, value.profile), []);
    assert.equal(read(unknown)[0].author, null);
  }
  const x = cases.find(value => value.platform === 'x');
  assert.deepEqual(read(article(x).replace(`href="${x.profile}"`, 'href="https://x.com/other"'), x.profile), []);
  const ambiguous = article(x).replace('</header>', '<a rel="author" href="https://x.com/other">Other actor</a></header>');
  assert.deepEqual(read(ambiguous, x.profile), []);
});

test('DOM and JSON-LD author URL fields resolve relative URLs before proving profile ownership', () => {
  const instagram = cases.find(value => value.platform === 'instagram');
  const invalidActor = article(instagram).replace(`href="${instagram.profile}"`, 'href="example"');
  assert.deepEqual(read(invalidActor, instagram.profile), []);
  const root = { '@type': 'SocialMediaPosting', url: instagram.raw, author: { url: 'example' } };
  assert.deepEqual(read(`<script type="application/ld+json">${JSON.stringify(root)}</script>`, instagram.profile), []);
  root.author.url = '/example/';
  assert.equal(read(`<script type="application/ld+json">${JSON.stringify(root)}</script>`, instagram.profile)[0].author, 'example');
});

test('platform identity filters survive profile and direct-post redirects', async () => {
  for (const value of cases) {
    const redirected = value.platform === 'linkedin' ? 'https://www.linkedin.com/company/other'
      : value.profile.replace('example', 'other');
    const other = { ...value, profile: redirected, raw: value.platform === 'linkedin'
      ? 'https://www.linkedin.com/feed/update/urn:li:activity:999/'
      : value.raw.replace(/Example|example/, 'other').replace(/AbC123|\/123/, match => match === '/123' ? '/999' : 'OtherPost') };
    const settings = { ...options(''), fetch: async url => url === value.profile
      ? new Response(null, { status: 302, headers: { location: redirected } })
      : new Response(article(other), { headers: { 'content-type': 'text/html' } }) };
    const result = await api.extractPosts(value.profile, settings);
    assert.equal(result.finalUrl, redirected);
    assert.deepEqual(result.data, [], value.platform);
    const nextPost = value.url.replace(/AbC123|activity:123|\/123(?=\/|$)/, match => match === 'activity:123'
      ? 'activity:999' : match === '/123' ? '/999' : 'OtherPost');
    const direct = await api.extractPosts(value.url, { ...options(''), fetch: async url => url === value.url
      ? new Response(null, { status: 302, headers: { location: nextPost } })
      : new Response(article({ ...value, raw: nextPost }), { headers: { 'content-type': 'text/html' } }) });
    assert.equal(direct.finalUrl, nextPost);
    assert.deepEqual(direct.data, [], value.platform);
  }
});

test('post JSON-LD uses factual author URLs and does not request referenced media', async () => {
  for (const value of cases) {
    const root = { '@type': value.platform === 'tiktok' ? 'VideoObject' : 'SocialMediaPosting',
      url: value.raw, author: { url: value.profile }, articleBody: `${value.platform} structured text`,
      datePublished: '2026-12-05T12:00:00Z', image: { contentUrl: 'https://media.example.test/post.jpg' } };
    const html = `<script type="application/ld+json">${JSON.stringify(root)}</script>`;
    const requests = [];
    const result = await api.extractPosts(value.profile, { ...options(html), fetch: async url => {
      requests.push(url);
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    } });
    assert.equal(result.data[0].source, 'json-ld');
    assert.equal(result.data[0].text, `${value.platform} structured text`);
    assert.equal(result.data[0].author, value.author);
    assert.deepEqual(requests, [value.profile]);
  }
});

test('hydration parsing accepts an explicit leading assignment without evaluating JavaScript or quoted examples', () => {
  const data = { data: { thread_items: [{ post: { code: 'Hydrated', user: { username: 'example' } } }] } };
  const body = JSON.stringify(data);
  for (const declaration of ['window.__INITIAL_STATE__', "window['SIGI_STATE']", 'const _sharedData']) {
    const result = read(`<script>/* public state */ ${declaration} = ${body}; throw new Error('must not execute');</script>`, cases[0].profile);
    assert.equal(result[0].id, 'Hydrated');
  }
  const examples = [`const example = ' window.__INITIAL_STATE__ = ${body}';`,
    `// window.__INITIAL_STATE__ = ${body}`, `const example = \`window.__INITIAL_STATE__ = ${body}\`;`];
  for (const content of examples) assert.deepEqual(read(`<script>${content}</script>`, cases[0].profile), []);
});

test('a primary timestamp link keeps a quoted same-author reference out of a DOM post', () => {
  const html = '<article><a href="https://x.com/example/status/123"><time>Today</time></a>'
    + '<div><a href="https://x.com/example/status/122">An older quoted post</a></div></article>';
  assert.deepEqual(read(html, 'https://x.com/example').map(post => post.id), ['123']);
});

test('CLI posts and URL-list output support every platform without changing the existing count flag', async () => {
  for (const value of cases) {
    for (const flag of [null, '--list']) {
      let stdout = ''; let stderr = '';
      const code = await main(['extract', 'posts', value.profile, ...(flag ? [flag] : [])], {
        options: options(article(value)), recordHistory: false,
        stdout: { write: output => { stdout += output; } }, stderr: { write: output => { stderr += output; } },
      });
      assert.equal(code, 0, stderr);
      if (flag) assert.equal(stdout, `${value.url}\n`);
      else assert.equal(JSON.parse(stdout).data[0].platform, value.platform);
    }
  }
});
