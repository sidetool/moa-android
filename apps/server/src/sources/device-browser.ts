import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { openSourceBrowserProxy } from './extensions/vendor/browser-gate.mjs';

// The parent owns stdin/stdout. A page never sees these pipes or a native API.
// One request at a time because the browser process has a single proxy override.
let active: { id: string; done: (value: Buffer) => void } | undefined;
let listening = false;
let tail = Promise.resolve();
let waiting = 0;

export async function evaluateInWebView(body: Buffer, proxy: string | undefined, signal: AbortSignal) {
  if (!listening) {
    listening = true;
    createInterface({ input: process.stdin, terminal: false }).on('line', line => {
      if (active && line.startsWith(active.id + ' ') && line.length < 6 * 1024 * 1024)
        active.done(Buffer.from(line.slice(active.id.length + 1), 'base64'));
    });
  }
  if (waiting >= 5) throw new Error('source_rate_limited');
  waiting++;
  const queued = tail.then(async () => {
    signal.throwIfAborted();
    const gate = await openSourceBrowserProxy({ outboundProxy: proxy }, signal);
    try {
      const id = randomUUID();
      const result = await new Promise<Buffer>((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        signal.throwIfAborted();
        signal.addEventListener('abort', cancel, { once: true });
        active = { id, done: data => { signal.removeEventListener('abort', cancel); resolve(data); } };
        const payload = JSON.stringify({ ...JSON.parse(body.toString()), proxy: gate.proxy });
        process.stdout.write('MOA_WEB ' + id + ' ' + Buffer.from(payload).toString('base64') + '\n');
      });
      if (gate.failure && gate.failure !== 'source_connection_failed') throw new Error(gate.failure);
      // A WebView provider must honor the override even for a disposable profile.
      if (!gate.connected && !Object.hasOwn(JSON.parse(result.toString()), 'error'))
        throw new Error('source_browser_unavailable');
      return result;
    } finally {
      active = undefined;
      gate.close();
    }
  });
  tail = queued.then(() => {}, () => {}).finally(() => { waiting--; });
  return queued;
}
