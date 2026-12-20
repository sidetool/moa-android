import type { Settings } from '@moa/shared';

type Frame = { width: number; height: number };
type Box = Frame & { left: number; top: number };

/** Both rectangles include the player's scale-to-fill transform. Exclude bars and cropped content. */
export function visibleVideoBox(player: Box, video: Box, source: Frame, cover: boolean): Box {
  const width = source.width || video.width, height = source.height || video.height;
  const scale = (cover ? Math.max : Math.min)(video.width / width, video.height / height);
  const x = video.left - player.left + (video.width - width * scale) / 2;
  const y = video.top - player.top + (video.height - height * scale) / 2;
  const left = Math.max(0, x), top = Math.max(0, y);
  return { left, top, width: Math.min(player.width, x + width * scale) - left, height: Math.min(player.height, y + height * scale) - top };
}

type Insets = { left: number; right: number; top: number; bottom: number };

/**
 * CSS pixels, relative to the visible picture. A control bar entirely in a letterbox costs no space.
 * `centerBottom` is the lower edge of the touch play/seek group while it is shown: a lifted cue
 * never climbs over it, which matters on short landscape phones.
 */
export function deviceSubtitleLayout(
  picture: Box, player: Frame, scale: number, heightPercent: number,
  safe: Insets = { left: 0, right: 0, top: 0, bottom: 0 }, controlsTop = player.height, centerBottom = 0
) {
  const { width, height, left, top } = picture;
  // Use picture height on landscape video, limit by line width for vertical video.
  // A phone in portrait still needs legible type, while a tiny PiP window needs room for both lines.
  const floor = Math.min(15, height * .09, width * .06);
  const fontSize = Math.max(floor, Math.min(height * .054, width * .05)) * scale / 100;
  const gap = Math.min(8, height * .04);
  const inset = Math.min(width * .25, Math.max(width * .05, safe.left - left + gap, left + width - (player.width - safe.right) + gap));
  const occlusion = top + height - Math.min(controlsTop, player.height - safe.bottom);
  // Where the cue sits with the controls hidden.
  const rest = Math.max(height * (.075 + heightPercent / 100), top + height - (player.height - safe.bottom) + gap);
  return {
    fontSize,
    inset,
    top: Math.max(0, safe.top - top) + gap,
    bottom: Math.max(rest, occlusion + gap),
    rest,
    // The line box already carries half-leading above the glyphs.
    clear: centerBottom > 0 ? Math.max(0, centerBottom - top + gap / 2) : 0
  };
}

/**
 * A wrapped cue is one block. Moving it up must not clip its first line against the top edge.
 * When it cannot fit between the center buttons and the seek bar, it rises only up to the
 * buttons and lets the bottom bar's gradient overlap it, as the PWA's unlifted cues did.
 */
export function deviceCueTop(height: number, extent: number, layout: { top: number; bottom: number; rest?: number; clear?: number }) {
  let start = height - layout.bottom - extent;
  if (layout.clear && start < layout.clear) start = Math.min(layout.clear, height - (layout.rest ?? layout.bottom) - extent);
  return Math.max(0, Math.min(height - extent, Math.max(layout.top, start)));
}

type Paint = {
  background: NonNullable<Settings['subtitleBackground']>;
  padding?: number;
  shadow?: number | string | null;
  outline?: number | string | null;
};

/** Shared by Android playback and the settings preview. An explicit zero disables that effect. */
export function deviceSubtitlePaint({ background, padding = 6, shadow, outline }: Paint) {
  const boxed = background === 'solid' || background === 'soft';
  const stroke = typeof outline === 'number' ? `${outline}px` : outline === 'thin' ? '1px' : outline === 'thick' ? '2px'
    : outline !== 'none' && background === 'original' ? '.11em' : '0px';
  const textShadow = typeof shadow === 'number' ? shadow ? `0 ${shadow}px ${shadow * 1.5}px #000` : 'none'
    : shadow === 'soft' ? '1px 2px 3px #000' : shadow === 'strong' ? '2px 3px 2px #000, 0 0 6px #000'
    : shadow === 'none' || boxed ? 'none' : background === 'none' ? '0 1px 3px #000' : '0 .06em .12em #000, 0 0 .08em #000';
  return {
    background: background === 'solid' ? '#000' : background === 'soft' ? 'rgba(0, 0, 0, .5)' : 'transparent',
    padding: boxed ? `${padding / 2}px ${padding}px` : '0px',
    textShadow, WebkitTextStroke: `${stroke} #000`, paintOrder: 'stroke fill' as const
  };
}
