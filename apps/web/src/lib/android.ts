/** Only the trusted top-level WebView gets the device bridge. Browser previews use the web controls. */
declare global {
  interface Window {
    MoaDevice?: { postMessage(message: string): void };
    moaHandleBack?: () => boolean;
  }
}

let readySent = false;
/** A single acknowledgement per document, including React StrictMode's repeated effect. */
export function notifyDeviceReady() {
  if (readySent || !window.MoaDevice) return;
  try {
    window.MoaDevice.postMessage("ready");
    readySent = true;
  } catch { /* A detached bridge must not unmount the app. */ }
}

export const importMedia = () => window.MoaDevice?.postMessage("importMedia");

/** Return false for normal WebView history navigation or leaving the app. */
export function handleDeviceBack(): boolean {
  const dialog = document.activeElement?.closest("dialog[open]") ?? [...document.querySelectorAll("dialog[open]")].at(-1);
  const select = (dialog ?? document).querySelector('[role="combobox"][aria-expanded="true"]');
  const escape = () => new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true });
  if (select) {
    select.dispatchEvent(escape());
    return true;
  }
  if (dialog) {
    // Let the dialog owner honor busy state and restore focus, including confirmations over menus.
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    return true;
  }
  // The player has nested subtitle, source and episode panels with their own close order.
  if (!window.dispatchEvent(new Event("moa:device-back", { cancelable: true }))) return true;
  if (document.querySelector('[aria-modal="true"], [role="menu"]')) {
    document.body.dispatchEvent(escape());
    return true;
  }
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {});
    return true;
  }
  return false;
}

export function installDeviceBridge() {
  // Older WebViews expose AbortController but lack the instance method used by subtitle and import jobs.
  AbortSignal.prototype.throwIfAborted ??= function (this: AbortSignal) {
    if (this.aborted) throw this.reason ?? new DOMException("The operation was aborted", "AbortError");
  };
  const pip = (event: Event) => {
    document.documentElement.toggleAttribute("data-device-pip", (event as CustomEvent).detail === true);
  };
  // Android reports physical pixels. The player can mount after fullscreen
  // starts, and is remounted when the episode changes.
  const bounds = { left: "--safe-left", top: "--safe-top", right: "--safe-right", bottom: "--safe-bottom",
    width: "--device-player-width", height: "--device-player-height" } as const;
  const edges = new Set(["left", "top", "right", "bottom"]);
  const playerInsets = (event: Event) => {
    const { detail } = event as CustomEvent<Record<keyof typeof bounds, number>>;
    const scale = window.devicePixelRatio || 1;
    const style = document.documentElement.style;
    const size = (key: keyof typeof bounds) => Number.isFinite(detail?.[key]) && detail[key] > 0 ? detail[key] : 0;
    // While the fullscreen player is up, Android sends only the cutout and the bars it
    // actually shows. A zero must stay zero: falling back to env() would add the hidden
    // system bars a second time and lift the controls and subtitles off the bottom.
    const active = (Object.keys(bounds) as (keyof typeof bounds)[]).some(key => size(key) > 0);
    for (const [key, name] of Object.entries(bounds)) {
      const value = size(key as keyof typeof bounds);
      if (value || (active && edges.has(key))) style.setProperty(name, `${value / scale}px`);
      else style.removeProperty(name);
    }
  };
  window.moaHandleBack = handleDeviceBack;
  window.addEventListener("moa:pip", pip);
  window.addEventListener("moa:player-insets", playerInsets);
  return () => {
    delete window.moaHandleBack;
    window.removeEventListener("moa:pip", pip);
    window.removeEventListener("moa:player-insets", playerInsets);
    for (const name of Object.values(bounds)) document.documentElement.style.removeProperty(name);
    document.documentElement.removeAttribute("data-device-pip");
  };
}
