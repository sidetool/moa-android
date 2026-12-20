import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Clapperboard, Tv, X } from 'lucide-react';
import type { Profile } from '@moa/shared';
import { keys, useProfiles } from '../../api/queries';
import { api } from '../../lib/api';
import { cx } from '../../lib/format';
import { SETUP_STEPS, firstRunAction, markSetupGuideSeen, pageFromScroll, setupGuideSeen } from '../../lib/setup-guide';
import { keepTabInDialog } from '../../lib/dialog-focus';
import { Button, IconButton } from '../../components/ui';
import { Logo } from '../layout/AppShell';

const ICONS: Record<(typeof SETUP_STEPS)[number]['id'], ReactNode> = { sources: <Tv size={30} />, tmdb: <Clapperboard size={30} /> };

/** Marks the first-run guide done on any way out. The app keeps working when the request fails. */
export function useFinishSetup() {
  const client = useQueryClient();
  return () => {
    markSetupGuideSeen();
    const profiles = client.getQueryData<Profile[]>(keys.profiles);
    if (!profiles?.[0]?.needsSetup) return;
    client.setQueryData<Profile[]>(keys.profiles, old => old?.map((profile, index) => index === 0 ? { ...profile, needsSetup: false } : profile));
    void api<{ ok: true }>('/device/setup/complete', { method: 'POST', keepalive: true }).catch(() => { /* sent again on the next launch */ });
  };
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Swipeable two-page introduction in a modal dialog. Skip, close, Escape and the Android back button on
 * the first page end it, back on a later page returns one page. A settings shortcut ends it and opens
 * that place in settings.
 */
export function SetupGuideView({ onClose, onOpen }: { onClose: () => void; onOpen: (path: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const id = useId();
  const last = SETUP_STEPS.length - 1;

  useEffect(() => {
    const element = dialog.current, opener = document.activeElement as HTMLElement | null;
    if (!element) return;
    element.showModal();
    return () => { element.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);

  const go = (next: number) => {
    const target = Math.max(0, Math.min(last, next)), element = track.current;
    setPage(target);
    element?.scrollTo({ left: target * element.clientWidth, behavior: reducedMotion() ? 'auto' : 'smooth' });
  };
  // Swipes move the track. The page settles on the slide that is mostly in view.
  const onScroll = () => {
    const element = track.current;
    if (element) setPage(pageFromScroll(element.scrollLeft, element.clientWidth));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    keepTabInDialog(event);
    if ((event.target as HTMLElement).closest('input, textarea, [role="combobox"]')) return;
    if (event.key === 'ArrowRight') { event.preventDefault(); go(page + 1); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); go(page - 1); }
  };

  return <dialog ref={dialog} className="confirm-dialog setup-guide" aria-labelledby={`${id}-title`} aria-describedby={`${id}-status`} onKeyDown={onKeyDown}
    onCancel={event => { event.preventDefault(); if (page > 0) go(page - 1); else onClose(); }}>
    <header className="setup-guide-head">
      <Logo />
      <h2 id={`${id}-title`} className="sr-only">시작 가이드</h2>
      <IconButton label="시작 가이드 닫기" onClick={onClose}><X size={20} /></IconButton>
    </header>
    <p id={`${id}-status`} className="sr-only" aria-live="polite">{`${SETUP_STEPS.length}장 중 ${page + 1}장, ${SETUP_STEPS[page].title}${SETUP_STEPS[page].optional ? ', 선택' : ''}`}</p>
    <div className="setup-guide-track no-scrollbar" ref={track} onScroll={onScroll} aria-roledescription="carousel" aria-label="시작 가이드">
      {SETUP_STEPS.map((item, index) => <section key={item.id} className="setup-guide-page" aria-roledescription="slide" aria-label={`${index + 1} / ${SETUP_STEPS.length}`}
        aria-hidden={index !== page} inert={index !== page || undefined}>
        <span className="setup-guide-art" aria-hidden="true">{ICONS[item.id]}</span>
        <h3>{item.title}{item.optional && <span className="setup-guide-tag">선택</span>}</h3>
        <p>{item.body}</p>
        <Button className="setup-guide-link" onClick={() => onOpen(item.link)}>{item.action}</Button>
      </section>)}
    </div>
    {/* The dots sit on their own line above the buttons, or between them on short landscape screens. */}
    <footer className="sheet-foot setup-guide-foot">
      <Button variant="ghost" onClick={onClose}>건너뛰기</Button>
      <div className="setup-guide-dots">
        {SETUP_STEPS.map((item, index) => <button key={item.id} type="button" className={cx('setup-guide-dot', index === page && 'is-active')}
          aria-label={`${index + 1}장 ${item.title}${item.optional ? ', 선택' : ''}`} aria-current={index === page ? 'step' : undefined} onClick={() => go(index)} />)}
      </div>
      {/* One button keeps focus when 다음 becomes 시작하기 on the last page. */}
      <Button variant="primary" onClick={page < last ? () => go(page + 1) : onClose}>{page < last ? '다음' : '시작하기'}</Button>
    </footer>
  </dialog>;
}

/** Any way out marks the guide done. A shortcut then opens that place in settings. */
export function SetupGuide({ onClose }: { onClose: () => void }) {
  const finish = useFinishSetup();
  const navigate = useNavigate();
  const close = () => { finish(); onClose(); };
  return <SetupGuideView onClose={close} onOpen={path => { close(); navigate(path); }} />;
}

// One automatic showing per app run. A failed completion or a later visit to Home never brings it back.
let shownThisRun = false;

/** Mounted on Home. Opens once for a fresh install, from the first profile, without its own request. */
export function FirstRunGuide() {
  const needsSetup = useProfiles().data?.[0]?.needsSetup === true;
  const [open, setOpen] = useState(false);
  const finish = useFinishSetup();
  useEffect(() => {
    if (!needsSetup || shownThisRun) return;
    shownThisRun = true;
    // Seen before but the record did not reach the app's data. Record it again quietly instead of reopening.
    const action = firstRunAction(needsSetup, setupGuideSeen());
    if (action === 'record') finish(); else if (action === 'open') setOpen(true);
  }, [needsSetup]); // eslint-disable-line react-hooks/exhaustive-deps
  return open ? <SetupGuide onClose={() => setOpen(false)} /> : null;
}

/** Settings → 정보 entry. Works whether or not the guide ran before. */
export function SetupGuideEntry() {
  const [open, setOpen] = useState(false);
  return <section className="settings-group">
    <h2>시작 가이드</h2>
    <div className="settings-card"><div className="setting"><div><b>시작 가이드</b><small>확장 저장소와 TMDB 연결을 짧게 소개해요.</small></div>
      <Button onClick={() => setOpen(true)}>다시 보기</Button></div></div>
    {open && <SetupGuide onClose={() => setOpen(false)} />}
  </section>;
}
