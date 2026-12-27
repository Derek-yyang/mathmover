import type { RuntimeDefinition } from '@mathmover/agent-runtime';

const TITLE_DIRECTIVE =
  '【这一轮额外做一件事】在正常回答之前，先在正文最前面输出一次标题标记：\n' +
  '<mm-title>标题</mm-title>\n' +
  '规则：2–8 字；**概括用户这条消息要做什么**（不是概括你画成了什么——标题命名的是「请求」，' +
  '多轮微调后也不该变）；用用户的语言；不要引号、不要 markdown、不要结尾标点。' +
  '输出完标记就直接开始正常回答，不要向用户提这件事。';

/** Keep the stable brief first. Native continuations omit it and already own their history. */
export function composeAgentPrompt(input: {
  brief: string; firstTurn: boolean; transcript: string; draftPath?: string; text: string;
}) {
  const parts = [];
  if (input.brief) parts.push(input.brief);
  if (input.firstTurn) parts.push(TITLE_DIRECTIVE);
  if (input.transcript) parts.push(`## 此前的对话（供延续语境，不要复述）\n${input.transcript}`);
  const pathLine = input.draftPath ? `工作稿路径：${input.draftPath}（写构造就写进这个绝对路径，别处写的 daemon 读不到）` : '工作稿路径：construction.ggb.txt';
  const userTurn = input.text || '（只发了题目图片，没写文字——请直接看图理解题意并作图）';
  parts.push(`${pathLine}\n\n用户现在说：\n${userTurn}`);
  return parts.join('\n\n---\n\n');
}

export function agentTimeouts(def: RuntimeDefinition) {
  return {
    inactivityTimeoutMs: Number(process.env.MATHMOVER_AGENT_INACTIVITY_TIMEOUT_MS ?? def.inactivityTimeoutMs ?? 180_000),
    firstOutputTimeoutMs: Number(process.env.MATHMOVER_AGENT_FIRST_OUTPUT_TIMEOUT_MS ?? def.firstOutputTimeoutMs ?? 0),
  };
}
