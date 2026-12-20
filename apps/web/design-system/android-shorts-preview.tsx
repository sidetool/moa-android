import comparison from './android-shorts.mp4';

export function AndroidShortsPreview() {
  return <video className="preview-android-shorts" src={comparison} muted controls playsInline preload="metadata"
    aria-label="쇼츠를 넘기는 중 0.1.4의 회색 재생 아이콘과 0.1.5의 첫 프레임 비교" />;
}
