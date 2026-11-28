'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createJob } = require('../src/jobs/job');
const { normalizeJobOptions } = require('../src/jobs/validation');
const { FetcharyFetchError, FetcharyValidationError } = require('../src/errors');

const tick = () => new Promise(resolve => setImmediate(resolve));
function held() { return Promise.withResolvers(); }
function makeJob(count, execute, overrides = {}, runtime = {}) {
  const normalized = normalizeJobOptions({ urls: Array.from({ length: count }, (_, i) => `https://example.test/${i}`),
    extract: ['text'], ...overrides });
  return createJob(normalized, { execute, ...runtime });
}
function invariant(value) {
  const p = value.progress;
  assert.equal(p.total, p.pending + p.running + p.completed + p.failed + p.cancelled);
  assert.ok(Number.isFinite(p.percentage));
}

test('jobs are lazy, start once and expose detached lightweight snapshots', async () => {
  let executed = 0;
  const job = makeJob(3, async task => { executed++; return { type: task.extractionType, data: 'x'.repeat(1000) }; },
    { name: 'Research', metadata: { projectId: 'demo' } });
  assert.equal(job.status, 'created'); assert.equal(executed, 0); assert.ok(Object.isFrozen(job));
  assert.equal(job.startedAt, null); assert.equal(job.finishedAt, null);
  const before = job.getStatus(); before.metadata.projectId = 'changed'; before.progress.pending = 0;
  assert.equal(job.metadata.projectId, 'demo'); assert.equal(job.getProgress().progress.pending, 3);
  assert.throws(() => job.pause(), FetcharyValidationError);
  assert.throws(() => job.resume(), FetcharyValidationError);
  const first = job.start(); assert.equal(first, job.start());
  const summary = await first;
  assert.equal(executed, 3); assert.equal(summary.status, 'completed'); assert.equal(summary.completed, 3);
  assert.equal(job.start(), first); assert.equal(job.cancel(), first);
  assert.equal(summary.successRate, 1); assert.ok(summary.startedAt); assert.ok(summary.finishedAt);
  assert.ok(!JSON.stringify(summary).includes('xxx')); assert.ok(!('results' in summary));
  summary.completed = 0; assert.equal(job.getSummary().completed, 3);
  const tasks = job.getTasks(); tasks[0].status = 'failed'; assert.equal(job.getTasks()[0].status, 'completed');
  assert.ok(tasks.every(task => !('options' in task)));
  assert.throws(() => job.resume(), FetcharyValidationError);
});

test('bounded concurrent dispatch is deterministic and simultaneous completions run no task twice', async () => {
  const pending = []; const indices = []; let active = 0; let maximum = 0;
  const job = makeJob(9, async task => {
    indices.push(task.inputIndex); active++; maximum = Math.max(maximum, active);
    const gate = held(); pending.push(gate); await gate.promise; active--; return { data: task.inputIndex };
  }, { concurrency: 3 });
  const progressEvents = []; job.on('progress', e => { invariant(e.data); progressEvents.push(e.data); });
  const completion = job.start(); await tick();
  assert.deepEqual(indices, [0, 1, 2]); assert.equal(maximum, 3);
  while (indices.length < 9) {
    const current = pending.splice(0); current.forEach(gate => gate.resolve()); await tick();
  }
  pending.splice(0).forEach(gate => gate.resolve());
  const summary = await completion;
  assert.equal(maximum, 3); assert.deepEqual(indices, [0,1,2,3,4,5,6,7,8]);
  assert.equal(new Set(job.getTasks().map(task => task.id)).size, 9); assert.equal(summary.completed, 9);
  assert.equal(progressEvents.at(-1).progress.percentage, 100);
});

test('pause waits for active tasks, preserves pending work and excludes fully paused time', async () => {
  let time = 0; const gates = []; const started = [];
  const job = makeJob(4, async task => { started.push(task.inputIndex); const gate = held(); gates.push(gate); await gate.promise; return {}; },
    { concurrency: 2 }, { now: () => time });
  const completion = job.start(); await tick(); time = 20;
  const pause = job.pause(); assert.equal(job.pause(), pause); assert.equal(job.status, 'pausing');
  assert.throws(() => job.resume(), FetcharyValidationError);
  gates.splice(0).forEach(gate => gate.resolve()); await pause;
  assert.equal(job.status, 'paused'); assert.deepEqual(started, [0,1]);
  assert.equal(job.getProgress().progress.pending, 2);
  const before = job.getProgress().statistics; time = 5020;
  assert.equal(job.getProgress().statistics.elapsedMs, before.elapsedMs);
  assert.equal(job.resume(), completion); await tick();
  assert.deepEqual(started, [0,1,2,3]); time = 5040;
  gates.splice(0).forEach(gate => gate.resolve()); const summary = await completion;
  assert.equal(summary.statistics.elapsedMs, 40); assert.equal(summary.durationMs, 5040);
  assert.equal(summary.statistics.averageTaskDurationMs, 20);
});

test('a final active task completes the job during a pause request without a redundant paused event', async () => {
  const gate = held(); const events = [];
  const job = makeJob(1, async () => { await gate.promise; return {}; });
  job.subscribe(e => events.push(e.type)); const completion = job.start(); await tick();
  const pause = job.pause(); gate.resolve();
  assert.equal((await pause).status, 'completed'); assert.equal((await completion).status, 'completed');
  assert.equal(events.includes('paused'), false); assert.equal(events.filter(e => e === 'completed').length, 1);
});

test('taskStarted listeners can pause dispatch without losing pending work or breaking sequence order', async () => {
  const sequences = []; const gate = held(); let paused; let starts = 0;
  const job = makeJob(4, async () => { starts++; if (starts === 1) await gate.promise; return {}; }, { concurrency: 4 });
  job.once('taskStarted', () => { paused = job.pause(); });
  job.subscribe(e => sequences.push(e.sequence));
  const completion = job.start(); await tick(); assert.equal(starts, 1); gate.resolve(); await paused;
  assert.equal(job.status, 'paused'); assert.equal(job.getProgress().progress.pending, 3);
  job.resume(); assert.equal((await completion).completed, 4);
  assert.deepEqual(sequences, [...sequences].sort((a,b) => a-b));
  assert.equal(new Set(sequences).size, sequences.length);
});

test('paused listeners can resume and pause again without replacing the first pause waiter', async () => {
  let firstPause; let secondPause;
  const job=makeJob(2,async()=>({}));
  job.once('started',()=>{firstPause=job.pause();});
  job.once('paused',()=>{job.resume();secondPause=job.pause();});
  const completion=job.start();
  assert.equal((await firstPause).status,'paused'); assert.equal((await secondPause).status,'paused');
  assert.equal(job.status,'paused'); assert.equal(job.getProgress().progress.pending,2);
  job.resume(); assert.equal((await completion).completed,2);
});

test('cancellation before start is terminal and reentrant listeners cannot restart it', async () => {
  let executed = 0; const seen = [];
  const job = makeJob(3, async () => { executed++; return {}; });
  job.on('taskCancelled', () => { job.start(); job.cancel(); });
  job.subscribe(e => seen.push(e.type));
  const completion = job.cancel(); assert.equal(job.start(), completion);
  const summary = await completion; await tick();
  assert.equal(executed, 0); assert.equal(summary.status, 'cancelled'); assert.equal(summary.cancelled, 3);
  assert.equal(summary.startedAt, null); assert.equal(summary.durationMs, 0);
  assert.equal(seen.filter(type => type === 'cancelled').length, 1);
  assert.equal(seen.includes('started'), false); assert.equal(seen.filter(type => type === 'taskCancelled').length, 3);
});

test('cancellation aborts active work, waits for its cleanup and suppresses late results', async () => {
  const cleanup = held(); const abortSeen = held(); const seen = [];
  const job = makeJob(5, async (_task, signal) => {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    abortSeen.resolve(); await cleanup.promise; return { data: 'late result' };
  }, { concurrency: 2 });
  job.subscribe(e => seen.push(e.type)); const completion = job.start(); await tick();
  assert.equal(job.cancel(), completion); await abortSeen.promise; await tick();
  assert.equal(job.status, 'cancelling'); assert.equal(job.getProgress().progress.running, 2);
  assert.equal(job.getProgress().progress.cancelled, 3); assert.equal(seen.includes('cancelled'), false);
  cleanup.resolve(); const summary = await completion;
  assert.equal(summary.status, 'cancelled'); assert.equal(summary.cancelled, 5);
  assert.equal(seen.includes('result'), false); assert.equal(seen.filter(type => type === 'taskCancelled').length, 5);
  const finished = job.getSummary(); await tick(); assert.deepEqual(job.getSummary(), finished);
});

test('paused jobs cancel without resuming and external signals cancel created and running jobs', async () => {
  const job = makeJob(3, async () => ({}));
  let pause;
  job.once('started', () => { pause = job.pause(); });
  const completion = job.start(); await pause; assert.equal(job.status, 'paused');
  await job.cancel(); assert.equal((await completion).cancelled, 3);
  const beforeStart = new AbortController();
  const created = makeJob(1, async () => assert.fail('pre-start cancellation cannot execute'), { signal: beforeStart.signal });
  beforeStart.abort(); assert.equal((await created.start()).status, 'cancelled');
  const already = AbortSignal.abort();
  const preaborted = makeJob(1, async () => assert.fail('pre-aborted signal cannot execute'), { signal: already });
  assert.equal((await preaborted.start()).status, 'cancelled');
});

test('individual task cancellation and failures do not stop unrelated tasks', async () => {
  const signal = AbortSignal.abort();
  const normalized = normalizeJobOptions({ tasks: [
    { url: 'https://example.test/cancelled', extract: ['text'], options: { signal } },
    { url: 'https://example.test/failed', extract: ['text'] },
    { url: 'https://example.test/success', extract: ['text'] },
  ] });
  const seen = [];
  const job = createJob(normalized, { execute: async task => {
    if (task.inputIndex === 1) throw new FetcharyFetchError('secret transport response', { status: 403 });
    return { data: 'done' };
  } });
  job.subscribe(e => seen.push(e)); const summary = await job.start();
  assert.equal(summary.status, 'completed'); assert.equal(summary.completed, 1); assert.equal(summary.failed, 1); assert.equal(summary.cancelled, 1);
  assert.equal(summary.successRate, 1/3); assert.equal(job.getProgress().progress.percentage, 100);
  assert.equal(job.getTasks()[1].error.code, 'ACCESS_RESTRICTED');
  assert.ok(!JSON.stringify(seen).includes('secret transport response'));
});

test('all rejected values count as failures, including falsey values', async () => {
  const reasons=[undefined,null,false,0,''];
  let results=0; const errors=[];
  const job=makeJob(reasons.length,async task=>{throw reasons[task.inputIndex];});
  job.on('result',()=>results++);job.on('taskFailed',event=>errors.push(event.data.error));
  const summary=await job.start();
  assert.equal(summary.status,'completed');assert.equal(summary.failed,reasons.length);
  assert.equal(summary.completed,0);assert.equal(results,0);assert.equal(errors.length,reasons.length);
  assert.ok(errors.every(error=>error.code==='EXTRACTION_ERROR'));
  assert.equal(job.getProgress().progress.percentage,100);
});

test('immediately settled work yields to external cancellation instead of starving the event loop', async () => {
  for(const schedule of [setImmediate,callback=>setTimeout(callback,0)]) {
    const controller=new AbortController();let executed=0;
    const job=makeJob(2000,async()=>{executed++;return {};},{concurrency:4,signal:controller.signal});
    const completion=job.start();schedule(()=>controller.abort());
    const summary=await completion;
    assert.equal(summary.status,'cancelled');assert.ok(executed<2000);
    assert.equal(summary.completed+summary.failed+summary.cancelled,2000);
    assert.ok(summary.cancelled>0);assert.equal(job.getProgress().progress.running,0);
  }
});

test('results stream before completion, isolate listeners and preserve Buffer payloads', async () => {
  const gate = held(); const results = []; let firstResult;
  const job = makeJob(2, async task => task.inputIndex === 0 ? { data: Buffer.from('image') } : (await gate.promise, { data: 'later' }));
  job.on('result', e => { e.data.result.data.fill?.(0); e.data.result.extra = true; });
  job.on('result', e => { results.push(e.data.result); firstResult ||= e; });
  const completion = job.start(); await tick();
  assert.equal(job.status, 'running'); assert.equal(results.length, 1); assert.ok(Buffer.isBuffer(results[0].data));
  assert.equal(results[0].data.toString(), 'image'); assert.equal(results[0].extra, undefined);
  assert.equal(firstResult.data.inputIndex, 0); assert.equal(firstResult.taskId, firstResult.data.taskId);
  gate.resolve(); await completion;
  assert.equal(results.length, 2); assert.ok(!JSON.stringify(job.getSummary()).includes('image'));
});

test('JSON extraction keys remain data and cannot change consumer object prototypes', async () => {
  const source=JSON.parse('{"__proto__":{"polluted":true},"constructor":"source","prototype":"value"}');
  const results=[];
  const job=makeJob(1,async()=>({data:source}));
  job.on('result',e=>{e.data.result.data.__proto__.polluted='consumer';});
  job.on('result',e=>results.push(e.data.result.data));
  await job.start();
  assert.equal(results.length,1); assert.equal(results[0].__proto__.polluted,true);
  assert.equal(results[0].constructor,'source'); assert.equal(results[0].prototype,'value');
  assert.equal(Object.getPrototypeOf(results[0]),Object.prototype); assert.equal({}.polluted,undefined);
});

test('listeners can be removed independently and throwing/rejecting listeners cannot corrupt execution', async () => {
  let once = 0; let removed = 0; let unsubscribed = 0; const warnings = [];
  const job = makeJob(3, async () => ({}));
  const listener = () => removed++;
  job.on('taskCompleted', listener).off('taskCompleted', listener);
  job.once('taskCompleted', () => once++);
  const unsubscribe = job.subscribe(() => unsubscribed++); unsubscribe(); unsubscribe();
  job.on('taskStarted', () => { throw new Error('secret listener failure'); });
  job.on('taskCompleted', async () => { throw new Error('secret async failure'); });
  job.on('warning', e => warnings.push(e));
  job.on('warning', () => { throw new Error('warning listener also fails'); });
  const summary = await job.start(); await tick();
  assert.equal(summary.completed, 3); assert.equal(once, 1); assert.equal(removed, 0); assert.equal(unsubscribed, 0);
  assert.ok(warnings.length > 0); assert.ok(warnings.every(e => e.data.code === 'LISTENER_ERROR'));
  assert.ok(!JSON.stringify(warnings).includes('secret'));
  assert.throws(() => job.on('error', () => {}), FetcharyValidationError);
  assert.throws(() => job.on('progress', null), FetcharyValidationError);
});

test('event schemas contain stable task identities, safe URLs and one terminal event', async () => {
  const events = [];
  const job = createJob(normalizeJobOptions({ urls: ['https://example.test/?token=private#fragment'], extract: ['metadata','emails'] }),
    { execute: async () => ({ data: 'public' }) });
  job.subscribe(e => events.push(e)); await job.start();
  assert.equal(events.filter(e => ['completed','cancelled','failed'].includes(e.type)).length, 1);
  assert.deepEqual(events.map(e => e.sequence), Array.from({length: events.length}, (_, i) => i+1));
  for (const event of events) {
    assert.equal(event.version, 1); assert.equal(event.jobId, job.id); assert.match(event.timestamp, /^\d{4}-.*Z$/);
    if (event.type.startsWith('task')) {
      assert.equal(event.taskId, event.data.id); assert.equal(event.data.jobId, job.id);
      assert.ok(!event.data.url.includes('private')); assert.ok(!event.data.url.includes('#'));
    }
  }
  assert.deepEqual(job.getTasks().map(t => [t.inputIndex,t.extractionIndex,t.workIndex]), [[0,0,0],[0,1,1]]);
});

test('fatal orchestration failures drain active cleanup before the one failed terminal event', async () => {
  const tasks = [0,1].map(inputIndex => ({id:randomUUID(),jobId:'fatal-job',inputIndex,extractionIndex:0,workIndex:inputIndex,
    url:`https://example.test/${inputIndex}`,extractionType:'text',options: inputIndex ? {signal:{}} : {}}));
  const cleanup = held(); const running = held(); const events = [];
  const job = createJob({id:'fatal-job',createdAt:new Date().toISOString(),concurrency:2,tasks}, {execute: async (_task, signal) => {
    running.resolve(); await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true})); await cleanup.promise; return {};
  }});
  job.subscribe(e=>events.push(e)); const completion=job.start(); await running.promise; await tick();
  assert.equal(job.status,'running'); assert.equal(events.some(e=>e.type==='failed'),false);
  cleanup.resolve(); const summary=await completion;
  assert.equal(summary.status,'failed'); assert.equal(summary.error.code,'FATAL_JOB_ERROR');
  assert.equal(events.filter(e=>e.type==='failed').length,1); assert.equal(summary.cancelled,2);
});

test('a setup fault after a slot became running cannot strand job completion', async () => {
  let calls=0;
  const job=makeJob(1,async()=>assert.fail('setup failure cannot execute transport'),{}, {
    now(){calls++; if(calls===4)throw new Error('orchestration fault');return calls;},
  });
  const summary=await job.start();
  assert.equal(summary.status,'failed'); assert.equal(summary.error.code,'FATAL_JOB_ERROR');
  assert.equal(summary.cancelled,1); assert.equal(job.getProgress().progress.running,0);
});

test('empty jobs complete safely with finite zero-time statistics', async () => {
  const job=makeJob(0,async()=>assert.fail('zero-task job cannot execute'),{}, {now:()=>0});
  const summary=await job.start(); assert.equal(summary.status,'completed'); assert.equal(summary.total,0);
  assert.equal(summary.durationMs,0); assert.equal(summary.statistics.tasksPerSecond,0);
  assert.equal(summary.statistics.averageTaskDurationMs,0); assert.equal(summary.statistics.estimatedRemainingMs,0);
  assert.equal(job.getProgress().progress.percentage,100);
});
