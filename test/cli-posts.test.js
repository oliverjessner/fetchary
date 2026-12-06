'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { main } = require('../cli');

const profile = 'https://www.threads.com/@example';
const first = 'https://www.threads.com/@example/post/AbC123';
const second = 'https://www.threads.com/@example/post/DeF456';
const html = `<nav><a href="/@example/post/Outside">Outside</a></nav>
<main><article><a href="${first}">First post</a><a href="${first}">Same post</a></article>
<article><a href="${second}">Second post</a></article>
<aside><a href="/@example/post/Ignored">Ignore</a></aside></main>`;
const scopes = ['--include-selector', 'main', '--ignore-selector', 'aside'];

function settings(body = html) {
  return {
    mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async () => new Response(body, { headers: { 'content-type': 'text/html' } }),
  };
}

async function run(flags = [], options = settings(), type = 'posts', url = profile) {
  let stdout = ''; let stderr = '';
  const code = await main(['extract', type, url, ...flags], {
    options, recordHistory: false,
    stdout: { write: value => { stdout += value; } },
    stderr: { write: value => { stderr += value; } },
  });
  return { code, stdout, stderr };
}

test('posts CLI defaults to JSON with scoped Threads posts and the posts alias', async () => {
  const result = await run(scopes);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  const output = JSON.parse(result.stdout);
  assert.equal(output.type, 'posts');
  assert.deepEqual(output.data.map(post => post.url), [first, second]);
  assert.deepEqual(output.posts, output.data);
  assert.ok(output.data.every(post => post.platform === 'threads'));
});

test('posts CLI lists unique URLs, supports aliases and gives JSON output precedence', async () => {
  for (const flag of ['--list', '--urls-only']) {
    const listed = await run([...scopes, flag, '--verbose']);
    assert.equal(listed.code, 0, listed.stderr);
    assert.equal(listed.stdout, `${first}\n${second}\n`);
    assert.equal(listed.stderr, 'Extracting posts (http)\n');
    const json = await run([...scopes, flag, '--json']);
    assert.equal(json.code, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).type, 'posts');
  }
  const quiet = await run(['--list', '--quiet', '--verbose']);
  assert.equal(quiet.code, 0, quiet.stderr);
  assert.equal(quiet.stdout, '');
  assert.equal(quiet.stderr, '');
  const empty = await run(['--list'], settings('<p>No public posts here</p>'));
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(empty.stdout, '');
});

test('posts CLI rejects count and unrelated flags before fetching', async () => {
  let requests = 0;
  const options = { ...settings(), fetch: async () => { requests++; throw new Error('must not fetch'); } };
  for (const flags of [['--posts'], ['--follower'], ['--binary'], ['--platform', 'threads'], ['--source', 'link'], ['--selector', 'article'], ['--all']]) {
    const result = await run(flags, options);
    assert.equal(result.code, 2, flags.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /not supported for posts/);
  }
  assert.equal(requests, 0);
});

test('social-insights --posts still prints a scalar post count', async () => {
  const body = '<script>var ytInitialData = {"header":{"c4TabbedHeaderRenderer":{"videosCountText":{"simpleText":"7 videos"}}}};</script>';
  for (const flags of [['--posts'], ['--posts', '--json'], ['--posts', '--list']]) {
    const result = await run(flags, settings(body), 'social-insights', 'https://www.youtube.com/@example');
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, '7\n');
  }
});

test('posts --filepath chooses JSON for default output and text for URL lists', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fetchary-posts-output-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const [flags, extension] of [[[], '.json'], [['--list'], '.txt'], [['--urls-only', '--json'], '.json']]) {
    const before = new Set(fs.readdirSync(directory));
    const result = await run([...scopes, ...flags, '--filepath', directory]);
    assert.equal(result.code, 0, result.stderr);
    const added = fs.readdirSync(directory).filter(file => !before.has(file));
    assert.equal(added.length, 1);
    assert.equal(path.extname(added[0]), extension);
    assert.equal(fs.readFileSync(path.join(directory, added[0]), 'utf8'), result.stdout);
  }
});
