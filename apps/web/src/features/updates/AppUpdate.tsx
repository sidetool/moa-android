import { lazy, Suspense, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import {
  APP_UPDATE_BUSY, APP_UPDATE_ERRORS, APP_UPDATE_LABELS, APP_UPDATE_OFFERED, APP_UPDATE_RUNNING, appUpdatePercent, appUpdateSnapshot, appVersion,
  releaseSummary, sendAppUpdate, subscribeAppUpdate, type AppUpdateChannel, type AppUpdateCommand, type AppUpdateState
} from '../../lib/app-update';
import { cx, fileSize } from '../../lib/format';
import { Button, ConfirmDialog, IconButton, Select, Skeleton, Toggle } from '../../components/ui';

type Send = (message: AppUpdateCommand) => void;
type Props = { state: AppUpdateState; pending?: AppUpdateCommand['command'] | null; send: Send };

/** Shared by the notice and the settings section. */
export function useAppUpdate() {
  const snapshot = useSyncExternalStore(subscribeAppUpdate, appUpdateSnapshot, appUpdateSnapshot);
  return { ...snapshot, send: (message: AppUpdateCommand) => { sendAppUpdate(message); } };
}

const Markdown = lazy(() => import('react-markdown'));
const day = (iso: string) => { const at = Date.parse(iso); return Number.isFinite(at) ? new Date(at).toLocaleDateString('ko-KR') : ''; };
const when = (at: number) => new Date(at).toLocaleString('ko-KR');

/**
 * Release text comes from outside the app. Raw HTML is dropped, links become plain text and images
 * are removed, so nothing opens, loads or runs from it.
 */
export function ReleaseText({ body }: { body: string }) {
  if (!body.trim()) return <p>등록된 변경 사항이 없어요.</p>;
  return <div className="release-notes-content"><Suspense fallback={<Skeleton className="settings-sk" />}>
    <Markdown skipHtml disallowedElements={['a', 'img', 'image', 'iframe', 'video', 'audio', 'source', 'picture']} unwrapDisallowed urlTransform={() => ''}>{body}</Markdown>
  </Suspense></div>;
}

/** The one next step for the current phase, or null while there is nothing to press. */
function nextStep(state: AppUpdateState): { label: string; message: AppUpdateCommand } | null {
  const tag = state.release?.tag;
  if (!tag) return state.phase === 'failed' ? { label: '다시 확인', message: { command: 'check' } } : null;
  switch (state.phase) {
    case 'available': return { label: '업데이트', message: { command: 'download', tag } };
    case 'downloaded': return { label: '설치', message: { command: 'install', tag } };
    case 'permission': return { label: '허용하고 설치', message: { command: 'install', tag } };
    // The verified file is kept after an installer failure, so only the install step repeats.
    case 'failed': return state.error === 'incompatible' ? null
      : state.error === 'installer' ? { label: '다시 설치', message: { command: 'install', tag } }
      : { label: '다시 시도', message: { command: 'download', tag } };
    default: return null;
  }
}

function progressText(state: AppUpdateState) {
  const percent = appUpdatePercent(state);
  const size = state.total ? `${fileSize(state.received)} / ${fileSize(state.total)}` : state.received ? fileSize(state.received) : '';
  return [percent === null ? '' : `${percent}%`, size].filter(Boolean).join(' · ');
}

/** The download bar used by both screens. Exact width from 0%, sliding while the size is unknown or the file is checked. */
function UpdateProgress({ state }: { state: AppUpdateState }) {
  const percent = state.phase === 'downloading' ? appUpdatePercent(state) : null;
  return <span className={cx('progress download-progress update-download-bar', percent === null && 'is-indeterminate')} aria-hidden="true">
    <i style={percent === null ? undefined : { width: `${percent}%` }} />
  </span>;
}

/** Changes for the offered release, with the same next step as the notice. */
export function ReleaseNotesDialog({ state, pending, send, onClose }: Props & { onClose: () => void }) {
  const release = state.release;
  if (!release) return null;
  const step = nextStep(state);
  return <ConfirmDialog title={`${appVersion(release.tag)} 변경 사항`} className="release-notes-dialog" confirmLabel={step?.label} confirmDisabled={!!pending}
    onClose={onClose} onConfirm={step ? () => { send(step.message); onClose(); } : undefined}>
    {(release.name && release.name !== release.tag || release.publishedAt) && <p className="update-release-meta">{[release.name !== release.tag && release.name, day(release.publishedAt) && `${day(release.publishedAt)} 공개`, release.size ? fileSize(release.size) : ''].filter(Boolean).join(' · ')}</p>}
    <ReleaseText body={release.body} />
  </ConfirmDialog>;
}

/**
 * Quiet notice above the tab bar, never on Shorts, the player or settings. Closing it hides this
 * release for a day, "알림 끄기" turns notices off. Only a running download or check stays visible
 * regardless. A declined or cancelled install rests like any offer and can be installed from settings.
 */
export function AppUpdateNoticeView({ state, pending, send }: Props) {
  const [notes, setNotes] = useState(false);
  const release = state.release;
  const running = APP_UPDATE_RUNNING.includes(state.phase);
  const offered = state.notices && !state.snoozed && APP_UPDATE_OFFERED.includes(state.phase);
  if (!release || !(running || offered)) return null;
  const summary = state.phase === 'available' ? releaseSummary(release.body) : null;
  const step = nextStep(state);
  const name = `MOA ${appVersion(release.tag)}`;
  const message = state.phase === 'downloading' ? <><b>{name}</b> 받는 중 {progressText(state)}</>
    : state.phase === 'verifying' ? <><b>{name}</b> 파일 확인 중…</>
    : state.phase === 'downloaded' ? <><b>{name}</b> 설치 준비가 됐어요</>
    : state.phase === 'permission' ? <><b>{name}</b> 설치하려면 MOA의 앱 설치를 허용해 주세요</>
    : state.phase === 'failed' ? <>{state.error ? APP_UPDATE_ERRORS[state.error] : '업데이트하지 못했어요.'}</>
    : <><b>{name}</b> 업데이트가 있어요</>;
  return <>
    <div className="update-notice app-update-notice" role="status" aria-label="앱 업데이트 알림">
      <p>{message}{summary && <small className="update-notice-summary" title={summary}>{summary}</small>}</p>
      {!running && <IconButton className="app-update-close" label="하루 동안 닫기" onClick={() => send({ command: 'snooze' })}><X size={18} /></IconButton>}
      {running && <UpdateProgress state={state} />}
      <span className="app-update-actions">
        {state.phase === 'available' && <Button variant="ghost" onClick={() => setNotes(true)}>변경 사항</Button>}
        {state.phase === 'downloading' && <Button variant="ghost" disabled={pending === 'cancel'} onClick={() => send({ command: 'cancel' })}>취소</Button>}
        {step && <Button variant="primary" disabled={!!pending} onClick={() => send(step.message)}>{step.label}</Button>}
        {state.phase === 'available' && <Button variant="ghost" onClick={() => send({ command: 'notices', enabled: false })}>알림 끄기</Button>}
        {state.phase === 'failed' && <Link className="text-btn" to="/settings#updates">자세히</Link>}
      </span>
    </div>
    {notes && <ReleaseNotesDialog state={state} pending={pending} send={send} onClose={() => setNotes(false)} />}
  </>;
}

/** One account owns this personal app, and the device bridge decides what can be installed. */
export function AppUpdateNotice() {
  const { state, pending, send } = useAppUpdate();
  return state ? <AppUpdateNoticeView state={state} pending={pending} send={send} /> : null;
}

const STALE_PHASES: AppUpdateState['phase'][] = ['available', 'downloaded', 'permission'];
const CHANNELS: { value: AppUpdateChannel; label: string }[] = [{ value: 'stable', label: '정식' }, { value: 'beta', label: '베타' }];

/** Settings section on the 정보 page. The app checks by itself, nothing downloads until the button. */
export function AppUpdateSettingsView({ state, pending, send }: Props) {
  const [notes, setNotes] = useState(false);
  const release = state.release;
  const busy = APP_UPDATE_BUSY.includes(state.phase) || !!pending;
  const step = nextStep(state);
  const ok = state.phase === 'current' || state.phase === 'empty';
  const running = APP_UPDATE_RUNNING.includes(state.phase);
  const summary = release ? releaseSummary(release.body) : null;
  // A failed recheck keeps the earlier offer and its phase, with the error beside it.
  const stale = !!release && !!state.error && STALE_PHASES.includes(state.phase);
  return <>
    <div className="setting"><div><b>MOA Android {appVersion(state.currentVersion)}</b>
      <small>{state.channel === 'beta' ? '베타' : '정식'} 채널{state.checkedAt ? ` · 최근 확인 ${when(state.checkedAt)}` : ''}</small></div>
      <span className={cx('status-pill', ok && 'is-ok')} role="status">{APP_UPDATE_LABELS[state.phase]}</span></div>
    {release && <div className="setting update-release"><div>
        <b>새 버전 {appVersion(release.tag)}</b>
        {summary && <small className="update-release-summary">{summary}</small>}
        <small>{[state.channel === 'beta' ? '베타' : '정식', day(release.publishedAt) && `${day(release.publishedAt)} 공개`, release.size ? fileSize(release.size) : ''].filter(Boolean).join(' · ')}{' '}
          <button type="button" className="text-btn update-notes" onClick={() => setNotes(true)}>변경 사항 보기</button></small>
        {running && <><UpdateProgress state={state} /><small>{state.phase === 'verifying' ? '받은 파일을 확인하고 있어요.' : progressText(state) || '받는 중…'}</small></>}
        {state.phase === 'permission' && <small>Android 설정에서 ‘이 출처 허용’을 켜고 돌아오면 설치 화면이 이어서 열려요. 지금 하지 않아도 받은 파일은 남아 있어요.</small>}
        {state.phase === 'downloaded' && <small>받은 파일을 확인했어요. 설치 화면을 닫았다면 다시 설치할 수 있어요. 데이터와 설정은 그대로 유지돼요.</small>}
      </div>
      {state.phase === 'downloading' ? <Button disabled={pending === 'cancel'} onClick={() => send({ command: 'cancel' })}>취소</Button>
        : step ? <Button variant="primary" disabled={!!pending} onClick={() => send(step.message)}>{step.label}</Button> : null}
    </div>}
    <div className="setting"><div><b>업데이트 확인</b><small>{state.notices ? '알림이 켜져 있으면 앱이 자동으로 확인해요.' : '알림이 꺼져 있어 자동 확인을 멈췄어요. 여기서 직접 확인할 수 있어요.'} 받기와 설치는 직접 누를 때만 해요.</small></div>
      <Button disabled={busy} onClick={() => send({ command: 'check' })}>{state.phase === 'checking' ? '확인 중…' : '지금 확인'}</Button></div>
    <div className="setting"><div><b>업데이트 채널</b><small>{state.channel === 'beta' ? '베타 릴리스만 받아요. 새 기능을 먼저 쓰지만 문제가 있을 수 있어요.' : '정식 릴리스만 받아요. 충분히 확인한 버전이에요.'} 바꾸면 바로 다시 확인해요.</small></div>
      <Select className="setting-select" aria-label="업데이트 채널" value={state.channel} disabled={busy} options={CHANNELS}
        onChange={value => value !== state.channel && send({ command: 'channel', channel: value as AppUpdateChannel })} /></div>
    <div className="setting"><div><b>업데이트 알림</b><small>새 버전을 자동으로 확인해 화면 아래에 알려 드려요. 끄면 자동 확인도 멈춰요. 시청 중과 쇼츠에서는 표시하지 않아요.</small></div>
      <Toggle label="업데이트 알림" checked={state.notices} disabled={pending === 'notices'} onChange={enabled => send({ command: 'notices', enabled })} /></div>
    {stale && <p className="settings-hint translation-message update-stale" role="status">최근 확인에 실패해 이전에 받은 정보를 표시하고 있어요. {state.error && APP_UPDATE_ERRORS[state.error]}</p>}
    {state.phase === 'failed' && <p className="settings-error translation-message" role="alert">{state.error ? APP_UPDATE_ERRORS[state.error] : '업데이트하지 못했어요. 다시 시도해 주세요.'}</p>}
    {notes && <ReleaseNotesDialog state={state} pending={pending} send={send} onClose={() => setNotes(false)} />}
  </>;
}

export function AppUpdateSettings() {
  const { state, pending, send } = useAppUpdate();
  if (typeof window === 'undefined' || !window.MoaDevice) return null;
  return <section className="settings-group" id="updates">
    <h2>앱 업데이트</h2>
    <div className="settings-card">{state ? <AppUpdateSettingsView state={state} pending={pending} send={send} /> : <Skeleton className="folder-sk" />}</div>
  </section>;
}
