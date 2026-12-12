import { Capacitor } from '@capacitor/core';
import { StreamHttp } from 'capacitor-stream-http';

type PendingStream = {
  controller: ReadableStreamDefaultController<Uint8Array>;
  resolveResponse: (head: { status: number; headers: Record<string, string> }) => void;
  rejectResponse: (error: unknown) => void;
  cleanup: () => void;
};

const encoder = new TextEncoder();
const pending = new Map<string, PendingStream>();
let listenersReady: Promise<void> | null = null;

function ensureListeners() {
  if (listenersReady) return listenersReady;
  listenersReady = Promise.all([
    StreamHttp.addListener('response', event => {
      pending.get(event.id)?.resolveResponse({
        status: event.status,
        headers: event.headers ?? {},
      });
    }),
    StreamHttp.addListener('chunk', event => {
      const entry = pending.get(event.id);
      if (entry && event.chunk) entry.controller.enqueue(encoder.encode(event.chunk));
    }),
    StreamHttp.addListener('end', event => {
      const entry = pending.get(event.id);
      if (!entry) return;
      entry.controller.close();
      entry.resolveResponse({ status: 200, headers: {} });
      entry.cleanup();
    }),
    StreamHttp.addListener('error', event => {
      const entry = pending.get(event.id);
      if (!entry) return;
      const error = new Error(event.error ?? 'native stream error');
      entry.controller.error(error);
      entry.rejectResponse(error);
      entry.cleanup();
    }),
  ]).then(() => undefined);
  return listenersReady;
}

/**
 * 在 Capacitor 原生容器里用 native HTTP 发请求，绕开 WebView 的 CORS，
 * 并把原生 chunk 事件包装成 ReadableStream 交给 AI SDK 解析 SSE。
 * 浏览器环境下退回标准 fetch。
 */
export async function nativeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!Capacitor.isNativePlatform()) return fetch(input, init);

  const request = new Request(input, init);
  const { signal } = request;
  signal.throwIfAborted();
  await ensureListeners();
  const headers = Object.fromEntries(request.headers.entries());
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text();

  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let resolveResponse!: PendingStream['resolveResponse'];
  let rejectResponse!: PendingStream['rejectResponse'];
  const head = new Promise<{ status: number; headers: Record<string, string> }>((resolve, reject) => {
    resolveResponse = resolve;
    rejectResponse = reject;
  });

  signal.throwIfAborted();
  const { id } = await StreamHttp.startStream({ url: request.url, method: request.method, headers, body });
  const cleanup = () => {
    pending.delete(id);
    signal.removeEventListener('abort', abort);
  };
  const cancel = () => {
    if (!pending.has(id)) return;
    cleanup();
    void StreamHttp.cancelStream({ id }).catch(error => console.warn('[stream] cancel failed', error));
  };
  const abort = () => {
    cancel();
    controller.error(signal.reason);
    rejectResponse(signal.reason);
  };
  const stream = new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    cancel,
  });
  pending.set(id, { controller, resolveResponse, rejectResponse, cleanup });
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();

  try {
    const responseHead = await head;
    signal.throwIfAborted();
    const noBody = request.method === 'HEAD' || [204, 205, 304].includes(responseHead.status);
    if (noBody) cancel();
    return new Response(noBody ? null : stream, {
      status: responseHead.status,
      headers: {
        'content-type': 'text/event-stream',
        ...responseHead.headers,
      },
    });
  } catch (error) {
    cancel();
    controller.error(error);
    throw error;
  }
}
