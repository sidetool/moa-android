/** The profile this tab acts as. Kept apart from the API client so small modules can read it. */
export const PROFILE_KEY = "moa.profile";

// A WebView can still read its in-app database if DOM storage is temporarily unavailable.
let volatileProfile: string | null | undefined;
export function currentProfileId(): string | null {
  if (volatileProfile !== undefined) return volatileProfile;
  try { return localStorage.getItem(PROFILE_KEY); } catch { return null; }
}

export function setCurrentProfileId(id: string | null) {
  try {
    if (id) localStorage.setItem(PROFILE_KEY, id);
    else localStorage.removeItem(PROFILE_KEY);
    volatileProfile = undefined;
  } catch { volatileProfile = id; }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PROFILE_CHANGED));
}
/** Same-tab profile switches; other tabs see the storage event for `moa.profile`. */
export const PROFILE_CHANGED = "moa:profile-changed";
