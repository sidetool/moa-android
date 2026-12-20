import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { keys } from "../../api/queries";
import { Button, ConfirmDialog, IconButton, Skeleton } from "../../components/ui";
import { api, ApiError } from "../../lib/api";
import { mediaFolderPath } from "../../lib/device-media";
import { cx, fileSize } from "../../lib/format";

type ImportedFile = { id: string; name: string; bytes: number };
const MAX_DELETE = 256;

export function ImportedFiles({ scanning }: { scanning: boolean }) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(new Set<string>());
  const [confirm, setConfirm] = useState<ImportedFile[] | null>(null);
  const [notice, setNotice] = useState("");
  const copies = useQuery({
    queryKey: keys.imports, enabled: open, staleTime: 0,
    queryFn: ({ signal }) => api<ImportedFile[]>("/library/imports", { signal }),
    select: rows => rows.map(file => file.name.startsWith("/") ? { ...file, name: mediaFolderPath(file.name) } : file)
  });
  const files = copies.data ?? [];
  const picked = files.filter(file => selected.has(file.id));
  const remove = useMutation({
    mutationFn: (batch: ImportedFile[]) => api<{ removed: number }>("/library/imports", {
      method: "DELETE", body: { ids: batch.map(file => file.id) }
    }),
    onSuccess: ({ removed }, batch) => {
      setConfirm(null);
      setSelected(current => {
        const next = new Set(current);
        batch.forEach(file => next.delete(file.id));
        return next;
      });
      setNotice(removed === batch.length
        ? `사본 ${removed}개를 삭제했어요. 기기 원본은 그대로 남아 있어요.`
        : `선택한 ${batch.length}개 중 ${removed}개를 삭제했어요. 남은 파일을 확인해 주세요.`);
    },
    onError: error => {
      if (error instanceof ApiError && error.code === "import-changed") {
        setConfirm(null);
        setSelected(new Set());
        setNotice("파일 목록이 바뀌어 삭제하지 않았어요. 목록을 확인하고 다시 선택해 주세요.");
      }
    },
    // The server starts the same scan after deleting copies as after importing them.
    onSettled: () => { window.dispatchEvent(new Event("moa:media-imported")); }
  });
  const ask = (batch: ImportedFile[]) => {
    if (!batch.length || batch.length > MAX_DELETE) return;
    remove.reset();
    setNotice("");
    setConfirm(batch);
  };
  const locked = remove.isPending || scanning || copies.isError || copies.isFetching;
  const all = files.slice(0, MAX_DELETE);
  const checked = all.length > 0 && all.every(file => selected.has(file.id));
  return <>
    <section className={cx("settings-card download-group library-imported", open && "is-open")}>
      <div className="download-group-head">
        <button type="button" className="download-group-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          <span className="download-group-text"><b>가져온 파일 관리</b><small>앱에 복사한 파일만 삭제해요. 기기 원본은 남아요.</small></span>
          <ChevronDown size={18} className="download-group-chevron" aria-hidden="true" />
        </button>
      </div>
      <div id={panel} hidden={!open}>
        {notice && <p className={cx("download-notice", remove.isError && "is-warn")} role="status">{notice}</p>}
        {open && copies.isPending && <Skeleton className="folder-sk" />}
        {copies.isError && <p className="download-notice is-warn" role="alert">파일 목록을 읽지 못했어요. <button className="text-btn" onClick={() => void copies.refetch()}>다시 시도</button></p>}
        {copies.isSuccess && !files.length && <p className="download-notice">가져온 파일이 없어요.</p>}
        {open && !!files.length && <>
          <div className="list-selection download-toolbar">
            <label><input type="checkbox" disabled={locked} checked={checked}
              ref={input => { if (input) input.indeterminate = !checked && picked.length > 0; }}
              onChange={event => setSelected(new Set(event.target.checked ? all.map(file => file.id) : []))} />
              {files.length > MAX_DELETE ? `앞 ${MAX_DELETE}개 선택` : "전체 선택"}
            </label>
            <span>{picked.length}개 선택</span>
            <Button icon={<Trash2 size={16} />} disabled={!picked.length || locked} onClick={() => ask(picked)}>선택 삭제</Button>
          </div>
          <ul className="download-list download-group-items">
            {files.map((file, index) => {
              const id = `${panel}-file-${index}`;
              const checked = selected.has(file.id);
              return <li key={file.id} className="download-job">
                <input id={id} className="selection-checkbox" type="checkbox" checked={checked} disabled={locked || (!checked && picked.length >= MAX_DELETE)}
                  onChange={() => setSelected(current => {
                    const next = new Set(current);
                    if (checked) next.delete(file.id); else next.add(file.id);
                    return next;
                  })} />
                <label className="download-job-body" htmlFor={id}><b>{file.name}</b><small>{fileSize(file.bytes)}</small></label>
                <span className="download-actions"><IconButton label={`${file.name} 사본 삭제`} disabled={locked} onClick={() => ask([file])}><Trash2 size={18} /></IconButton></span>
              </li>;
            })}
          </ul>
        </>}
      </div>
    </section>
    {confirm && <ConfirmDialog title="가져온 파일 삭제" confirmLabel="삭제" busy={remove.isPending} confirmDisabled={scanning}
      onClose={() => setConfirm(null)} onConfirm={() => remove.mutate(confirm)}>
      {confirm.length === 1 ? `‘${confirm[0].name}’ 사본` : `선택한 사본 ${confirm.length}개`}({fileSize(confirm.reduce((sum, file) => sum + file.bytes, 0))})를 앱에서 삭제할까요?
      <p className="settings-hint">기기에 있는 원본 파일은 그대로 남아요.</p>
      {remove.isError && <p className="settings-error" role="alert">{remove.error instanceof ApiError && remove.error.code === "import-in-use"
        ? "재생 중인 파일이 있어요. 재생을 종료한 뒤 다시 시도해 주세요."
        : "파일을 삭제하지 못했어요. 목록을 확인하고 다시 시도해 주세요."}</p>}
    </ConfirmDialog>}
  </>;
}
