import type { DownloadJob } from "@moa/shared";
import { cx, fileSize } from "../../lib/format";
import type { DownloadMeter } from "../../lib/download-progress";

/**
 * What has arrived: bytes of the known total, or finished HLS segments when only those are counted
 * (the percent comes from them), else just the received size.
 */
export const receivedText = (job: DownloadJob) => {
  if (job.totalBytes) return `${fileSize(job.bytes)} / ${fileSize(job.totalBytes)}`;
  const segments = job.segments && job.segments.total > 0 ? `조각 ${job.segments.completed.toLocaleString("ko-KR")}/${job.segments.total.toLocaleString("ko-KR")}` : "";
  return [segments, job.bytes ? fileSize(job.bytes) : ""].filter(Boolean).join(" · ");
};

/**
 * The download bar shared by the title page and the download list. Unlike the watch-progress bar it has
 * no minimum width: it starts at exactly 0% so it matches the ring and the text. Preparing or receiving
 * without a known total slides a segment; finishing stays full and pulses.
 */
export function DownloadProgress({ meter, className }: { meter: DownloadMeter; className?: string }) {
  const width = meter.indeterminate ? undefined : `${Math.max(0, Math.min(100, meter.percent))}%`;
  return <span className={cx("progress download-progress", meter.indeterminate && "is-indeterminate", !meter.indeterminate && meter.finishing && "is-finishing", className)} aria-hidden="true">
    <i style={width === undefined ? undefined : { width }} />
  </span>;
}
