'use strict';

const { EventEmitter } = require('node:events');
const { FetcharyValidationError } = require('../errors');
const { snapshotData } = require('./snapshot');

const EVENT_TYPES = Object.freeze(['started', 'stateChanged', 'pausing', 'paused', 'resumed', 'cancelling',
  'cancelled', 'completed', 'failed', 'taskStarted', 'taskCompleted', 'taskFailed', 'taskCancelled',
  'progress', 'result', 'warning', 'taskWaiting']);
const allEvents = Symbol('all job events');

// Each notification is consumed synchronously and discarded. A small FIFO
// preserves sequence order when a listener requests another lifecycle change.
function createEvents(jobId) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  let sequence = 0; let batching = 0; let delivering = false; let closing = false; let closed = false;
  let queue = []; let queueIndex = 0;
  const entries = new Set();

  function validate(type, listener) {
    if (type !== allEvents && !EVENT_TYPES.includes(type)) throw new FetcharyValidationError('unknown job event type');
    if (typeof listener !== 'function') throw new FetcharyValidationError('job event listener must be a function');
  }
  function remove(entry) { entries.delete(entry); emitter.off(entry.type, entry.wrapped); }
  function warning(type) {
    if (closed || closing || type === 'warning') return;
    emit('warning', { code: 'LISTENER_ERROR', message: 'A job event listener failed', eventType: type });
  }
  function add(type, listener, once = false) {
    validate(type, listener);
    if (closed || closing) return () => {};
    const entry = { type, listener };
    entry.wrapped = event => {
      if (once) remove(entry);
      let returned;
      try { returned = listener(snapshotData(event)); }
      catch { warning(event.type); return; }
      // Notification listeners never delay extraction or cleanup. Attach a
      // rejection handler nevertheless, so async consumers cannot leak errors.
      if (returned && (typeof returned === 'object' || typeof returned === 'function')) {
        try { Promise.resolve(returned).catch(() => warning(event.type)); } catch { warning(event.type); }
      }
    };
    entries.add(entry); emitter.on(type, entry.wrapped);
    return () => remove(entry);
  }
  function flush() {
    if (batching || delivering || closed) return;
    delivering = true;
    try {
      while (queueIndex < queue.length) {
        const event = queue[queueIndex++];
        emitter.emit(event.type, event);
        emitter.emit(allEvents, event);
        // Do not retain already-consumed result payloads during a long stream.
        queue[queueIndex - 1] = null;
      }
    } finally {
      queue = []; queueIndex = 0; delivering = false;
      if (closing) { closed = true; entries.clear(); emitter.removeAllListeners(); }
    }
  }
  function emit(type, data, taskId) {
    if (closed) return;
    const event = { version: 1, type, jobId, ...(taskId ? { taskId } : {}), sequence: ++sequence,
      timestamp: new Date().toISOString(), data };
    queue.push(event); flush();
  }
  return {
    emit,
    batch(operation) { batching++; try { return operation(); } finally { batching--; flush(); } },
    on: (type, listener) => { add(type, listener); },
    once: (type, listener) => { add(type, listener, true); },
    off(type, listener) {
      validate(type, listener);
      for (const entry of [...entries]) if (entry.type === type && entry.listener === listener) remove(entry);
    },
    subscribe: listener => add(allEvents, listener),
    finish() { closing = true; flush(); },
  };
}

module.exports = { createEvents, EVENT_TYPES };
