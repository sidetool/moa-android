import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChartColumn, Lock } from 'lucide-react';
import { Button, ConfirmDialog } from '../../components/ui';
import { api } from '../../lib/api';
import { cx } from '../../lib/format';

const configKey = ['kobis-config'] as const;
type Config = { configured: boolean; locked: boolean };

async function kobisConfig(body?: { apiKey: string } | { clear: true }) {
  const { configured, locked } = await api<Config>('/admin/kobis/config', body ? { method: 'PATCH', body } : {});
  return { configured, locked };
}

export function KobisSettings() {
  const client = useQueryClient();
  const config = useQuery({ queryKey: configKey, queryFn: () => kobisConfig(), staleTime: 60_000 });
  const input = useRef<HTMLInputElement>(null);
  const [entered, setEntered] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const c = config.data;
  const status = config.isPending ? '확인 중' : !c ? '알 수 없음' : !c.configured ? '선택 사항' : c.locked ? '앱 설정 키' : '키 저장됨';

  // Keep the credential out of the query and mutation caches, including failed requests.
  const save = async (clear = false) => {
    if (!c || c.locked || saving) return;
    const apiKey = input.current?.value.trim() ?? '';
    if (!clear && !/^[A-Za-z0-9_-]{16,200}$/.test(apiKey)) {
      setMessage({ text: 'KOBIS 키를 확인해 주세요. 영문, 숫자, 밑줄, 하이픈으로 된 16~200자 키를 입력해 주세요.', error: true });
      return;
    }
    if (input.current) input.current.value = '';
    setEntered(false); setSaving(true); setMessage(null);
    try {
      const next = await kobisConfig(clear ? { clear: true } : { apiKey });
      client.setQueryData(configKey, next);
      setDeleting(false);
      setMessage({ text: clear ? '키를 지웠어요.' : '키를 저장했어요.' });
    } catch {
      setMessage({ text: clear ? '키를 지우지 못했어요.' : '키를 저장하지 못했어요. 키를 확인하고 다시 시도해 주세요.', error: true });
    } finally { setSaving(false); }
  };

  return <div className="tmdb-setting">
    <div className="setting">
      <span className="setting-icon"><ChartColumn size={20} /></span>
      <div><span className="metadata-title"><b>국내 박스오피스 (KOBIS)</b><span className={cx('status-pill', c?.configured && 'is-ok')}>{status}</span></span><small>국내 박스오피스 플러그인이 영화진흥위원회에서 순위를 가져올 때 사용해요.</small></div>
    </div>
    {config.isError && <p className="settings-error" role="alert">KOBIS 설정을 불러오지 못했어요. <button className="text-btn" onClick={() => void config.refetch()}>다시 시도</button></p>}
    {c && <div className="tmdb-key">
      {c.locked
        ? <p className="settings-hint metadata-locked"><Lock size={14} aria-hidden="true" /><span>앱에 설정된 키를 쓰고 있어요.</span></p>
        : <form className="tmdb-key-form" onSubmit={event => { event.preventDefault(); void save(); }}>
          <label htmlFor="kobis-key">{c.configured ? '새 키로 바꾸기' : 'KOBIS API 키'}</label>
          <div className="tmdb-key-row">
            <input id="kobis-key" ref={input} type="password" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
              disabled={saving} placeholder={c.configured ? '저장됨' : 'KOBIS API 키'} onChange={event => { setEntered(!!event.target.value.trim()); setMessage(null); }} />
            <Button type="submit" variant="primary" disabled={!entered || saving}>{saving && !deleting ? '저장 중…' : '저장'}</Button>
          </div>
          {c.configured && <button type="button" className="text-btn tmdb-clear" disabled={saving} onClick={() => { setMessage(null); setDeleting(true); }}>저장한 키 지우기</button>}
        </form>}
      {message && !deleting && <p className={message.error ? 'settings-error' : 'settings-hint'} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </div>}
    {deleting && <ConfirmDialog title="KOBIS 키 삭제" confirmLabel="삭제" busy={saving} onClose={() => setDeleting(false)} onConfirm={() => void save(true)}>저장한 KOBIS 키를 지울까요?{message?.error && <p className="settings-error" role="alert">{message.text}</p>}</ConfirmDialog>}
  </div>;
}
