'use strict';

const { randomUUID } = require('node:crypto');
const { FetcharyValidationError } = require('../errors');
const { validateUrl } = require('../utils/url');
const { mergeOptions } = require('../utils/domain-options');
const { snapshot } = require('./snapshot');

const EXTRACTION_TYPES = Object.freeze(['text', 'html', 'favicon', 'images', 'videos', 'posts', 'avatar', 'selector',
  'social-links', 'social-insights', 'emails', 'telephone', 'links', 'documents', 'metadata', 'structured-data',
  'tracker-intelligence', 'price', 'analyse']);
const MAX_TASKS = 100_000;
const MAX_METADATA_BYTES = 64 * 1024;
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
const SENSITIVE_METADATA = /^(?:authorization|proxy[-_]?authorization|cookies?|password|passwd|secret|api[-_]?key|access[-_]?token|refresh[-_]?token|session[-_]?token|private[-_]?key)$/i;
const fail = message => { throw new FetcharyValidationError(message); };
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(`${label} must be a plain object`);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN.has(key)) fail(`${label} contains a forbidden property`);
    if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')) fail(`${label} must not contain accessor properties`);
  }
  return value;
}
function keys(value, allowed, label) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`unsupported ${label} property: ${key}`);
}
function extractionTypes(value) {
  if (!Array.isArray(value) || !value.length || value.length > EXTRACTION_TYPES.length) fail('extract must be a non-empty array of supported extraction types');
  for (const type of value) if (!EXTRACTION_TYPES.includes(type)) fail('extract contains an unsupported extraction type');
  if (new Set(value).size !== value.length) fail('extract must not contain duplicate extraction types');
  return [...value];
}
function extractionOptions(value) {
  if (value === undefined) return {};
  object(value, 'job extraction options');
  return snapshot(value);
}
function metadata(value) {
  object(value, 'job metadata');
  const ancestors = new Set();
  let nodes = 0;
  let textBytes = 0;
  const countText = value => {
    textBytes += Buffer.byteLength(value);
    if (textBytes > MAX_METADATA_BYTES) fail('job metadata must not exceed 64 KiB');
  };
  function visit(input, depth) {
    if (++nodes > MAX_METADATA_BYTES || depth > 64) fail('job metadata exceeds its structural limit');
    if (typeof input === 'string') { countText(input); return input; }
    if (input === null || typeof input === 'boolean') return input;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (!input || typeof input !== 'object') fail('job metadata must contain JSON values only');
    if (ancestors.has(input)) fail('job metadata must not contain circular references');
    ancestors.add(input);
    let result;
    if (Array.isArray(input)) {
      if (input.length > MAX_METADATA_BYTES) fail('job metadata exceeds its structural limit');
      result = Array.from(input, item => visit(item, depth + 1));
    } else {
      object(input, 'job metadata'); result = {};
      for (const [key, item] of Object.entries(input)) {
        if (SENSITIVE_METADATA.test(key)) fail('job metadata must not contain credentials or sensitive authentication fields');
        countText(key);
        result[key] = visit(item, depth + 1);
      }
    }
    ancestors.delete(input);
    return result;
  }
  const result = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_METADATA_BYTES) fail('job metadata must not exceed 64 KiB');
  return result;
}

function normalizeJobOptions(input, { validateOptions } = {}) {
  object(input, 'job options');
  keys(input, ['name', 'urls', 'extract', 'tasks', 'options', 'concurrency', 'signal', 'metadata'], 'job');
  if (validateOptions !== undefined && typeof validateOptions !== 'function') fail('job option validator must be a function');
  if (input.name !== undefined && (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 256 || /[\x00-\x1f\x7f]/.test(input.name))) fail('job name must be a non-empty string of at most 256 characters without control characters');
  const concurrency = input.concurrency === undefined ? 1 : input.concurrency;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 256) fail('job concurrency must be an integer between 1 and 256');
  if (input.signal !== undefined && !(input.signal instanceof AbortSignal)) fail('job signal must be an AbortSignal');
  const hasUrls = Object.hasOwn(input, 'urls'); const hasTasks = Object.hasOwn(input, 'tasks');
  if (hasUrls === hasTasks) fail('provide either urls and extract, or tasks; urls and tasks cannot be combined');
  if (hasTasks && Object.hasOwn(input, 'extract')) fail('top-level extract cannot be combined with tasks; set extract on each task');
  const common = extractionOptions(input.options);
  const normalized = { id: randomUUID(), ...(input.name === undefined ? {} : { name: input.name }),
    createdAt: new Date().toISOString(), ...(input.metadata === undefined ? {} : { metadata: metadata(input.metadata) }),
    concurrency, ...(input.signal === undefined ? {} : { signal: input.signal }), tasks: [] };
  const append = (rawUrl, selected, options, inputIndex) => {
    const url = validateUrl(rawUrl);
    if (normalized.tasks.length + selected.length > MAX_TASKS) fail(`jobs support at most ${MAX_TASKS} extraction work items`);
    for (let extractionIndex = 0; extractionIndex < selected.length; extractionIndex++) {
      const task = { id: randomUUID(), jobId: normalized.id, inputIndex, extractionIndex,
        workIndex: normalized.tasks.length, url, extractionType: selected[extractionIndex], options: snapshot(options) };
      if (validateOptions) task.options = snapshot(validateOptions(task.options, task) ?? task.options);
      normalized.tasks.push(task);
    }
  };
  if (hasUrls) {
    if (!Array.isArray(input.urls) || input.urls.length > MAX_TASKS) fail(`urls must be an array of at most ${MAX_TASKS} HTTP(S) URLs`);
    const selected = extractionTypes(input.extract);
    if (input.urls.length * selected.length > MAX_TASKS) fail(`jobs support at most ${MAX_TASKS} extraction work items`);
    for (let index = 0; index < input.urls.length; index++) append(input.urls[index], selected, common, index);
  } else {
    if (!Array.isArray(input.tasks) || input.tasks.length > MAX_TASKS) fail(`tasks must be an array of at most ${MAX_TASKS} task definitions`);
    for (let index = 0; index < input.tasks.length; index++) {
      const task = object(input.tasks[index], 'job task');
      keys(task, ['url', 'extract', 'options'], 'job task');
      append(task.url, extractionTypes(task.extract), mergeOptions(common, extractionOptions(task.options)), index);
    }
  }
  return normalized;
}

module.exports = { normalizeJobOptions, EXTRACTION_TYPES, MAX_TASKS, MAX_METADATA_BYTES };
