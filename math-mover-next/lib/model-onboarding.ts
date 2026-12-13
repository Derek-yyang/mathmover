import { desktopBridge } from './desktop-bridge';
import type { ApiFormat } from './byok-config';

export const OPEN_MODEL_SETUP_EVENT = 'mathmover_open_model_setup';
export const FIRST_DRAWING_PROMPT = '画出 y = a x²，并创建一个名为 a 的可见滑块（初始值 1，范围 -3 到 3），让我拖动它改变抛物线的开口。';

export function openModelSetup(welcome = false) {
  if (desktopBridge()) window.dispatchEvent(new CustomEvent(OPEN_MODEL_SETUP_EVENT, { detail: { welcome } }));
}

type Provider = {
  id: string;
  label: string;
  baseUrl: string;
  apiFormat: ApiFormat;
  keyUrl: string;
  video?: { src: string; captions?: string };
};

export const ONBOARDING_PROVIDERS: readonly Provider[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    apiFormat: 'openai-chat',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
];
