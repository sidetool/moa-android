import type { MediaType } from "@moa/shared";

type Device = NonNullable<Window["MoaDevice"]>;
type DeviceFolder = { token: string; name: string; count: number; metadataCount?: number; bytes: number | null };

export function mediaFolderPath(path: string) {
  const parts = path.split("/").filter(Boolean);
  const root = parts.indexOf("media");
  const relative = root < 0 ? parts.slice(-1) : parts.slice(root + 1);
  return ["앱 저장공간", ...relative].join(" / ");
}

/** The native picker only inspects the folder. Its opaque token stays in this open sheet. */
export function pickMediaFolder(device: Device, signal: AbortSignal): Promise<DeviceFolder | null> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => {
      window.removeEventListener("moa:media-folder", receive);
      reject(signal.reason);
    };
    const receive = (event: Event) => {
      signal.removeEventListener("abort", cancel);
      const folder = (event as CustomEvent<DeviceFolder | { error: string } | null>).detail;
      if (!folder || typeof folder !== "object" || Object.keys(folder).length === 0) return resolve(null);
      if ("error" in folder) return reject(new Error(folder.error || "폴더를 열지 못했어요."));
      if (typeof folder.token !== "string" || !folder.token || typeof folder.name !== "string" || !folder.name.trim() ||
          !Number.isSafeInteger(folder.count) || folder.count < 0 ||
          (folder.metadataCount !== undefined && (!Number.isSafeInteger(folder.metadataCount) || folder.metadataCount < 0 || folder.metadataCount > folder.count)) ||
          (folder.bytes !== null && (!Number.isSafeInteger(folder.bytes) || folder.bytes < 0))) {
        return reject(new Error("폴더 정보를 읽지 못했어요. 다시 선택해 주세요."));
      }
      if (!folder.count || folder.metadataCount === folder.count) return reject(new Error("이 폴더에는 가져올 영상이 없어요."));
      resolve(folder);
    };
    signal.addEventListener("abort", cancel, { once: true });
    window.addEventListener("moa:media-folder", receive, { once: true });
    try { device.postMessage("pickMediaFolder"); }
    catch {
      signal.removeEventListener("abort", cancel);
      window.removeEventListener("moa:media-folder", receive);
      reject(new Error("폴더 선택을 시작하지 못했어요."));
    }
  });
}

export function importMediaFolder(device: Device, folder: DeviceFolder, type: MediaType, label: string) {
  device.postMessage(JSON.stringify({ action: "importFolder", token: folder.token, type, label: label.trim() }));
}
