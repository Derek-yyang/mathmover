import { expect, it, vi } from 'vitest';
import { nativeFetch } from '../src/native-fetch';

const native = vi.hoisted(() => ({
  listeners: new Map<string, (event: object) => void>(),
  cancelStream: vi.fn(async () => {}),
  startStream: vi.fn(async () => ({ id: 'test' })),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock('capacitor-stream-http', () => ({
  StreamHttp: {
    ...native,
    addListener: async (name: string, listener: (event: object) => void) => native.listeners.set(name, listener),
  },
}));

it('aborts the native request while waiting for headers and ignores late events', async () => {
  const controller = new AbortController();
  const response = nativeFetch(new Request('https://example.com'), { signal: controller.signal });
  await vi.waitFor(() => expect(native.startStream).toHaveBeenCalled());
  controller.abort();
  await expect(response).rejects.toMatchObject({ name: 'AbortError' });
  expect(native.cancelStream).toHaveBeenCalledWith({ id: 'test' });
  native.listeners.get('chunk')!({ id: 'test', chunk: 'late' });
});

it('stops an open stream and rejects the reader on abort', async () => {
  native.startStream.mockClear();
  const controller = new AbortController();
  const response = nativeFetch('https://example.com', { signal: controller.signal });
  await vi.waitFor(() => expect(native.startStream).toHaveBeenCalled());
  native.listeners.get('response')!({ id: 'test', status: 200 });
  const reader = (await response).body!.getReader();
  native.listeners.get('chunk')!({ id: 'test', chunk: 'ok' });
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('ok');
  controller.abort();
  await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' });
  native.listeners.get('end')!({ id: 'test' });
});
