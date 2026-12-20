export function openSourceBrowserProxy(scope: { outboundProxy?: string }, signal: AbortSignal): Promise<{
  proxy: { server: string; username: string; password: string; bypass: string };
  readonly failure?: string;
  readonly connected: boolean;
  close(): void;
}>;
