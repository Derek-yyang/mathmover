/**
 * 桌面壳的 Agent 多轮冒烟：全新数据目录，首次启动先关掉配置引导，再从设置界面保存 BYOK 配置，
 * 在打包版界面里连发两轮，验证：
 *   1. 内置 Pi 通过绘图工具把线段画到 GeoGebra 上；
 *   2. 第二轮延续第一轮对话，读取原稿并追加随端点移动的中点。
 *
 * 跑法（仓库根目录）：node desktop/scripts/verify-agent.mjs [exePath]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { closeTestApp } from './smoke-cleanup.mjs';

const exe = path.resolve(process.argv[2] || 'desktop/release/win-unpacked/MathMover.exe');
const MODEL = 'mock-model';
const API_KEY = 'mm-mock-key';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const seen = [];
const draft = 'construction.ggb.txt';
const segment = 's=Segment(A,B)';
const steps = [
  ['write', { path: draft, content: `MODE: 2D\nA=(0,0)\nB=(4,0)\n${segment}` }],
  ['mathmover_ggb_apply', { png: false }],
  'MOCK-FIRST',
  ['read', { path: draft }],
  ['edit', { path: draft, oldString: segment, newString: `${segment}\nM=Midpoint(A,B)` }],
  ['mathmover_ggb_apply', { png: false }],
  'MOCK-SECOND',
];
let stepIndex = 0;

// ── mock 端点 ─────────────────────────────────────────────────────
const sse = (chunks) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
const mock = http.createServer((req, res) => {
  req.setEncoding('utf8');
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    let parsed = null;
    try { parsed = JSON.parse(body); } catch { /* 忽略 */ }
    console.log(`[mock] ${req.method} ${req.url} ${body.length}B`);
    seen.push({ url: req.url, auth: req.headers.authorization ?? null, body: parsed });
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model' }] }));
      return;
    }
    const step = steps[stepIndex++];
    if (!step || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unexpected request in desktop smoke test' } }));
      return;
    }
    const call = Array.isArray(step);
    const delta = call ? { role: 'assistant', tool_calls: [{
      type: 'function', index: 0, id: `tc${stepIndex}`,
      function: { name: step[0], arguments: JSON.stringify(step[1]) },
    }] } : { role: 'assistant', content: step };
    const chunk = { id: `c${stepIndex}`, object: 'chat.completion.chunk', created: 1, model: MODEL };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(sse([
      { ...chunk, choices: [{ index: 0, delta, finish_reason: null }] },
      { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] },
    ]));
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const mockPort = mock.address().port;

// ── 临时数据目录 + BYOK 配置 ──────────────────────────────────────
const tempData = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-agent-'));
const dataDir = path.join(tempData, 'MathMover');
fs.mkdirSync(dataDir, { recursive: true });

const tempRoaming = path.join(tempData, 'Roaming');
fs.mkdirSync(tempRoaming, { recursive: true });
const env = { ...process.env, LOCALAPPDATA: tempData, APPDATA: tempRoaming, MATHMOVER_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
function getJson(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 1500 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(body ? JSON.parse(body) : null));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

const debugPort = await freePort();
const app = spawn(exe, [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(tempData, 'profile')}`], { cwd: path.dirname(exe), env, stdio: ['ignore', 'pipe', 'pipe'] });
const appLog = [];
app.stdout.on('data', (c) => appLog.push(String(c)));
app.stderr.on('data', (c) => appLog.push(String(c)));

let browser;
let page;
try {
  let version = null;
  for (let i = 0; i < 120 && !version; i++) {
    version = await getJson(`http://127.0.0.1:${debugPort}/json/version`);
    if (!version) await sleep(250);
  }
  if (!version) throw new Error('DevTools 端点没有起来\n' + appLog.join(''));

  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  page = null;
  for (let i = 0; i < 480 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('/dashboard')) ?? null;
    if (!page) await sleep(250);
  }
  if (!page) throw new Error('没有找到 /dashboard 窗口\n' + appLog.join(''));

  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

  await page.waitForFunction(() => !!window.ggbApplet?.getXML, null, { timeout: 120_000 });
  // 全新安装首次启动会弹出配置引导：先「稍后配置」，再从设置里保存模型配置。
  const welcome = page.getByRole('dialog', { name: '初始配置与基本使用', exact: true });
  await welcome.waitFor({ timeout: 60_000 });
  await welcome.getByRole('button', { name: '稍后配置', exact: true }).click();
  await welcome.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '设置', exact: true }).click();
  // 必须从未配置状态开始，且保存后不刷新页面：预写配置/重载会掩盖首次保存的状态同步问题。
  const settings = page.locator('[data-slot="settings-dialog"]');
  await settings.waitFor({ timeout: 60_000 });
  // 桌面端首次启动默认选中内置 Agent，不需要再点「使用」。检测完成且未配置时，
  // 输入区的提示是「请先连接一个可用模型」，等它出现再填表。
  await page.waitForFunction(() => document.body.textContent.includes('请先连接一个可用模型'), null, { timeout: 40_000 });
  await settings.getByLabel('API 端点', { exact: true }).fill(`http://127.0.0.1:${mockPort}/v1`);
  // The key stays read-only until focused to prevent browser autofill from editing it.
  await settings.getByLabel('API 密钥', { exact: true }).click();
  await settings.getByLabel(/API 密钥/).fill(API_KEY);
  await settings.getByLabel('模型', { exact: true }).fill(MODEL);
  await settings.getByRole('button', { name: '保存', exact: true }).click();
  await settings.getByText('已保存', { exact: true }).waitFor();
  await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
  await settings.waitFor({ state: 'hidden' });
  console.log('✓ 首次启动通过设置保存配置，返回工作台；全程未刷新页面');
  await page.waitForFunction(() => typeof window.__mmGgb?.apply === 'function', null, { timeout: 60_000 });
  const composer = page.locator('[aria-label="题目描述"]');
  const send = page.locator('[aria-label="发送消息"]');
  await composer.waitFor({ timeout: 60_000 });

  async function turn(text, expected) {
    await composer.fill(text);
    // 空输入时 Send 本来就是禁用的——先填字，再等它可用（sendBlock 会体现在 title 上）
    try {
      await page.waitForFunction(() => {
        const button = document.querySelector('[aria-label="发送消息"]');
        return button && !button.disabled;
      }, null, { timeout: 40_000 });
    } catch (e) {
      const why = await page.evaluate(() => document.querySelector('[aria-label="发送消息"]')?.getAttribute('title'));
      throw new Error(`发送按钮一直不可用（title=${why}）`);
    }
    await send.click();
    await page.locator('[data-role="assistant"]').filter({ hasText: expected }).waitFor({ timeout: 90_000 });
    await page.waitForFunction(() => !document.querySelector('[data-agent-execution="running"]'), null, { timeout: 30_000 });
  }

  try {
    await turn('第一句话：请连接 A=(0,0) 和 B=(4,0)。', 'MOCK-FIRST');
    const drawn = await page.evaluate(() => {
      const api = window.ggbApplet;
      return api.getAllObjectNames().includes('s') && api.getValue('s') === 4 && !api.getAllObjectNames().includes('M');
    });
    if (!drawn) throw new Error('第一轮未生成长度为 4 的线段 s');
    const firstBoard = await page.evaluate(async () => (await window.__mmGgb.getState()).objects);
    if (firstBoard.B?.movable !== true) throw new Error('画板未报告自由端点的可拖动性');
    await turn('第二句话：保留线段，追加中点 M。', 'MOCK-SECOND');
    const linked = await page.evaluate(() => {
      const api = window.ggbApplet;
      if (!api.getAllObjectNames().includes('M') || api.getXcoord('M') !== 2 || api.getYcoord('M') !== 0) return false;
      try {
        api.setCoords('B', 6, 8);
        return api.getXcoord('M') === 3 && api.getYcoord('M') === 4 && api.getValue('s') === 10;
      } finally { api.setCoords('B', 4, 0); }
    });
    if (!linked) throw new Error('第二轮的中点 M 未随线段端点移动');
    const secondBoard = await page.evaluate(async () => (await window.__mmGgb.getState()).objects);
    if (secondBoard.M?.movable !== false) throw new Error('中点被错误标记为可直接拖动');
    // 等生成完成、课件落盘再退出，否则网页的未保存保护会取消 macOS 的 app.quit。
    await page.waitForFunction(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })), null, { timeout: 30_000 });
  } catch (e) {
    console.log('turn 失败，当前界面：\n' + (await page.evaluate(() => document.body.innerText)).slice(0, 1200));
    console.log('页面错误：' + (errors.join(' | ') || '(无)'));
    console.log('mock 收到：' + JSON.stringify(seen.map((s) => s.url)));
    await page.screenshot({ path: path.join(tempData, 'failure.png') }).catch(() => {});
    throw e;
  }

  const chatHits = seen.filter((s) => s.url?.includes('/chat/completions'));
  const secondText = JSON.stringify(chatHits[3]?.body?.messages ?? []);
  const toolNames = chatHits[0]?.body?.tools?.map(t => t.function?.name) ?? [];
  const readResult = chatHits[4]?.body?.messages?.findLast(m => m.role === 'tool');
  const checks = [
    ['两轮工具调用与最终回复按脚本完成，没有额外模型请求', chatHits.length === steps.length],
    ['向模型声明了所用的绘图与草稿工具', steps.every(s => !Array.isArray(s) || toolNames.includes(s[0]))],
    ['所有请求使用所选模型', chatHits.every((s) => s.body?.model === MODEL)],
    ['密钥以 Bearer 发出', chatHits.every((s) => s.auth === `Bearer ${API_KEY}`)],
    ['第二轮带上了第一轮用户消息', secondText.includes('第一句话')],
    ['第二轮带上了第一轮助手回复', secondText.includes('MOCK-FIRST')],
    ['第二轮读取了第一轮的课件指令', JSON.stringify(readResult?.content ?? '').includes(segment)],
    ['模型消息没有携带密钥', chatHits.every(s => !JSON.stringify(s.body).includes(API_KEY))],
    ['界面没有脚本错误', errors.length === 0],
  ];
  let failed = 0;
  for (const [label, ok] of checks) { console.log(`${ok ? '✓' : '✗'} ${label}`); if (!ok) failed++; }
  if (errors.length) console.log('error: ' + errors.join(' | '));
  if (failed) {
    console.log('mock 收到：' + JSON.stringify(seen.map((s) => s.url)));
    throw new Error(`${failed} 项检查未过`);
  }
  console.log(`PASS: 打包版 Pi 两轮对话完成线段绘制、中点追加与联动验证（mock 收到 ${chatHits.length} 次）`);
  console.log(`  临时数据目录：${tempData}`);
} finally {
  console.log('[verify-agent] 关闭浏览器连接与测试应用');
  // HTTP keep-alive 连接不能阻止本地 mock 服务退出。
  mock.closeAllConnections();
  mock.close();
  await closeTestApp(browser, app);
}
