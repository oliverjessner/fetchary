# Jobs and events

Fetchary jobs let an application run a group of extractions with progress,
streamed results and cancellation. A job uses the same HTTP, browser and auto
extraction methods as an ordinary library call. It adds no server, database,
scheduler or cloud service.

Jobs and their registry live in the current Node.js process. They cannot resume
after a process restart. Applications choose where to save their results.

## Create and run a job

```js
const { createExtractor } = require('fetchary');

async function main() {
    const client = createExtractor({ mode: 'auto' });
    const job = client.createJob({
        name: 'Market research',
        urls: ['https://example.com', 'https://example.org'],
        extract: ['metadata', 'price', 'emails'],
        concurrency: 3,
        metadata: { projectId: 'research-2026' },
    });

    job.on('result', event => {
        const { taskId, extractionType, result } = event.data;
        console.log(taskId, extractionType, result.data);
    });
    job.on('taskFailed', event => console.error(event.data.error));
    job.on('progress', event => console.log(event.data.progress));

    // No request has been dispatched before this call.
    const summary = await job.start();
    console.log(summary);
}
main().catch(console.error);
```

Two URLs and three extraction types create six work items. Each work item owns a
stable task ID and represents one extraction operation. Results arrive in
completion order; input indexes preserve the original order.

## Configuration

`client.createJob(options)` is synchronous. It validates and copies the job
configuration, registers the job, and returns a job handle without fetching URLs
or launching Chromium.

| Property | Meaning |
| --- | --- |
| `name` | Optional non-empty name, up to 256 characters without control characters. |
| `urls` | Array of absolute HTTP(S) URLs. Requires `extract`; excludes `tasks`. |
| `extract` | Non-empty array of distinct extraction types. Each type becomes a work item per URL. |
| `tasks` | Array of advanced task definitions. Excludes top-level `urls` and `extract`. |
| `options` | Extraction options shared by all work items in the job. |
| `concurrency` | Integer from 1 to 256; default 1. The limit applies separately to each job. |
| `signal` | Optional external AbortSignal that cancels the whole job. |
| `metadata` | Optional caller-defined JSON object, limited to 64 KiB and 64 nested levels. |

An empty `urls` or `tasks` array is allowed. Starting a zero-task job completes it
without requests. Normalization is limited to 100,000 extraction work items per
job. Unknown job/task properties, malformed URLs, invalid common extraction
settings, duplicate extraction types and ambiguous combinations fail with
`FetcharyValidationError` during creation. Validation specific to an individual
extractor still runs through that existing API; failures such as a missing
selector or an unknown stored profile can become `taskFailed` events at execution.

Supported extraction types are `text`, `html`, `favicon`, `images`, `videos`, `posts`,
`avatar`, `selector`, `social-links`, `social-insights`, `emails`, `telephone`,
`links`, `documents`, `metadata`, `structured-data`, `tracker-intelligence`,
`price` and `analyse`. Extraction-specific options retain their existing rules:
for example, a selector task needs `selector`, and `analyse` rejects filters that
would remove individual sections.

Use advanced tasks when URLs need different extraction types or settings:

```js
const job = client.createJob({
    options: { timeout: 30_000 },
    tasks: [
        {
            url: 'https://example.com/product',
            extract: ['price', 'metadata'],
            options: { mode: 'http', profile: 'desktop-1' },
        },
        {
            url: 'https://example.org',
            extract: ['selector'],
            options: { selector: 'main', mode: 'browser' },
        },
        {
            url: 'https://example.net',
            extract: ['analyse'],
        },
    ],
    concurrency: 2,
});
```

The precedence is the snapshotted client defaults, matching domain settings,
job-wide options, then advanced-task options. Headers retain the existing
replacement rules; request-profile defaults merge through the existing profile
system. Later `client.configure()` calls and mutations of input option objects
do not change an already-created job.

Jobs keep their client's profile manager and cache ownership. Profiles resolve
when each work item runs, once per logical extraction operation. Other calls on
the same client share its rotation position; independent extractor instances
remain independent. A job adds no profile changes between an HTTP capture,
auto fallback, auxiliary requests or analysis sections.

## Registry and memory ownership

| Client method | Result |
| --- | --- |
| `createJob(options)` | Validate, snapshot and register an unstarted job. |
| `getJob(id)` | Return the job handle, or `undefined` when absent. |
| `listJobs()` | Return independent job status snapshots in registry order. |
| `removeJob(id)` | Remove a terminal job; return `true`, or `false` for an unknown ID. Throws for a non-terminal job. |
| `clearJobs()` | Remove all retained terminal jobs and return the number removed. |

`createExtractor({ maxCompletedJobs: 100 })` keeps at most 100 terminal jobs by
default. The oldest finished jobs leave the registry first. Set
`maxCompletedJobs: 0` to retain no terminal jobs. This option is fixed at client
creation and is not a `configure()` update. Eviction affects registry lookup;
an existing handle still returns its own terminal summary and snapshots.

Created, running, pausing, paused and cancelling jobs are not silently removed.
Cancel jobs that are no longer needed. Applications remain responsible for how
many unstarted or active jobs they create.

The engine retains task bookkeeping and the lightweight final summary, rather
than extraction payloads. It has no result history or event replay buffer.
Terminal jobs release execution configuration and listener references after
their final notifications. Consumers may retain a result themselves; that is
separate from engine retention.

## Lifecycle and completion contract

Job states are `created`, `running`, `pausing`, `paused`, `cancelling`,
`cancelled`, `completed` and `failed`. Task states are `pending`, `running`,
`completed`, `failed` and `cancelled`.

| Operation | Behavior |
| --- | --- |
| `start()` | Start a created job. Return its shared completion promise on subsequent calls without dispatching it again. |
| `pause()` | Stop new dispatch; let active tasks settle. Resolve with a status snapshot once paused or terminal. |
| `resume()` | Resume a paused job without repeating terminal tasks. Return the shared completion promise. |
| `cancel()` | Stop dispatch, cancel pending tasks, abort active extractions and resolve the shared completion promise after cleanup. |
| `getStatus()` | Copy ID, name, state, timestamps, metadata and progress counts. |
| `getProgress()` | Copy current progress counts and calculated statistics. |
| `getSummary()` | Copy aggregate counts, timings and any fatal job error. |
| `getTasks()` | Copy public task metadata, without task options or extraction payloads. |

The primary transitions are:

```text
created -> running
created -> cancelled
running -> pausing -> paused -> running
running -> completed
running / pausing / paused -> cancelling -> cancelled
running / pausing / paused -> failed
```

If the last active task settles during a pause request and no pending work
remains, the job completes. A pause does not freeze HTTP connections or browser
processes. Tasks already dispatched run to completion unless cancelled.

Lifecycle calls are idempotent where the requested state is already reached;
invalid transitions throw `FetcharyValidationError` synchronously. Terminal
states never change, and cancellation never restarts work. A cancelled job's
`start()` returns its settled cancellation summary.

`start()` is not an async wrapper around a new promise: repeated calls return
the same promise object. Calling it on a paused job does not resume that job;
use `resume()`. The promise resolves only after all active extractions
have settled and their existing cleanup has finished. Individual task failures,
explicit cancellation and fatal orchestration failures resolve a terminal
summary; they do not reject the completion promise. Configuration/programmer
errors can throw before execution begins. Listener failures do not reject it.

Completion means every scheduled work item reached a terminal task state. A job
with failed tasks still has status `completed`; use the actual summary counts.
The job-level `failed` state is reserved for fatal orchestration errors.

## Progress and task snapshots

`getProgress()` and every `progress` event use this shape:

```js
{
    jobId: 'job-uuid',
    status: 'running',
    progress: {
        total: 6,
        pending: 2,
        running: 1,
        completed: 2,
        failed: 1,
        cancelled: 0,
        percentage: 50,
    },
    statistics: {
        elapsedMs: 1400,
        tasksPerSecond: 2.14,
        averageTaskDurationMs: 700,
        estimatedRemainingMs: 1400,
    },
}
```

Counts always satisfy
`total = pending + running + completed + failed + cancelled`. Percentage is the
terminal count divided by total, so failed and cancelled tasks contribute to
progress. Zero tasks and zero elapsed time produce finite values; the remaining
time estimate is `null` until there is sufficient information.

Statistics use active job time and exclude fully paused intervals from
throughput. Task duration measures that task's actual execution time.
`getSummary().durationMs` is wall time since start, including pauses.
Progress changes emit events; no polling loop is required. Reading a snapshot
does not expose mutable counters.

`getTasks()` and task events expose:

```ts
{
    id: string;
    jobId: string;
    inputIndex: number;
    extractionIndex: number;
    workIndex: number;
    url: string;
    extractionType: JobExtractionType;
    status: JobTaskStatus;
    startedAt: string | null;
    finishedAt: string | null;
    durationMs: number | null;
    error?: JobError;
}
```

`inputIndex` identifies the input URL or advanced task. `extractionIndex`
identifies its extraction type, and `workIndex` gives flattened input order.
IDs remain stable during pause, resume and cancellation. Pending task durations
are `null`; a cancelled task that never started has duration zero.

## Event contracts

Every listener receives an envelope:

```js
{
    version: 1,
    type: 'taskCompleted',
    jobId: 'job-uuid',
    taskId: 'task-uuid',
    sequence: 12,
    timestamp: '2026-11-29T12:00:00.000Z',
    data: { /* the event-specific payload below */ },
}
```

Sequence numbers strictly increase within a job. Timestamps are ISO UTC strings.
Task events and result events include `taskId`; lifecycle/progress events do
not require it. Each terminal task/job event is delivered at most once.

| Event | `data` |
| --- | --- |
| `started`, `pausing`, `paused`, `resumed`, `cancelling` | Job status snapshot. |
| `stateChanged` | `{ previousStatus, status }`. |
| `completed`, `cancelled`, `failed` | Job summary; fatal failure includes `error`. |
| `taskStarted`, `taskCompleted`, `taskFailed`, `taskCancelled` | Task snapshot; failed/cancelled tasks include normalized `error`. |
| `progress` | Progress/statistics envelope from `getProgress()`. |
| `result` | Completed extraction wrapper described below. |
| `warning` | `{ code: 'LISTENER_ERROR', message, eventType }`. |

Subscribe before calling `start()`:

```js
const onProgress = event => console.log(event.data.progress.percentage);
job.on('progress', onProgress);
job.once('completed', event => console.log(event.data.successRate));
const unsubscribe = job.subscribe(event => console.log(event.sequence, event.type));

job.off('progress', onProgress);
unsubscribe();
```

`on`, `off` and `once` return the job handle. `subscribe` observes all event
types and returns an unsubscribe function. Multiple consumers receive independent
snapshots. Removing one listener does not remove other listeners. Events are not
replayed for a late subscription; terminal jobs do not retain new listeners.

Listeners are synchronous notifications. An async listener's promise is observed
for errors but its completion is not awaited before new work is dispatched or
the job completes. Exceptions/rejected listener promises cannot crash or corrupt
the job. They can produce a `warning`; a failing warning listener does not cause
a recursive warning loop. Ordinary extraction failures use `taskFailed`, never
Node.js EventEmitter's special unhandled `error` event.

## Stream extraction results

A `result` event contains:

```ts
{
    jobId: string;
    taskId: string;
    inputIndex: number;
    extractionIndex: number;
    workIndex: number;
    url: string;
    extractionType: JobExtractionType;
    durationMs: number;
    result: /* the existing extraction result for extractionType */;
}
```

`result` retains its existing shape, including `.data`, timestamps, diagnostics
where applicable, consent state, capture provenance and request-profile metadata.
A binary favicon result remains a Buffer in process. Serialization choices for
binary data belong to a future transport adapter.

No list of these results is stored by the job or embedded in its summary.
Persist or forward them as notifications arrive. Async writers should own a
bounded queue, finish their own pending writes before application shutdown, and
use cooperative pause/resume if their capacity is reached. `await job.start()`
does not imply that consumer-side storage has finished.

The API is transport-independent: an application can map event envelopes to its
own UI messages or transport. Fetchary does not create an SSE/WebSocket server
or automatically log extraction payloads.

## Cancellation and resource cleanup

```js
const controller = new AbortController();
const job = client.createJob({
    urls: ['https://example.com', 'https://example.org'],
    extract: ['metadata'],
    signal: controller.signal,
});

const completion = job.start();
controller.abort();
const summary = await completion;
console.log(summary.status); // 'cancelled'
```

`job.cancel()` has the same job-wide effect. An abort before start cancels the
created job without dispatching requests. An abort while paused cancels its
remaining tasks. Job cancellation and extraction-option AbortSignals combine
through native AbortSignal handling; cancellation propagates through the
existing HTTP transport and BrowserCapture cleanup.

Cancellation stops new dispatch immediately, marks pending work cancelled and
waits for active extractions to settle. A late successful response after
cancellation does not publish a result or mutate a terminal job. The final
summary is available after cleanup, including browser context/process closure.
Native timers and external signal listeners owned by the job are released.

Every work item receives a cancellation signal. The current capture layer treats
AbortSignal captures as uncacheable, so job work bypasses both completed-capture
reuse and in-flight deduplication. This preserves existing cancellation and cache
isolation guarantees. Ordinary client/standalone extraction calls retain their
existing cache behavior. An `analyse` work item still shares its primary capture
and optional browser rendering across all eleven sections internally.

## Errors and summaries

Individual failures emit `taskFailed` and processing continues. `taskCancelled`
counts cancellation separately. Normalized errors contain no raw stack, cause,
headers, cookies or sensitive configuration values:

```js
{
    name: 'FetcharyFetchError',
    code: 'HTTP_ERROR',
    message: 'HTTP request failed',
    status: 404,
    retryable: false,
}
```

Error codes distinguish `VALIDATION_ERROR`, `HTTP_ERROR`, `BROWSER_ERROR`,
`DNS_ERROR`, `TIMEOUT`, `RESOURCE_LIMIT`, `CANCELLED`, `AUTHENTICATION_ERROR`,
`ACCESS_RESTRICTED`, `EXTRACTION_ERROR` and `FATAL_JOB_ERROR`. A 401 is an
authentication failure; 403 and 429 are access restrictions. No task is
automatically retried by the executor; `retryable: false` describes that final
task failure. LinkedIn transport retries are bounded before a task settles and
safe `error.linkedin` fields distinguish rate limiting, login, permission,
challenge, denial and budget failures. Existing extraction methods keep
their existing error classes and behavior outside jobs.

The final summary contains aggregate information:

```js
{
    id: 'job-uuid',
    name: 'Market research',
    status: 'completed',
    createdAt: '2026-11-29T12:00:00.000Z',
    startedAt: '2026-11-29T12:00:01.000Z',
    finishedAt: '2026-11-29T12:05:00.000Z',
    total: 6,
    completed: 5,
    failed: 1,
    cancelled: 0,
    durationMs: 299000,
    successRate: 5 / 6,
    statistics: { /* elapsedMs, tasksPerSecond, averageTaskDurationMs, estimatedRemainingMs */ },
}
```

`successRate` is completed tasks divided by total, or zero for zero tasks. The
summary contains no result payloads or extraction configurations. A fatal
orchestration failure adds a normalized `error` and uses status `failed`.

Lifecycle/task URLs redact sensitive query values and omit fragments. The
explicitly requested extraction result keeps the existing extraction URL/data
contract. Caller metadata must be plain JSON with finite numbers, without
functions, cycles or prototype-pollution keys. Credential keys such as
`authorization`, `cookie`, `password`, `secret`, `apiKey`, `accessToken`,
`refreshToken`, `sessionToken` and `privateKey` are rejected rather than copied
into lifecycle events.

## TypeScript

All job types are exported from `fetchary`; no separate types package is needed.
Event names infer their payloads, and result wrappers discriminate by
`extractionType`:

```ts
import { createExtractor, type JobEvent, type JobSummary } from 'fetchary';

const client = createExtractor({ mode: 'http', maxCompletedJobs: 10 });
const job = client.createJob({
    urls: ['https://example.com'],
    extract: ['metadata', 'price', 'analyse'],
});

job.on('progress', event => {
    const percentage: number = event.data.progress.percentage;
    console.log(percentage);
});

job.on('result', event => {
    const item = event.data;
    if (item.extractionType === 'metadata') console.log(item.result.data.title);
    if (item.extractionType === 'price') console.log(item.result.data.status);
    if (item.extractionType === 'analyse') console.log(item.result.summary);
});

const observe = (event: JobEvent) => {
    if (event.type === 'stateChanged') console.log(event.data.status);
};
const unsubscribe = job.subscribe(observe);
const completion: Promise<JobSummary> = job.start();
completion.finally(unsubscribe);
```

Public types include `JobOptions`, `Job`, `JobId`, `JobStatus`, `JobTask`,
`JobTaskStatus`, `JobProgress`, `JobStatistics`, `JobEvent`, `JobEventMap`,
`JobEventListener`, `JobResult`, `JobSummary`, `JobError` and `JobTaskOptions`.

## Extension boundaries

The lifecycle and versioned event contracts are independent of the in-memory
executor. A future request queue can replace task dispatch and state storage
while keeping stable IDs, extraction work items, progress and result events.
A future crawler can create explicit work items and use the same extraction
entry point, rather than duplicating Fetchary's transport or browser pipeline.

Concurrency is bounded per job. LinkedIn additionally shares request limits
across jobs and clients; optional file coordination covers independent processes.
`taskWaiting` events and `getTasks()[i].waiting` describe its suspended requests,
including `reason` and `retryAt` (epoch milliseconds, or null when unknown).
These waits release dispatch slots for other work. Running task counts can
therefore include more items than the dispatch concurrency. Job pause/cancel and
terminal-result contracts still apply. See [LinkedIn control](LIBRARY.md#linkedin-request-control).

Persistent queues,
distributed execution, scheduling, recursive crawling, adaptive concurrency,
general domain rate limits and general automatic retries remain separate features. Callers must
currently supply the complete finite work list and explicitly control when jobs
start, pause, resume or cancel.
