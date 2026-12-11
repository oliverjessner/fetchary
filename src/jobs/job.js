'use strict';

const { FetcharyValidationError } = require('../errors');
const { snapshot, safeUrl } = require('./snapshot');
const { normalizeJobError } = require('./errors');
const { createEvents } = require('./events');
const { createExecutor } = require('./executor');
const { progressCounts, jobStatistics } = require('./progress');
const { TERMINAL, validateTransition } = require('./state');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function createJob(normalized, { execute, onTerminal = () => {}, now = () => performance.now() }) {
  if (typeof execute !== 'function') throw new FetcharyValidationError('job executor must be a function');
  const { id, name, createdAt, metadata, concurrency } = normalized;
  let tasks = normalized.tasks.map(task => ({ ...task, status: 'pending', startedAt: null, finishedAt: null, durationMs: null, startedMs: null }));
  let externalSignal = normalized.signal;
  let executeTask = execute; let terminalCallback = onTerminal;
  let status = 'created'; let startedAt = null; let finishedAt = null; let startedMs = null; let finishedMs = null;
  let pausedAt = null; let pausedMs = 0; let durationTotal = 0; let settledStarted = 0; let cursor = 0;
  let fatalError; let finalSummary; let pauseCompletion; let finalizing = false; let cancelQueued = false; let cancellationRequested = false;
  const counts = { total: tasks.length, pending: tasks.length, running: 0, completed: 0, failed: 0, cancelled: 0 };
  const completion = deferred();
  const controller = new AbortController();
  const events = createEvents(id);

  function statistics() {
    return jobStatistics({ counts, startedAt: startedMs, finishedAt: finishedMs, now: now(), pausedAt, pausedMs,
      activeDurationMs: durationTotal, settledStarted });
  }
  function getProgress() { return { jobId: id, status, progress: progressCounts(counts), statistics: statistics() }; }
  function getStatus() { return { id, ...(name === undefined ? {} : { name }), status, createdAt, startedAt, finishedAt,
    ...(metadata === undefined ? {} : { metadata: snapshot(metadata) }), progress: progressCounts(counts) }; }
  function getSummary() {
    if (finalSummary) return snapshot(finalSummary);
    return { id, ...(name === undefined ? {} : { name }), status, createdAt, startedAt, finishedAt,
      ...(metadata === undefined ? {} : { metadata: snapshot(metadata) }), total: counts.total, completed: counts.completed,
      failed: counts.failed, cancelled: counts.cancelled, durationMs: startedMs === null ? 0 : Math.max(0, (finishedMs ?? now()) - startedMs),
      successRate: counts.total ? counts.completed / counts.total : 0, statistics: statistics(),
      ...(fatalError ? { error: snapshot(fatalError) } : {}) };
  }
  function taskSnapshot(task) {
    return { id: task.id, jobId: id, inputIndex: task.inputIndex, extractionIndex: task.extractionIndex, workIndex: task.workIndex,
      url: safeUrl(task.url), extractionType: task.extractionType, status: task.status, startedAt: task.startedAt,
      finishedAt: task.finishedAt, durationMs: task.status === 'running' ? Math.max(0, now() - task.startedMs) : task.durationMs,
      ...(task.error ? { error: snapshot(task.error) } : {}), ...(task.waiting ? { waiting: snapshot(task.waiting) } : {}) };
  }
  function progress() { events.emit('progress', getProgress()); }
  function transition(next) {
    validateTransition(status, next);
    const previousStatus = status; status = next;
    events.emit('stateChanged', { previousStatus, status });
  }
  function leavePaused() {
    if (pausedAt !== null) { pausedMs += Math.max(0, now() - pausedAt); pausedAt = null; }
  }
  function cancelledTask(task) {
    if (!['pending', 'running'].includes(task.status)) return;
    const wasRunning = task.status === 'running';
    counts[task.status]--; counts.cancelled++;
    task.status = 'cancelled'; task.finishedAt = new Date().toISOString();
    task.durationMs = wasRunning ? Math.max(0, now() - task.startedMs) : 0;
    if (wasRunning) { durationTotal += task.durationMs; settledStarted++; }
    task.error = normalizeJobError(undefined, { cancelled: true });
    task.waiting = undefined;
    task.options = undefined;
    events.emit('taskCancelled', taskSnapshot(task), task.id);
    progress();
  }
  function finalize(next) {
    if (TERMINAL.has(status) || finalizing || counts.running) return;
    finalizing = true;
    leavePaused();
    finishedAt = new Date().toISOString(); finishedMs = now();
    externalSignal?.removeEventListener('abort', externalAbort);
    externalSignal = null;
    executor.close();
    for (const task of tasks) task.options = undefined;
    events.batch(() => {
      transition(next);
      finalSummary = getSummary();
      progress();
      events.emit(next, finalSummary);
    });
    // Registry cleanup is internal bookkeeping; it must not turn an otherwise
    // successful, already-terminal job into a second terminal transition.
    try { terminalCallback(facade); } catch {}
    terminalCallback = null; executeTask = null;
    pauseCompletion?.resolve(getStatus()); pauseCompletion = null;
    events.finish();
    completion.resolve(snapshot(finalSummary));
  }
  function idle() {
    if (TERMINAL.has(status) || counts.running) return;
    if (fatalError && !counts.pending) { finalize('failed'); return; }
    if (status === 'cancelling') {
      if (!counts.pending) finalize(fatalError ? 'failed' : 'cancelled');
      return;
    }
    if (!counts.pending && ['running', 'pausing'].includes(status)) { finalize('completed'); return; }
    if (status === 'pausing') {
      const waiter = pauseCompletion;
      pauseCompletion = null;
      pausedAt = now();
      const pausedStatus = { ...getStatus(), status: 'paused' };
      events.batch(() => { transition('paused'); events.emit('paused', pausedStatus); progress(); });
      waiter?.resolve(pausedStatus);
    }
  }
  function cancelPending() {
    cancelQueued = false;
    if (TERMINAL.has(status)) return;
    try {
      for (const task of tasks) if (task.status === 'pending') cancelledTask(task);
      idle();
    } catch (error) { fatal(error); }
  }
  function requestCancellation() {
    if (!controller.signal.aborted) controller.abort();
    if (!cancelQueued) { cancelQueued = true; queueMicrotask(cancelPending); }
    executor.notify();
  }
  function fatal(error, task) {
    if (TERMINAL.has(status)) return;
    fatalError ||= normalizeJobError(error, { fatal: true });
    // Rejection outside run()'s extraction try/catch means setup/orchestration
    // failed. Its reserved running slot must still reach a terminal task state.
    if (task?.status === 'running') cancelledTask(task);
    // Fatal failures drain active operations through their existing abort and
    // cleanup paths before publishing the final failed summary.
    if (status === 'created') {
      startedAt = new Date().toISOString(); startedMs = now();
      events.batch(() => { transition('running'); events.emit('started', getStatus()); });
    }
    requestCancellation();
  }
  async function run(task, releaseWhileWaiting) {
    // A lifecycle listener may have cancelled while the executor's slot was
    // reserved. Such tasks never enter the extraction pipeline.
    if (status !== 'running' || controller.signal.aborted) return { undispatched: true };
    const signals = [controller.signal];
    if (task.options?.signal) signals.push(task.options.signal);
    const signal = signals.length === 1 ? controller.signal : AbortSignal.any(signals);
    task.startedAt = new Date().toISOString(); task.startedMs = now(); task.status = 'running';
    counts.pending--; counts.running++;
    events.batch(() => { events.emit('taskStarted', taskSnapshot(task), task.id); progress(); });
    if (status !== 'running' && controller.signal.aborted) return { cancelled: true };
    try {
      signal.throwIfAborted();
      const wait = async (pending, waiting) => {
        task.waiting = waiting;
        events.emit('taskWaiting', { ...taskSnapshot(task), waiting: snapshot(waiting) }, task.id);
        try { return await releaseWhileWaiting(pending); }
        finally { task.waiting = undefined; }
      };
      const result = await executeTask(task, signal, wait);
      if (signal.aborted || status === 'cancelling') return { cancelled: true };
      return { result };
    } catch (error) { return signal.aborted || status === 'cancelling' ? { cancelled: true } : { failed: true, error }; }
  }
  function settled(task, outcome) {
    if (TERMINAL.has(status)) return;
    if (outcome.undispatched) { if (status === 'cancelling') cancelledTask(task); return; }
    if (task.status !== 'running') return;
    if (outcome.cancelled || status === 'cancelling') { cancelledTask(task); return; }
    const failed = outcome.failed === true;
    const error = outcome.error;
    task.finishedAt = new Date().toISOString(); task.durationMs = Math.max(0, now() - task.startedMs);
    durationTotal += task.durationMs; settledStarted++;
    counts.running--; task.status = failed ? 'failed' : 'completed'; counts[task.status]++;
    if (failed) task.error = normalizeJobError(error);
    task.waiting = undefined;
    task.options = undefined;
    events.batch(() => {
      events.emit(failed ? 'taskFailed' : 'taskCompleted', taskSnapshot(task), task.id);
      progress();
      if (!failed) events.emit('result', { jobId: id, taskId: task.id, inputIndex: task.inputIndex,
        extractionIndex: task.extractionIndex, workIndex: task.workIndex, url: safeUrl(task.url), extractionType: task.extractionType,
        durationMs: task.durationMs, result: outcome.result }, task.id);
    });
  }
  const executor = createExecutor({ concurrency,
    canDispatch: resuming => resuming ? !TERMINAL.has(status) : status === 'running' && !fatalError && !cancellationRequested && counts.pending > 0,
    take() { while (cursor < tasks.length) { const task = tasks[cursor++]; if (task.status === 'pending') return task; } },
    run, settled, idle, fatal });

  function externalAbort() { facade.cancel(); }
  const facade = Object.freeze({
    get id() { return id; }, get name() { return name; }, get createdAt() { return createdAt; },
    get startedAt() { return startedAt; }, get finishedAt() { return finishedAt; }, get status() { return status; },
    get metadata() { return metadata === undefined ? undefined : snapshot(metadata); },
    start() {
      if (status !== 'created' || cancellationRequested) return completion.promise;
      if (externalSignal?.aborted) { facade.cancel(); return completion.promise; }
      startedAt = new Date().toISOString(); startedMs = now();
      events.batch(() => { transition('running'); events.emit('started', getStatus()); progress(); });
      executor.notify(); return completion.promise;
    },
    pause() {
      if (TERMINAL.has(status) || status === 'paused') return Promise.resolve(getStatus());
      if (status === 'pausing') return pauseCompletion.promise;
      if (status !== 'running') throw new FetcharyValidationError(`cannot pause a ${status} job`);
      pauseCompletion = deferred();
      const promise = pauseCompletion.promise;
      events.batch(() => { transition('pausing'); events.emit('pausing', getStatus()); progress(); });
      executor.notify(); return promise;
    },
    resume() {
      if (status === 'running') return completion.promise;
      if (status !== 'paused') throw new FetcharyValidationError(`cannot resume a ${status} job`);
      leavePaused();
      events.batch(() => { transition('running'); events.emit('resumed', getStatus()); progress(); });
      executor.notify(); return completion.promise;
    },
    cancel() {
      if (TERMINAL.has(status)) return completion.promise;
      if (cancellationRequested) return completion.promise;
      cancellationRequested = true;
      if (status === 'created') {
        // Reserve cancellation immediately; notifications for the finite set
        // of unstarted tasks are emitted in a microtask to avoid reentrancy.
        for (const task of tasks) if (task.status === 'pending') cancelledTask(task);
        finalize('cancelled'); return completion.promise;
      }
      if (status !== 'cancelling') events.batch(() => {
        leavePaused(); transition('cancelling'); events.emit('cancelling', getStatus()); progress();
      });
      requestCancellation(); return completion.promise;
    },
    getStatus, getProgress, getSummary,
    getTasks: () => tasks.map(taskSnapshot),
    on(type, listener) { events.on(type, listener); return facade; },
    once(type, listener) { events.once(type, listener); return facade; },
    off(type, listener) { events.off(type, listener); return facade; },
    subscribe: listener => events.subscribe(listener),
  });
  if (externalSignal) {
    externalSignal.addEventListener('abort', externalAbort, { once: true });
    if (externalSignal.aborted) queueMicrotask(() => facade.cancel());
  }
  return facade;
}

module.exports = { createJob };
