'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Readable } = require('node:stream');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { main, parseArgs } = require('../cli');
const exec = promisify(execFile);
const target = 'https://profiles.example.test/';

async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fetchary-cli-profiles-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
async function run(args, io = {}) {
  let stdout = ''; let stderr = '';
  const code = await main(args, { ...io, recordHistory: false,
    stdout: { write: chunk => { stdout += chunk; } }, stderr: { write: chunk => { stderr += chunk; } },
  });
  return { code, stdout, stderr };
}
const options = { mode: 'http', allowPrivateNetwork: true, cacheTtlMs: 0,
  fetch: async () => new Response('<h1>Profile fixture</h1>', { headers: { 'content-type': 'text/html' } }),
};

test('CLI help and parser describe profile defaults and keep Chrome cookie selection distinct', async () => {
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--profile-rotation <strategy>\s+round-robin \(default\), random or off/);
  assert.match(help.stdout, /fetchary profiles/);
  const parsed = parseArgs(['extract', 'text', target, '--profile=mobile-2', '--browser-profile', 'Profile 1']);
  assert.equal(parsed.options.profile, 'mobile-2');
  assert.equal(parsed.options['browser-profile'], 'Profile 1');
});

test('CLI rotates automatically and applies fixed/off/custom pool selections', async t => {
  const profileDir = await directory(t);
  const selections = [];
  for (const flags of [[], [], ['--profile', 'mobile-2'], ['--profile-rotation', 'off'],
    ['--profiles', 'desktop-3,mobile-3'], ['--profiles', 'desktop-3,mobile-3']]) {
    const result = await run(['extract', 'text', target, '--json', ...flags], { profileDir, options });
    assert.equal(result.code, 0, result.stderr);
    selections.push(JSON.parse(result.stdout).profile.id);
  }
  assert.deepEqual(selections, ['notebook-1', 'notebook-2', 'mobile-2', 'fetchary-native', 'desktop-3', 'mobile-3']);
  const plain = await run(['extract', 'text', target, '--profile', 'mobile-1'], { profileDir, options });
  assert.equal(plain.stdout, 'Profile fixture');
});

test('CLI rejects malformed and conflicting profiles before network or cookie reads', async t => {
  const profileDir = await directory(t); let requests = 0;
  const invalidOptions = { ...options, fetch: async () => { requests++; throw new Error('must not fetch'); } };
  for (const flags of [
    ['--profile', 'missing-profile'], ['--profile', '../escape'], ['--profiles', 'mobile-1,,desktop-1'],
    ['--profiles', 'missing-profile'], ['--profile-rotation', 'sequential'], ['--profile', 'mobile-1', '--profiles', 'desktop-1'],
    ['--profile', 'mobile-1', '--profile-rotation', 'random'], ['--profile-rotation', 'random', '--cookies', '/missing/cookies.json'],
    ['--profiles', 'mobile-1', '--profile-rotation', 'off', '--session', 'missing'], ['--file', 'profiles.json'],
  ]) {
    const result = await run(['extract', 'text', target, '--json', ...flags], { profileDir, options: invalidOptions });
    assert.equal(result.code, 2, `${flags.join(' ')}: ${result.stderr}`);
    assert.equal(JSON.parse(result.stderr).error, 'FetcharyValidationError');
  }
  assert.equal(requests, 0);
});

test('CLI manages custom profiles and round-trips exports without modifying built-ins', async t => {
  const profileDir = await directory(t);
  const io = { profileDir };
  const initial = await run(['profiles', 'list', '--json'], io);
  assert.equal(initial.code, 0, initial.stderr);
  const builtIns = JSON.parse(initial.stdout);
  assert.equal(builtIns.length, 13);
  assert.ok(builtIns.every(profile => profile.builtIn));
  const show = await run(['profiles', 'show', 'mobile-2'], io);
  assert.deepEqual(JSON.parse(show.stdout).viewport, { width: 360, height: 800 });
  const created = await run(['profiles', 'create', 'my-profile', '--json'], io);
  assert.equal(created.code, 0, created.stderr);
  assert.equal(JSON.parse(created.stdout).builtIn, false);
  const edited = await run(['profiles', 'edit', 'my-profile', '--file', '-', '--json'], {
    ...io, stdin: Readable.from(['{"viewport":{"width":1024,"height":768},"colorScheme":"dark"}']),
  });
  assert.equal(edited.code, 0, edited.stderr);
  assert.deepEqual(JSON.parse(edited.stdout).viewport, { width: 1024, height: 768 });
  const exported = await run(['profiles', 'export'], io);
  const parsed = JSON.parse(exported.stdout);
  assert.equal(parsed.version, 1); assert.equal(parsed.profiles.length, 1);
  const importedDir = await directory(t);
  const imported = await run(['profiles', 'import', '-', '--json'], { profileDir: importedDir, stdin: Readable.from([exported.stdout]) });
  assert.equal(imported.code, 0, imported.stderr);
  assert.equal(JSON.parse(imported.stdout)[0].id, 'my-profile');
  const deleted = await run(['profiles', 'delete', 'my-profile', '--json'], io);
  assert.equal(deleted.code, 0, deleted.stderr); assert.equal(JSON.parse(deleted.stdout).removed, true);
  for (const args of [
    ['profiles', 'delete', 'mobile-1'], ['profiles', 'create', 'mobile-1'],
    ['profiles', 'edit', 'mobile-1', '--file', '-'], ['profiles', 'edit', 'my-profile'],
    ['profiles', 'create', 'wrong', '--file', '-'], ['profiles', 'list', '--profile', 'mobile-1'],
  ]) {
    const result = await run(args, { ...io, stdin: Readable.from(['{"id":"mobile-1"}']) });
    assert.equal(result.code, 2, `${args.join(' ')}: ${result.stderr}`);
  }
});

test('CLI validates profile files and refuses credentials and oversized stdin', async t => {
  const profileDir = await directory(t);
  for (const body of ['{', '[]', '{"headers":{"Authorization":"secret"}}', '{"viewport":{"width":0,"height":20}}',
    '{"__proto__":{"polluted":true}}', ' '.repeat(1024 * 1024 + 1)]) {
    const result = await run(['profiles', 'create', 'my-profile', '--file', '-', '--json'], { profileDir, stdin: Readable.from([body]) });
    assert.equal(result.code, 2, result.stderr);
  }
  assert.equal({}.polluted, undefined);
  const file = path.join(profileDir, 'input.json');
  await fs.writeFile(file, '{"viewport":{"width":800,"height":600}}');
  const result = await run(['profiles', 'create', 'from-file', '--file', file], { profileDir });
  assert.equal(result.code, 0, result.stderr);
});

test('round-robin reservations persist across concurrent independent CLI processes and reset', async t => {
  const profileDir = await directory(t);
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    response.end('<p>Independent CLI fixture</p>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const args = [path.join(__dirname, '../cli/index.js'), 'extract', 'text', url, '--mode', 'http', '--allow-private-network',
    '--json', '--no-history', '--profile-dir', profileDir, '--profiles', 'notebook-1,desktop-1,mobile-1'];
  const first = await exec(process.execPath, args);
  assert.equal(JSON.parse(first.stdout).profile.id, 'notebook-1');
  const next = await Promise.all([exec(process.execPath, args), exec(process.execPath, args)]);
  assert.deepEqual(next.map(result => JSON.parse(result.stdout).profile.id).sort(), ['desktop-1', 'mobile-1']);
  const reset = await run(['profiles', 'reset-rotation', '--json'], { profileDir });
  assert.equal(reset.code, 0, reset.stderr); assert.equal(JSON.parse(reset.stdout).reset, true);
  const restarted = await exec(process.execPath, args);
  assert.equal(JSON.parse(restarted.stdout).profile.id, 'notebook-1');
});
