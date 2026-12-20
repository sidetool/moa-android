import type { DownloadJob, DownloadStatus } from "@moa/shared";

type Progress = Pick<DownloadJob, "state" | "bytes" | "totalBytes" | "segments">;

/** The counts behind the progress: bytes when the size is known, finished HLS segments otherwise. */
function progressParts(job: Omit<Progress, "state">): [done: number, total: number] | null {
  const usable = (done: number, total: number) => Number.isFinite(done) && Number.isFinite(total) && total > 0;
  if (job.totalBytes && usable(job.bytes, job.totalBytes)) return [job.bytes, job.totalBytes];
  if (job.segments && usable(job.segments.completed, job.segments.total)) return [job.segments.completed, job.segments.total];
  return null;
}

/** Received share in 0..1, or null while both the size and the segment count are unknown. */
export function downloadRatio(job: Omit<Progress, "state">): number | null {
  const parts = progressParts(job);
  return parts ? Math.min(1, Math.max(0, parts[0] / parts[1])) : null;
}

/**
 * Whole percent while receiving, the one number the bar, the ring and the text all use.
 * Multiplying before dividing keeps exact counts exact (29 of 100 is 29, not 28.999…), and the
 * small allowance absorbs float error on huge byte counts. It stays below 100 until the job
 * leaves `downloading`, and is null without a known total.
 */
export function downloadPercent(job: Progress): number | null {
  if (job.state !== "downloading") return null;
  const parts = progressParts(job);
  if (!parts) return null;
  return Math.min(99, Math.max(0, Math.floor(parts[0] * 100 / parts[1] + 1e-7)));
}

/**
 * What a progress bar shows for one job. `null` hides it: waiting, finished or stopped jobs.
 * `indeterminate` covers resolving the stream and receiving without a known total.
 */
export type DownloadMeter = { percent: number; indeterminate?: false; finishing?: boolean } | { indeterminate: true };

export function downloadMeter(job: Progress): DownloadMeter | null {
  if (job.state === "resolving") return { indeterminate: true };
  if (job.state === "finalizing") return { percent: 100, finishing: true };
  if (job.state !== "downloading") return null;
  const percent = downloadPercent(job);
  return percent === null ? { indeterminate: true } : { percent };
}

const RUNNING_ORDER: DownloadJob["state"][] = ["downloading", "finalizing", "resolving"];

/**
 * Folded title group in the download list. The app transfers one episode at a time, so the bar follows
 * the episode actually running and never moves backwards as waiting episodes start or finish;
 * waiting episodes are counted separately in the text. Hidden while nothing runs.
 */
export function downloadGroupMeter(jobs: Progress[]): DownloadMeter | null {
  for (const state of RUNNING_ORDER) {
    const job = jobs.find(item => item.state === state);
    if (job) return downloadMeter(job);
  }
  return null;
}

const ACTIVE: DownloadJob["state"][] = ["queued", "resolving", "downloading", "finalizing"];

/**
 * Received bytes move every second, so a title page follows that title's running job at that pace.
 * The full list, waiting jobs and other titles' jobs keep the 2s pace; nothing active stops polling.
 * React Query skips hidden pages and never overlaps a slow request with the next tick.
 */
export function downloadPollInterval(pages: Pick<DownloadStatus, "jobs" | "activeJobs">[] | undefined, mediaId?: string): number | false {
  if (!pages?.length) return false;
  const jobs = pages.flatMap(page => page.jobs);
  if (mediaId && jobs.some(job => job.mediaId === mediaId && RUNNING_ORDER.includes(job.state))) return 1000;
  return pages.some(page => (page.activeJobs ?? 0) > 0) || jobs.some(job => ACTIVE.includes(job.state)) ? 2000 : false;
}
