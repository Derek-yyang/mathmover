import { spawn } from 'node:child_process';

function waitForExit(app, timeoutMs) {
  if (app.exitCode !== null || app.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    app.once('exit', () => { clearTimeout(timer); resolve(true); });
  });
}

function forceKillTree(app) {
  if (!app.pid || app.exitCode !== null || app.signalCode !== null) return Promise.resolve();
  if (process.platform !== 'win32') {
    try { app.kill('SIGKILL'); } catch { /* The process may have exited between checks. */ }
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const killer = spawn('taskkill', ['/pid', String(app.pid), '/T', '/F'], { windowsHide: true });
    killer.once('error', () => resolve());
    killer.once('close', () => resolve());
  });
}

/** 先断开 CDP，再关闭应用；强制清理成功时不把退出阶段误报为功能失败。 */
export async function closeTestApp(browser, app) {
  await Promise.race([
    browser?.close().catch(() => {}),
    new Promise(resolve => { const timer = setTimeout(resolve, 3000); timer.unref(); }),
  ]);

  let forced = false;
  if (app.exitCode === null && app.signalCode === null) {
    if (process.platform === 'win32') await forceKillTree(app);
    else {
      try { app.kill('SIGTERM'); } catch { /* The process may have exited between checks. */ }
    }
    if (!await waitForExit(app, 10_000)) {
      forced = true;
      await forceKillTree(app);
      if (!await waitForExit(app, 5_000)) throw new Error('测试应用在强制清理后仍未退出');
    }
  }

  app.stdout?.destroy();
  app.stderr?.destroy();
  console.log(forced ? 'PASS: 测试应用已退出（强制清理）' : 'PASS: 测试应用已退出');
}
