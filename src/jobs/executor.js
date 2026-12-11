'use strict';

// This executor owns only dispatch slots. Lifecycle policy and task storage are
// callbacks, so a future request queue can replace it without changing Job.
function createExecutor({ concurrency, canDispatch, take, run, settled, idle, fatal }) {
  let active = 0; let scheduled = false; let closed = false; let dispatch;
  const resuming = [];
  function notify() {
    if (closed || scheduled) return;
    scheduled = true;
    // Yield between batches so quick cached/custom extractions cannot starve
    // timers, socket events or an application's external cancellation signal.
    dispatch = setImmediate(pump);
  }
  function pump() {
    scheduled = false; dispatch = undefined;
    if (closed) return;
    try {
      while (active < concurrency && resuming.length && canDispatch(true)) {
        const record = resuming.shift();
        if (record.finished) { record.resume?.(); continue; }
        active++; record.occupied = true; record.resume?.(); record.resume = null;
      }
      while (active < concurrency && canDispatch()) {
        const task = take();
        if (!task) break;
        active++;
        const record = { occupied: true, finished: false };
        const wait = async pending => {
          if (record.finished || closed) return pending;
          if (record.occupied) { record.occupied = false; active--; notify(); }
          try { return await pending; }
          finally {
            if (!record.finished && !closed && !record.occupied) {
              if (!record.resumePromise) {
                record.resumePromise = new Promise(resolve => { record.resume = resolve; });
                resuming.push(record); notify();
              }
              await record.resumePromise;
              record.resumePromise = null;
            }
          }
        };
        Promise.resolve(run(task, wait)).then(
          outcome => { release(record); finish(task, outcome); },
          error => { release(record); fatal(error, task); if (!closed) notify(); },
        );
      }
      if (!active) idle();
    } catch (error) { fatal(error); }
  }
  function release(record) {
    record.finished = true;
    if (record.occupied) { active--; record.occupied = false; }
    record.resume?.();
  }
  function finish(task, outcome) {
    try { settled(task, outcome); if (!closed) notify(); }
    catch (error) { fatal(error, task); }
  }
  return { notify, get active() { return active; }, close() {
    closed = true;
    if (dispatch) clearImmediate(dispatch);
    dispatch = undefined; scheduled = false;
    for (const record of resuming.splice(0)) record.resume?.();
  } };
}

module.exports = { createExecutor };
