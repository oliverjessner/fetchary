'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { FetcharyValidationError } = require('../src/errors');
const profiles = require('../src/profiles');
const MAX_IMPORT_BYTES = 1024 * 1024;

function invalid(message) { throw new FetcharyValidationError(message); }

async function readJson(filename, stdin = process.stdin) {
  let body;
  if (filename === '-') {
    if (stdin.isTTY) invalid('--file - requires JSON on stdin; pipe a JSON file into Fetchary');
    const chunks = []; let bytes = 0;
    for await (const chunk of stdin) {
      const buffer = Buffer.from(chunk); bytes += buffer.length;
      if (bytes > MAX_IMPORT_BYTES) invalid('profile JSON must not exceed 1 MiB');
      chunks.push(buffer);
    }
    body = Buffer.concat(chunks).toString('utf8');
  } else {
    let handle;
    try {
      handle = await fs.open(filename, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW || 0));
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_IMPORT_BYTES) invalid('profile JSON must be a regular file of at most 1 MiB');
      const buffer = Buffer.alloc(MAX_IMPORT_BYTES + 1); let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > MAX_IMPORT_BYTES) invalid('profile JSON must not exceed 1 MiB');
      body = buffer.toString('utf8', 0, length);
    } catch (error) {
      if (error instanceof FetcharyValidationError) throw error;
      invalid(`could not read profile JSON file "${filename}"; check the path and permissions`);
    } finally { await handle?.close().catch(() => {}); }
  }
  try { return JSON.parse(body); } catch { invalid('invalid profile JSON; provide a JSON object or an exported profile collection'); }
}

async function executeProfiles(args, options, io, stdout) {
  const action = args.shift();
  const actions = ['list', 'show', 'create', 'edit', 'delete', 'import', 'export', 'reset-rotation'];
  if (!actions.includes(action)) invalid(`use "fetchary profiles <${actions.join('|')}>"`);
  const allowed = ['json', 'quiet', 'verbose', 'no-color', 'filepath', 'no-history', 'profile-dir', ...(['create', 'edit'].includes(action) ? ['file'] : [])];
  for (const key of Object.keys(options)) if (!allowed.includes(key)) invalid(`--${key} is not supported for profiles ${action}`);
  const takesId = ['show', 'create', 'edit', 'delete', 'import'].includes(action);
  if (args.length !== (takesId ? 1 : 0)) invalid(`profiles ${action} ${takesId ? 'requires exactly one ' + (action === 'import' ? 'JSON file path' : 'profile ID') : 'does not take arguments'}`);
  const settings = { profileDir: options['profile-dir'] ?? io.profileDir };
  let result;
  if (action === 'list') result = await profiles.listProfiles(settings);
  else if (action === 'show') result = await profiles.getProfile(args[0], settings);
  else if (action === 'create' || action === 'edit') {
    if (action === 'edit' && !options.file) invalid('profiles edit requires --file <profile.json|-> containing the properties to change');
    const input = options.file ? await readJson(options.file, io.stdin) : {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('--file must contain one profile object');
    if (input.id !== undefined && input.id !== args[0]) invalid('profile ID in --file must match the command profile ID');
    const profile = { ...input, id: args[0] };
    result = action === 'create' ? await profiles.createProfile(profile, settings) : await profiles.updateProfile(args[0], profile, settings);
  } else if (action === 'delete') result = await profiles.deleteProfile(args[0], settings);
  else if (action === 'import') result = await profiles.importProfiles(await readJson(args[0], io.stdin), settings);
  else if (action === 'export') result = await profiles.exportProfiles(settings);
  else result = await profiles.resetRotation(settings);

  // Export is always machine-readable and can be piped straight into import.
  if (options.json || action === 'export' || action === 'show') stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else if (action === 'list') stdout.write(result.map(profile => `${profile.id}\t${profile.builtIn ? 'built-in' : 'custom'}\t${profile.name}`).join('\n') + (result.length ? '\n' : ''));
  else if (action === 'import') stdout.write(`Imported ${result.length} custom profile(s).\n`);
  else if (action === 'reset-rotation') stdout.write('Reset persistent profile rotation.\n');
  else stdout.write(`${action === 'create' ? 'Created' : action === 'edit' ? 'Updated' : 'Deleted'} custom profile "${args[0]}".\n`);
  return 0;
}

module.exports = { executeProfiles };
