const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGuideState, GUIDE_REVISION } = require('../src/guide-state.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mathmover-guide-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a guide that was never shown displays once', t => {
  const dir = fixture(t);
  assert.equal(createGuideState(dir).shouldShow(), true);
  createGuideState(dir).markShown();
  assert.equal(createGuideState(dir).shouldShow(), false);
});

test('an upgraded installation with a configured model displays the guide once too', t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, '.desktop-onboarded'), new Date().toISOString());
  fs.writeFileSync(path.join(dir, 'byok.json'), JSON.stringify({
    apiFormat: 'openai-chat', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', apiKey: 'stored-key', reasoningLevels: '',
  }));
  assert.equal(createGuideState(dir).shouldShow(), true);
  createGuideState(dir).markShown();
  assert.equal(createGuideState(dir).shouldShow(), false);
});

test('corrupt state recovers and an older revision displays again', t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'desktop-guide.json'), '{');
  assert.equal(createGuideState(dir).shouldShow(), true);
  createGuideState(dir).markShown();
  fs.writeFileSync(path.join(dir, 'desktop-guide.json'), JSON.stringify({ revision: GUIDE_REVISION - 1 }));
  assert.equal(createGuideState(dir).shouldShow(), true);
});
