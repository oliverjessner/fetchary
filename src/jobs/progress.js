'use strict';

function progressCounts(counts) {
  const terminal = counts.completed + counts.failed + counts.cancelled;
  return { ...counts, percentage: counts.total ? terminal / counts.total * 100 : 100 };
}

function jobStatistics({ counts, startedAt, finishedAt, now, pausedAt, pausedMs, activeDurationMs, settledStarted }) {
  const elapsedMs = startedAt === null ? 0 : Math.max(0, (finishedAt ?? pausedAt ?? now) - startedAt - pausedMs);
  const tasksPerSecond = elapsedMs > 0 ? settledStarted / elapsedMs * 1000 : 0;
  const remaining = counts.pending + counts.running;
  return { elapsedMs, tasksPerSecond,
    averageTaskDurationMs: settledStarted ? activeDurationMs / settledStarted : 0,
    estimatedRemainingMs: remaining === 0 ? 0 : tasksPerSecond > 0 ? remaining / tasksPerSecond * 1000 : null };
}

module.exports = { progressCounts, jobStatistics };
