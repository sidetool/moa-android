import { ContinueArtPreview } from './continue-art-preview';
import { AndroidLaunchPreview } from './android-launch-preview';
import { AndroidShortsPreview } from './android-shorts-preview';
import { ConnectionPattern } from './preview-components';
import type { ComponentType } from 'react';
import { AnimeSchedulePreview } from './anime-schedule-preview';
import { TitleOverviewPreview, CatalogRefreshPattern, ButtonsPreview, ConfirmationPreview, DownloadVisibilityPreview, DownloadProgressPreview, AppUpdatePreview, SetupGuidePreview, FeedbackPreview, SourceInstallPattern, FieldsPreview, FilterPattern, FormPattern, NextEpisodeLeadPattern, NumberStepperPreview, PlaybackExperimentsPreview, PlayerFeedbackPreview, PlayerQualityPreview, PlayerShortcutsPreview, SegmentedPreview, SelectPreview, SheetPreview, SubtitleCompatibilityPreview, SubtitleTimingPreview, TogglePreview, EpisodeMarksPreview, ActionMenuPreview } from './preview-components';

// Markdown selects registered components without evaluating source code.
export const previews: Record<string, ComponentType> = {
  'android-launch': AndroidLaunchPreview,
  'android-shorts': AndroidShortsPreview,
  'title-overview': TitleOverviewPreview,
  'catalog-refresh': CatalogRefreshPattern,
  buttons: ButtonsPreview,
  segmented: SegmentedPreview,
  fields: FieldsPreview,
  select: SelectPreview,
  toggle: TogglePreview,
  feedback: FeedbackPreview,
  confirmation: ConfirmationPreview,
  sheet: SheetPreview,
  'source-install': SourceInstallPattern,
  'connection-check': ConnectionPattern,
  'form-pattern': FormPattern,
  'filter-pattern': FilterPattern,
  'anime-schedule': AnimeSchedulePreview,
  'player-feedback': PlayerFeedbackPreview,
  'subtitle-timing': SubtitleTimingPreview,
  'player-shortcuts': PlayerShortcutsPreview,
  'playback-experiments': PlaybackExperimentsPreview,
  'player-quality': PlayerQualityPreview,
  'subtitle-compatibility': SubtitleCompatibilityPreview,
  'download-visibility': DownloadVisibilityPreview,
  'download-progress': DownloadProgressPreview,
  'app-update': AppUpdatePreview,
  'setup-guide': SetupGuidePreview,
  'number-stepper': NumberStepperPreview,
  'next-episode-lead': NextEpisodeLeadPattern,
  'continue-art': ContinueArtPreview,
  'episode-marks': EpisodeMarksPreview,
  'action-menu': ActionMenuPreview,
};
