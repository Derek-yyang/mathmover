import { Capacitor } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';

const KEY = 'apiKey';
const SCOPED_KEY_PREFIX = 'mathmover-key-v1:';

/**
 * 原生端用系统安全存储（Android Keystore）；Web 开发时只放 sessionStorage，
 * 避免把 Key 明文写进 localStorage。
 */
export async function loadApiKey(baseURL: string): Promise<string> {
  try {
    const value = Capacitor.isNativePlatform()
      ? (await SecureStoragePlugin.get({ key: KEY })).value
      : sessionStorage.getItem(KEY);
    if (!value?.startsWith(SCOPED_KEY_PREFIX)) return value ?? ''; // Legacy unscoped key.
    const saved = JSON.parse(value.slice(SCOPED_KEY_PREFIX.length));
    return saved.origin === new URL(baseURL).origin && typeof saved.key === 'string' ? saved.key : '';
  } catch {
    return '';
  }
}

export async function saveApiKey(key: string, baseURL: string): Promise<void> {
  const value = key ? SCOPED_KEY_PREFIX + JSON.stringify({ origin: new URL(baseURL).origin, key }) : '';
  if (!Capacitor.isNativePlatform()) {
    if (value) sessionStorage.setItem(KEY, value);
    else sessionStorage.removeItem(KEY);
    return;
  }
  if (!value) {
    try {
      await SecureStoragePlugin.remove({ key: KEY });
    } catch {
      // 没有旧 Key 时忽略。
    }
    return;
  }
  await SecureStoragePlugin.set({ key: KEY, value });
}
