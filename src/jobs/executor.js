'use strict';

// This executor owns only dispatch slots. Lifecycle policy and task storage are
// callbacks, so a future request queue can replace it without changing Job.
function createExecutor({ concurrency, canDispatch, take, run, settled, idle, fatal }) {
  let active = 0; let scheduled = false; let closed = false; let dispatch;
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
      while (active < concurrency && canDispatch()) {
        const task = take();
        if (!task) break;
        active++;
        Promise.resolve(run(task)).then(
          outcome => finish(task, outcome),
          error => { active--; fatal(error, task); if (!closed) notify(); },
        );
      }
      if (!active) idle();
    } catch (error) { fatal(error); }
  }
  function finish(task, outcome) {
    active--;
    try { settled(task, outcome); if (!closed) notify(); }
    catch (error) { fatal(error, task); }
  }
  return { notify, get active() { return active; }, close() {
    closed = true;
    if (dispatch) clearImmediate(dispatch);
    dispatch = undefined; scheduled = false;
  } };
}

module.exports = { createExecutor };
