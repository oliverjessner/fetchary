'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const api = require('../src');
const github = require('../src/vendors/github');

const repo = 'https://github.com/Owner/Project';
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures/social', name), 'utf8');
const modern = fixture('github-repository-react.html');
const scriptSelector = 'script[data-target="react-app.embeddedData"]';
const read = html => github.socialInsights(parseHTML(html).document, repo);

function changed(update) {
  const { document } = parseHTML(modern);
  const script = document.querySelector(scriptSelector);
  const data = JSON.parse(script.textContent);
  update(data, document);
  script.textContent = JSON.stringify(data);
  return document.toString();
}

test('GitHub React repository counters extract stars and zero forks from one public HTML capture', async () => {
  const requests = [];
  const result = await api.extractSocialInsights(repo, {
    mode: 'http', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async url => {
      requests.push(url);
      return new Response(modern, { headers: { 'content-type': 'text/html' } });
    },
  });
  assert.equal(result.data.metrics.stars, 2);
  assert.equal(result.data.metrics.forks, 0);
  assert.equal(result.data.metrics.followers, null);
  assert.equal(result.data.status, 'available');
  assert.equal(result.data.sources.stars.type, 'embedded-json');
  assert.equal(result.data.sources.stars.field, 'payload.sidebarAbout.stargazerCount');
  assert.equal(result.data.sources.stars.approximate, false);
  assert.equal(result.captureMode, 'http');
  assert.deepEqual(requests, [repo]);
});

test('GitHub reads the observed nested code-view sidebar and keeps repository identity case-insensitive', () => {
  const html = changed(data => {
    const sidebar = data.payload.sidebarAbout;
    sidebar.ownerLogin = 'owner'; sidebar.repoName = 'PROJECT';
    sidebar.stargazersPath = 'https://github.com/OWNER/project/stargazers';
    sidebar.forkNetworkPath = '/owner/PROJECT/forks';
    data.payload.codeViewRepoRoute = { overview: { sidebarAboutData: sidebar } };
    delete data.payload.sidebarAbout;
  });
  const result = read(html);
  assert.equal(result.metrics.stars, 2);
  assert.equal(result.metrics.forks, 0);
  assert.equal(result.sources.stars.field, 'payload.codeViewRepoRoute.overview.sidebarAboutData.stargazerCount');
});

test('GitHub React counters preserve zero and exact integer counts', () => {
  const result = read(changed(data => {
    data.payload.sidebarAbout.stargazerCount = 0;
    data.payload.sidebarAbout.forksCount = 1234;
  }));
  assert.equal(result.metrics.stars, 0);
  assert.equal(result.metrics.forks, 1234);
  assert.equal(result.sources.forks.approximate, false);
});

test('GitHub React counters leave missing and invalid counts unavailable', () => {
  const missing = read(changed(data => { delete data.payload.sidebarAbout.stargazerCount; }));
  assert.equal(missing.metrics.stars, null);
  assert.equal(missing.metrics.forks, 0);
  assert.equal(missing.status, 'partial');
  for (const invalid of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, null, '2', '2 stars', { count: 2 }]) {
    const result = read(changed(data => {
      data.payload.sidebarAbout.stargazerCount = invalid;
      data.payload.sidebarAbout.forksCount = invalid;
    }));
    assert.equal(result.metrics.stars, null, JSON.stringify(invalid));
    assert.equal(result.metrics.forks, null, JSON.stringify(invalid));
  }
});

test('GitHub React sidebar counters must belong to the requested owner and repository', () => {
  for (const update of [
    sidebar => { sidebar.ownerLogin = 'Other'; },
    sidebar => { sidebar.repoName = 'Other'; },
    sidebar => { delete sidebar.ownerLogin; },
    sidebar => { delete sidebar.repoName; },
  ]) {
    const result = read(changed(data => update(data.payload.sidebarAbout)));
    assert.equal(result.metrics.stars, null);
    assert.equal(result.metrics.forks, null);
  }
});

test('GitHub React metric paths cannot supply counts for another repository or host', () => {
  for (const [field, metric, otherMetric, paths] of [
    ['stargazersPath', 'stars', 'forks', [undefined, null, '', '/Other/Project/stargazers', '/Owner/ProjectElse/stargazers', 'https://evil.example/Owner/Project/stargazers', 'https://github.com.evil.example/Owner/Project/stargazers']],
    ['forkNetworkPath', 'forks', 'stars', [undefined, null, '', '/Other/Project/forks', '/Owner/ProjectElse/forks', 'https://evil.example/Owner/Project/forks', 'https://github.com.evil.example/Owner/Project/forks']],
  ]) for (const invalidPath of paths) {
    const result = read(changed(data => { data.payload.sidebarAbout[field] = invalidPath; }));
    assert.equal(result.metrics[metric], null, invalidPath);
    assert.equal(result.metrics[otherMetric], otherMetric === 'stars' ? 2 : 0, invalidPath);
  }
});

test('GitHub ignores unrelated JSON, non-code-view scripts and malformed React data', () => {
  const samples = [
    changed(data => { data.payload = { recommendations: [data.payload.sidebarAbout] }; }),
    modern.replace('app-name="code-view"', 'app-name="other-app"'),
    modern.replace('data-target="react-app.embeddedData"', 'data-target="other.embeddedData"'),
    modern.replace('type="application/json"', 'type="application/ld+json"'),
    modern.replace('<react-app ', '<react-app hidden '),
    modern.replace('<react-app ', '<react-app inert '),
    modern.replace('{"payload":', '{broken-json,"payload":'),
  ];
  for (const html of samples) {
    const result = read(html);
    assert.equal(result.metrics.stars, null);
    assert.equal(result.metrics.forks, null);
  }
});

test('GitHub keeps legacy exact titles ahead of compact counters and React fallback', () => {
  const legacy = fixture('github-repository.html');
  const app = parseHTML(modern).document.querySelector('react-app').outerHTML;
  const result = read(legacy.replace('</body>', `${app}</body>`));
  assert.equal(result.metrics.stars, 1234);
  assert.equal(result.sources.stars.approximate, false);
  const compact = read(legacy.replace(' title="1,234"', ''));
  assert.equal(compact.metrics.stars, 1200);
  assert.equal(compact.sources.stars.approximate, true);
});
