/** The first-run guide's pages. Short introductions only, every value is entered in the existing settings. */
export const SETUP_STEPS = [
  { id: 'sources', title: '확장 저장소', optional: false, link: '/settings#sources', action: '영상 소스 설정 열기',
    body: '신뢰하는 저장소 주소를 추가하면 원하는 영상 소스를 골라 설치할 수 있어요. 설치한 소스의 작품은 홈과 검색에 나타나요.' },
  { id: 'tmdb', title: 'TMDB 작품 정보', optional: true, link: '/settings#tmdb', action: 'TMDB 설정 열기',
    body: 'TMDB 키를 넣으면 포스터와 줄거리, 출연진 정보를 채워 줘요. 키가 없어도 앱은 그대로 쓸 수 있어요.' }
] as const;

// Kept on the device so a guide that was seen never opens again, even if recording it in the app's data failed.
const SEEN_KEY = 'moa.setupGuideSeen';

export function setupGuideSeen() {
  try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; }
}

export function markSetupGuideSeen() {
  try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* storage unavailable */ }
}

/** The page that is mostly in view after a swipe. */
export function pageFromScroll(left: number, width: number, count: number = SETUP_STEPS.length) {
  if (!(width > 0) || count < 1) return 0;
  return Math.max(0, Math.min(count - 1, Math.round(left / width)));
}

/**
 * What Home does for the first profile. A fresh install opens the guide. A guide already seen on this device
 * only records completion again. Existing users and finished setups do nothing.
 */
export function firstRunAction(needsSetup: boolean | undefined, seen: boolean): 'open' | 'record' | 'none' {
  if (needsSetup !== true) return 'none';
  return seen ? 'record' : 'open';
}
