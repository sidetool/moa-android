import mark from '../../../app/src/main/res/values/moa_mark.xml?raw';
import launch from './android-launch.mp4';

// Show the Android resources and an actual device recording, so the web docs
// don't need a separate reimplementation of the native animation.
const shapes = Array.from(new DOMParser().parseFromString(mark, 'application/xml').querySelectorAll('string'));

export function AndroidLaunchPreview() {
  return <div className="preview-android-launch">
    <div className="preview-android-icons">
      {[36, 16].map(radius => <svg key={radius} viewBox="18 18 72 72" width="72" height="72"
        role="img" aria-label={radius === 36 ? '원형 MOA 아이콘' : '둥근 사각형 MOA 아이콘'}>
        <rect x="18" y="18" width="72" height="72" rx={radius} fill="var(--bg)" />
        {shapes.map(node => <path key={node.getAttribute('name')} d={node.textContent || ''}
          fill={node.getAttribute('name') === 'moa_path_dot' ? 'var(--accent)' : 'var(--accent-ink)'} />)}
      </svg>)}
    </div>
    <video src={launch} aria-label="Android 앱 시작부터 홈까지" muted controls playsInline preload="metadata" />
  </div>;
}
