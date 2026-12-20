type FolderResult = { files: Array<{ name: string; content: string }> } | { error: string };

/** Android's document tree picker returns UTF-8 files with paths relative to the selected folder.
 * Keep the normal package checks, preview and explicit install action in WebsitePlugins. */
export function pickPluginFolder(device: NonNullable<Window["MoaDevice"]>, signal: AbortSignal) {
  return new Promise<Array<{ file: File; name: string }>>((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => reject(signal.reason);
    const receive = (event: Event) => {
      signal.removeEventListener("abort", cancel);
      try {
        const result = (event as CustomEvent<FolderResult>).detail;
        if (result && "error" in result) throw new Error(result.error || "폴더를 열지 못했어요.");
        if (!Array.isArray(result?.files) || result.files.length > 256) throw new Error("플러그인 폴더에는 파일을 256개까지 넣을 수 있어요.");
        resolve(result.files.map(({ name, content }) => {
          if (typeof name !== "string" || typeof content !== "string" || /[\\\0]/.test(name) ||
              name.split("/").some(part => !part || part === "." || part === "..")) {
            throw new Error("플러그인 파일의 이름과 내용을 확인해 주세요.");
          }
          return { name, file: new File([content], name.split("/").at(-1)!) };
        }));
      } catch (error) { reject(error); }
    };
    signal.addEventListener("abort", cancel, { once: true });
    window.addEventListener("moa:plugin-folder", receive, { once: true, signal });
    try { device.postMessage("pluginFolder"); }
    catch (error) {
      signal.removeEventListener("abort", cancel);
      window.removeEventListener("moa:plugin-folder", receive);
      reject(error);
    }
  });
}
