import type { DownloadJob, Episode } from "@moa/shared";

export type PlaybackLocation = "auto" | "source" | "saved";
export function playbackLocationFromQuery(value: string | null): PlaybackLocation {
  return value === "source" || value === "saved" ? value : "auto";
}

export function watchPath(episodeId: string, savedOnly = false) {
  return `/watch/${encodeURIComponent(episodeId)}${savedOnly ? "?location=saved" : ""}`;
}

// The download list is local. Loading a title's full details would wake the provider.
export type EpisodeRow = Pick<Episode, "id" | "title"> & Partial<Episode>;
export function savedEpisodes(mediaId: string | undefined, jobs: DownloadJob[] = []): EpisodeRow[] {
  if (!mediaId) return [];
  return jobs.filter(job => job.mediaId === mediaId && job.state === "ready")
    .sort((a, b) => a.episodeTitle.localeCompare(b.episodeTitle, "ko", { numeric: true }))
    .map(job => ({ id: job.episodeId, title: job.episodeTitle || job.title }));
}
