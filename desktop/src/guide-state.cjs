const fs = require('node:fs');
const path = require('node:path');

/**
 * 引导内容有变化时把 GUIDE_REVISION 加一，看过的用户会再看一次。
 * 没看过当前引导的用户（全新安装，或从旧版本升级）启动时都会看到一次。
 */
const GUIDE_REVISION = 1;

function createGuideState(dataDir) {
  const file = path.join(dataDir, 'desktop-guide.json');
  const read = () => {
    try {
      const revision = JSON.parse(fs.readFileSync(file, 'utf8')).revision;
      return Number.isInteger(revision) ? revision : null;
    } catch { return null; }
  };
  return {
    shouldShow() {
      const seen = read();
      return seen === null || seen < GUIDE_REVISION;
    },
    markShown() {
      fs.mkdirSync(dataDir, { recursive: true });
      const temporary = `${file}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify({ revision: GUIDE_REVISION }), 'utf8');
      fs.renameSync(temporary, file);
    },
  };
}

module.exports = { createGuideState, GUIDE_REVISION };
