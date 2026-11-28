import {
  createExtractor, extractText,
  type Job, type JobId, type JobStatus, type JobTask, type JobTaskStatus,
  type JobProgress, type JobStatistics, type JobEvent, type JobEventMap,
  type JobEventListener, type JobResult, type JobSummary, type JobError,
  type JobTaskOptions, type JobOptions, type JobStatusSnapshot,
} from '../src';

async function jobTypes() {
  const client = createExtractor({ mode: 'http', maxCompletedJobs: 10 });
  const urls = ['https://example.com', 'https://example.org'] as const;
  const options: JobOptions = {
    urls, extract: ['metadata', 'price', 'analyse'] as const,
    concurrency: 2, metadata: { projectId: 'example', nested: [1, true, null] },
  };
  const job: Job = client.createJob(options);
  const id: JobId = job.id;
  const status: JobStatus = job.status;
  const snapshot: JobStatusSnapshot = job.getStatus();
  const progress: JobProgress = job.getProgress();
  const statistics: JobStatistics = progress.statistics;
  const tasks: JobTask[] = job.getTasks();
  const taskStatus: JobTaskStatus | undefined = tasks[0]?.status;
  const known: Job | undefined = client.getJob(id);
  const jobs: JobStatusSnapshot[] = client.listJobs();

  const onProgress: JobEventListener<'progress'> = event => {
    const percentage: number = event.data.progress.percentage;
    const remaining: number | null = event.data.statistics.estimatedRemainingMs;
    return [percentage, remaining];
  };
  job.on('progress', onProgress).off('progress', onProgress);
  job.once('completed', event => {
    const completed: number = event.data.completed;
    return completed;
  });
  job.on('taskFailed', event => {
    const error: JobError | undefined = event.data.error;
    return error?.code;
  });
  job.on('result', event => {
    const item: JobResult = event.data;
    if (item.extractionType === 'metadata') {
      const title: string | null = item.result.data.title;
      return title;
    }
    if (item.extractionType === 'price') return item.result.data.candidates;
    if (item.extractionType === 'analyse') return item.result.results.metadata;
    if (item.extractionType === 'text') return item.result.content;
  });
  const subscribe = (event: JobEvent) => {
    if (event.type === 'stateChanged') {
      const state: JobStatus = event.data.status;
      return state;
    }
    if (event.type === 'result' && event.data.extractionType === 'telephone') {
      return event.data.result.numbers;
    }
  };
  const unsubscribe: () => void = job.subscribe(subscribe);
  const eventData: JobEventMap['progress'] = progress;
  const completion: Promise<JobSummary> = job.start();
  const paused: Promise<JobStatusSnapshot> = job.pause();
  const resumed: Promise<JobSummary> = job.resume();
  const cancelled: Promise<JobSummary> = job.cancel();
  const summary: JobSummary = await completion;
  const removed: boolean = client.removeJob(id);
  const cleared: number = client.clearJobs();
  unsubscribe();

  const task: JobTaskOptions = { url: 'https://example.com', extract: ['selector'], options: { selector: 'main' } };
  client.createJob({ tasks: [task], options: { profile: 'mobile-1' } });
  // Existing library consumers remain valid.
  const text: string = (await client.extractText('https://example.com')).content;
  const standalone: string = (await extractText('https://example.org')).data;

  // @ts-expect-error urls and advanced tasks are mutually exclusive
  client.createJob({ urls, extract: ['metadata'], tasks: [task] });
  // @ts-expect-error declarative URL jobs require an extraction list
  client.createJob({ urls });
  // @ts-expect-error unknown extraction type
  client.createJob({ urls, extract: ['crawler'] });
  // @ts-expect-error metadata must be JSON values
  client.createJob({ urls, extract: ['metadata'], metadata: { callback: () => 1 } });
  // @ts-expect-error progress payload has counts rather than an extraction result
  job.on('progress', event => event.data.result);
  // @ts-expect-error unknown event names cannot be subscribed
  job.on('error', () => {});
  // @ts-expect-error the public status is readonly
  job.status = 'running';
  // @ts-expect-error registry settings are creation-only
  client.configure({ maxCompletedJobs: 5 });
  return [id, status, snapshot, statistics, tasks, taskStatus, known, jobs, eventData,
    paused, resumed, cancelled, summary, removed, cleared, text, standalone];
}
void jobTypes;
