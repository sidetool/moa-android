/** WebView releases may support AbortController without either static AbortSignal helper. */
export function timedSignal(ms: number, parent?: AbortSignal): AbortSignal {
  if (parent?.aborted) return parent;
  if (typeof AbortSignal.timeout === "function" && (!parent || typeof AbortSignal.any === "function")) {
    const timeout = AbortSignal.timeout(ms);
    return parent ? AbortSignal.any([parent, timeout]) : timeout;
  }

  const controller = new AbortController();
  const cancel = () => {
    clearTimeout(timer);
    controller.abort(parent?.reason);
  };
  const timer = setTimeout(() => {
    parent?.removeEventListener("abort", cancel);
    controller.abort(new DOMException("The operation timed out", "TimeoutError"));
  }, ms);
  parent?.addEventListener("abort", cancel, { once: true });
  return controller.signal;
}
