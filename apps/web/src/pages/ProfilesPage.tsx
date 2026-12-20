import { Check, ImagePlus, Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import type { Profile } from "@moa/shared";
import { keys, useProfiles } from "../api/queries";
import { Avatar, Logo } from "../features/layout/AppShell";
import { AVATAR_GROUPS, AvatarArt, avatarSpec } from "../components/avatars";
import { Button } from "../components/ui";
import { api, ApiError, currentProfileId, uploadProfilePhoto } from "../lib/api";
import { isPhotoAvatar, profilePhotoUrl } from "../lib/profile-photo";
import { PhotoCropper } from "../features/profiles/PhotoCropper";
import { cx } from "../lib/format";

/** Avatar value while a cropped picture waits for the profile to be saved. */
const PENDING_PHOTO = "photo:pending";
/** Larger originals are refused before decoding; the crop is what gets uploaded. */
const MAX_PICKED_BYTES = 40 * 1024 * 1024;

/** The editor's own picture: one waiting to upload, else the saved one. */
type OwnPhoto = { avatar: string; url: string };

function AvatarPicker({ value, onPick, photo, onUpload }: { value: string; onPick: (id: string) => void; photo?: OwnPhoto; onUpload?: () => void }) {
  return <div className="avatar-picker">
    {(photo || onUpload) && <section aria-label="내 사진">
      <h3>내 사진</h3>
      <div className="avatar-picker-grid" role="radiogroup" aria-label="내 사진">
        {photo && <button type="button" role="radio" aria-checked={photo.avatar === value} aria-label="내 사진" className={cx("avatar-choice", photo.avatar === value && "is-active")} onClick={() => onPick(photo.avatar)}>
          <img className="avatar-choice-photo" src={photo.url} alt="" draggable={false} />
          {photo.avatar === value && <Check size={18} className="avatar-choice-check" aria-hidden="true" />}
        </button>}
        {onUpload && <button type="button" className="avatar-choice avatar-upload" onClick={onUpload}>
          <ImagePlus size={24} aria-hidden="true" /><span>{photo ? "다른 사진" : "사진 올리기"}</span>
        </button>}
      </div>
    </section>}
    {AVATAR_GROUPS.map(group => <section key={group.label} aria-label={group.label}>
      <h3>{group.label}</h3>
      <div className="avatar-picker-grid" role="radiogroup" aria-label={group.label}>
        {group.ids.map(id => <button type="button" key={id} role="radio" aria-checked={id === value} aria-label={avatarSpec(id)?.label} className={cx("avatar-choice", id === value && "is-active")} onClick={() => onPick(id)}>
          <AvatarArt id={id} />
          {id === value && <Check size={18} className="avatar-choice-check" aria-hidden="true" />}
        </button>)}
      </div>
    </section>)}
  </div>;
}

function ProfileEditor({ profile, close }: { profile: Profile; close: () => void }) {
  const client = useQueryClient();
  const remember = (saved: Profile) => client.setQueryData<Profile[]>(keys.profiles, profiles =>
    profiles?.map(item => item.id === saved.id ? saved : item));
  const [name, setName] = useState(profile.name);
  const [avatar, setAvatar] = useState(() => profile.avatar && (avatarSpec(profile.avatar) || isPhotoAvatar(profile.avatar)) ? profile.avatar : "");
  const [pendingPhoto, setPendingPhoto] = useState<{ image: Blob; url: string }>();
  const [cropping, setCropping] = useState<File>();
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (pendingPhoto) URL.revokeObjectURL(pendingPhoto.url); }, [pendingPhoto]);
  const savedPhoto = isPhotoAvatar(profile.avatar) ? { avatar: profile.avatar, url: profilePhotoUrl(profile.id, profile.avatar) } : undefined;
  const ownPhoto: OwnPhoto | undefined = pendingPhoto ? { avatar: PENDING_PHOTO, url: pendingPhoto.url } : savedPhoto;
  const pickFile = (file?: File) => {
    if (!file) return;
    if (!/^image\//.test(file.type) || file.size > MAX_PICKED_BYTES) { setError("JPEG, PNG, WebP, GIF 사진만 올릴 수 있어요. 40MB 이하로 골라 주세요."); return; }
    setError("");
    setCropping(file);
  };
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true); setError("");
    const upload = avatar === PENDING_PHOTO ? pendingPhoto : undefined;
    try {
      remember(await api<Profile>(`/profiles/${encodeURIComponent(profile.id)}`, {
        method: "PATCH", body: { name: name.trim(), ...(upload || avatar === (profile.avatar ?? "") ? {} : { avatar }) }
      }));
    } catch {
      setError("저장하지 못했어요. 다시 시도해 주세요.");
      setBusy(false);
      return;
    }
    if (upload) {
      try {
        const saved = await uploadProfilePhoto(profile.id, upload.image);
        remember(saved);
        setPendingPhoto(undefined);
        setAvatar(saved.avatar ?? "");
      } catch (e) {
        const code = e instanceof ApiError ? e.status : 0;
        setError(code === 413 ? "사진이 너무 커요. 다른 사진을 골라 주세요." : code === 415 || code === 422 ? "이 사진은 쓸 수 없어요. 다른 사진을 골라 주세요." : "프로필은 저장했지만 사진을 올리지 못했어요. 다시 저장해 주세요.");
        setBusy(false);
        return;
      }
    }
    setBusy(false);
    close();
  };
  return (
    <form className="profile-editor" onSubmit={submit}>
      <button type="button" className="profile-editor-avatar" aria-expanded={picking} aria-label="프로필 이미지 바꾸기" onClick={() => setPicking(v => !v)}>
        <Avatar profile={{ name: name || "?", color: profile.color, avatar, id: profile.id, photoUrl: avatar === PENDING_PHOTO ? pendingPhoto?.url : undefined }} size={120} />
        <span className="profile-editor-pencil" aria-hidden="true"><Pencil size={16} /></span>
      </button>
      {picking && <AvatarPicker value={avatar} onPick={id => setAvatar(id)} photo={ownPhoto}
        onUpload={() => fileInput.current?.click()} />}
      <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden
        onChange={event => { pickFile(event.target.files?.[0]); event.target.value = ""; }} />
      {cropping && <PhotoCropper file={cropping} onCancel={() => setCropping(undefined)}
        onDone={image => { setCropping(undefined); setPendingPhoto({ image, url: URL.createObjectURL(image) }); setAvatar(PENDING_PHOTO); }} />}
      <input value={name} maxLength={20} placeholder="이름" aria-label="프로필 이름" onChange={event => setName(event.target.value)} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="profile-create-actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>취소</Button>
        <Button type="submit" variant="primary" disabled={!name.trim() || busy}>저장</Button>
      </div>
    </form>
  );
}

export function ProfilesPage() {
  const profile = useProfiles().data?.find(item => item.id === currentProfileId());
  const navigate = useNavigate();
  const close = () => {
    if (window.history.state?.idx > 0) navigate(-1);
    else navigate("/me", { replace: true });
  };
  return (
    <div className="profiles">
      <div className="profiles-logo"><Logo /></div>
      <h1>프로필 편집</h1>
      {profile && <ProfileEditor key={profile.id} profile={profile} close={close} />}
    </div>
  );
}
