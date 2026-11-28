'use strict';

const { FetcharyValidationError } = require('../errors');
const { normalizeJobOptions } = require('./validation');
const { createJob } = require('./job');

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const DEFAULT_MAX_COMPLETED_JOBS = 100;

function createJobRegistry({ execute, maxCompletedJobs = DEFAULT_MAX_COMPLETED_JOBS }) {
  if (!Number.isSafeInteger(maxCompletedJobs) || maxCompletedJobs < 0) {
    throw new FetcharyValidationError('maxCompletedJobs must be a non-negative safe integer');
  }
  const jobs = new Map();
  const completed = new Map();
  function rememberTerminal(job) {
    if (!jobs.has(job.id)) return;
    completed.set(job.id, job);
    while (completed.size > maxCompletedJobs) {
      const oldest = completed.keys().next().value;
      completed.delete(oldest);
      jobs.delete(oldest);
    }
  }
  function validateId(id) {
    if (typeof id !== 'string' || !id.trim()) throw new FetcharyValidationError('job ID must be a non-empty string');
  }
  return {
    create(options, validateOptions) {
      const normalized = normalizeJobOptions(options, { validateOptions });
      const job = createJob(normalized, { execute, onTerminal: rememberTerminal });
      jobs.set(job.id, job);
      if (TERMINAL.has(job.status)) rememberTerminal(job);
      return job;
    },
    get(id) { validateId(id); return jobs.get(id); },
    list() { return [...jobs.values()].map(job => job.getStatus()); },
    remove(id) {
      validateId(id);
      const job = jobs.get(id);
      if (!job) return false;
      if (!TERMINAL.has(job.status)) throw new FetcharyValidationError('only terminal jobs can be removed; cancel the job and await completion first');
      completed.delete(id);
      return jobs.delete(id);
    },
    clear() {
      let removed = 0;
      for (const [id, job] of jobs) if (TERMINAL.has(job.status)) {
        completed.delete(id); jobs.delete(id); removed++;
      }
      return removed;
    },
  };
}

module.exports = { createJobRegistry, DEFAULT_MAX_COMPLETED_JOBS };
