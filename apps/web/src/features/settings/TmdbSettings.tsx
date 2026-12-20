import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clapperboard, Lock } from 'lucide-react';
import { ApiError, api } from '../../lib/api';
import { cx } from '../../lib/format';
import { Button, ConfirmDialog } from '../../components/ui';

interface TmdbConfig { configured: boolean; source: 'environment' | 'database' | 'none'; credentialType: 'token' | 'apiKey' | null; hasSavedCredential: boolean }
type TmdbPatch = { token: string } | { apiKey: string } | { clear: true };

const tmdbKey = ['tmdb-config'] as const;
// A v3 API key is 32 hex characters; anything else is treated as a v4 read access token.
const patchFor = (value: string): TmdbPatch => /^[0-9a-f]{32}$/i.test(value) ? { apiKey: value.toLowerCase() } : { token: value };

function tmdbCheckError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'tmdb-credential-invalid') return 'TMDB가 인증을 거부했어요. 키나 읽기 액세스 토큰을 확인해 주세요.';
    if (error.code === 'tmdb-rate-limited') return 'TMDB 요청이 많아요. 잠시 후 다시 시도해 주세요.';
    if (error.code === 'tmdb-configuration-changed') return '확인 중에 키가 바뀌었어요. 다시 시도해 주세요.';
    if (error.status === 400) return 'API 키 또는 읽기 액세스 토큰 형식을 확인해 주세요.';
  }
  return 'TMDB에 연결하지 못했어요. 네트워크를 확인하고 다시 시도해 주세요.';
}

/** Admin-only TMDB credential. Write-only: the server reports where the key comes from, never the key. */
export function TmdbSettings() {
  const client = useQueryClient();
  const config = useQuery({ queryKey: tmdbKey, queryFn: () => api<TmdbConfig>('/admin/tmdb/config'), staleTime: 60_000 });
  const [draft, setDraft] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const check = useMutation({
    mutationFn: () => api<{ ok: true }>('/admin/tmdb/test', { method: 'POST' }),
    onMutate: () => setMessage(null),
    onSuccess: () => setMessage({ text: '저장된 키로 TMDB 연결을 확인했어요.' }),
    onError: error => setMessage({ text: tmdbCheckError(error), error: true }),
  });
  const save = useMutation({
    gcTime: 0,
    onMutate: () => setMessage(null),
    mutationFn: (body: TmdbPatch) => api<TmdbConfig>('/admin/tmdb/config', { method: 'PATCH', body }),
    onSuccess: (data, body) => {
      client.setQueryData(tmdbKey, data);
      for (const key of ['metadata-status', 'metadata-search', 'home', 'media', 'search'])
        void client.invalidateQueries({ queryKey: [key] });
      setDraft('');
      setDeleting(false);
      setMessage({ text: 'clear' in body ? '저장한 키를 지웠어요.' : 'TMDB 연결을 확인하고 키를 저장했어요.' });
    },
    onError: (error, body) => setMessage({ text: 'clear' in body ? '키를 지우지 못했어요. 다시 시도해 주세요.' : tmdbCheckError(error), error: true })
  });

  const c = config.data;
  const value = draft.trim();
  const fromEnv = c?.source === 'environment';
  const busy = save.isPending || check.isPending;
  const status = config.isPending ? '확인 중' : !c ? '알 수 없음' : c.configured ? '설정됨' : '꺼짐';

  return <div className="tmdb-setting">
    <div className="setting">
      <span className="setting-icon"><Clapperboard size={20} /></span>
      <div><span className="metadata-title"><b>작품 정보 (TMDB)</b><span className={cx('status-pill', c?.configured && 'is-ok')}>{status}</span></span><small>포스터·줄거리·출연진·회차 정보를 가져와요. 잘못 연결된 작품은 상세 화면에서 고칠 수 있어요.</small></div>
    </div>
    {config.isError && <p className="settings-error" role="alert">TMDB 설정을 불러오지 못했어요. <button className="text-btn" onClick={() => void config.refetch()}>다시 시도</button></p>}
    {c && <div className="tmdb-key">
      {fromEnv
        ? <p className="settings-hint metadata-locked"><Lock size={14} aria-hidden="true" /><span>앱에 설정된 키를 쓰고 있어요.</span></p>
        : <form className="tmdb-key-form" onSubmit={e => { e.preventDefault(); if (value && !busy) save.mutate(patchFor(value)); }}>
          <label htmlFor="tmdb-key">{c.hasSavedCredential ? '새 키로 바꾸기' : 'TMDB 키'}</label>
          <div className="tmdb-key-row">
            <input id="tmdb-key" type="password" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} disabled={busy}
              placeholder={c.hasSavedCredential ? `저장됨 · ${c.credentialType === 'apiKey' ? 'API 키' : '읽기 액세스 토큰'}` : 'API 읽기 액세스 토큰 또는 API 키'}
              value={draft} onChange={e => { setDraft(e.target.value); setMessage(null); }} />
            <Button type="submit" variant="primary" disabled={!value || busy}>{save.isPending && !('clear' in (save.variables ?? {})) ? '확인 중…' : '저장'}</Button>
          </div>
          <small className="settings-hint">TMDB 계정의 <a className="text-btn" href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer">설정 → API</a>에서 무료로 받을 수 있어요. 저장한 키는 다시 보여 주지 않아요.</small>
        </form>}
      {c.configured && <div className="tmdb-key-actions">
        <button type="button" className="text-btn" disabled={busy} onClick={() => check.mutate()}>{check.isPending ? '연결 확인 중…' : '저장된 키 연결 테스트'}</button>
        {!fromEnv && c.hasSavedCredential && <button type="button" className="text-btn" disabled={busy} onClick={() => { setMessage(null); setDeleting(true); }}>저장한 키 지우기</button>}
      </div>}
      {message && <p className={message.error ? 'settings-error' : 'settings-hint'} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </div>}
    {deleting && <ConfirmDialog title="TMDB 키 삭제" confirmLabel="삭제" busy={save.isPending} onClose={() => setDeleting(false)} onConfirm={() => save.mutate({ clear: true })}>저장한 TMDB 키를 지울까요? 작품 정보를 더 가져오지 않아요.{message?.error && <p className="settings-error" role="alert">{message.text}</p>}</ConfirmDialog>}
  </div>;
}
