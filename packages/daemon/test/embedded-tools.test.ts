import { describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { openEmbeddedTools } from '../src/embedded-tools.ts';
import { buildBoardState, DEFAULT_TOOLS_CONFIG } from '../src/tools.ts';
import type { ToolsLike } from '../src/tools-http.ts';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const path = 'construction.ggb.txt';
function setup() {
  let commands = ['P=Point(g)', 'Q=(1,0)'];
  const getState = async () => buildBoardState({
    commands, names: ['P', 'Q'], objects: {
      P: { type: 'point', independent: false, movable: true, value: '(1,1)' },
      Q: { type: 'point', independent: true, movable: false, value: '(1,0)' },
    }, sliders: [], png: null, pngSource: 'none', generation: 1,
  }, DEFAULT_TOOLS_CONFIG);
  const tools: ToolsLike = {
    getState, ping: () => true,
    readConstruction: async () => commands,
    writeConstruction: vi.fn(async lines => { commands = lines; return 'host-only-path'; }),
    reset: async () => { commands = []; },
    apply: async () => ({ state: await getState(), durationMs: 1, applied: commands, failedFirstPass: [],
      diff: { summary: '完成', unchangedCount: 0, entries: [] } }),
  };
  return tools;
}

describe('embedded Pi tool scope', () => {
  it('keeps one draft per channel, rejects other paths and ambiguous edits', async () => {
    const a = setup(), b = setup();
    const left = await openEmbeddedTools(root, a), right = await openEmbeddedTools(root, b);
    try {
      expect(left.definitions).toHaveLength(8);
      const call = (name: string, args: object) => left.client.callTool({ name, arguments: { path, ...args } });
      for (const bad of ['../construction.ggb.txt', 'other', '/tmp/draft', 'C:\\other.txt']) {
        expect((await call('write', { path: bad, content: 'B=(0,0)' })).isError).toBe(true);
      }
      expect((await call('edit', { oldString: '=', newString: ' ' })).isError).toBe(true);
      expect(a.writeConstruction).not.toHaveBeenCalled();
      const save = await call('edit', { oldString: 'Q=(1,0)', newString: 'Q=(3,4)' });
      expect(JSON.stringify(save)).not.toContain('host-only-path');
      expect(left.state.pending).toBe(true);
      expect(right.state.pending).toBe(false);
      expect(await b.readConstruction()).toContain('Q=(1,0)');
      expect(await a.readConstruction()).toContain('Q=(3,4)');
      expect((await left.client.callTool({ name: 'ggb_apply', arguments: { png: false } })).isError).toBe(false);
      expect(left.state).toEqual({ applied: true, pending: false, failed: false });
    } finally { await Promise.all([left.close(), right.close()]); }
  });
  it('reports actual point mobility rather than inferring it from independence', async () => {
    const { client, close } = await openEmbeddedTools(root, setup());
    try {
      const result = await client.callTool({ name: 'ggb_get_state', arguments: { png: false } });
      const body = JSON.stringify(result.content);
      expect(body).toContain('P: point = (1,1)  [可直接拖动]');
      expect(body).toContain('Q: point = (1,0)  [不可直接拖动]');
    } finally { await close(); }
  });
  it('keeps an unconfirmed tool result out of completed deliveries', async () => {
    const tools = setup();
    const apply = tools.apply;
    tools.apply = async () => ({ ...await apply(), unconfirmed: true });
    const { client, state, close } = await openEmbeddedTools(root, tools);
    try {
      await client.callTool({ name: 'ggb_apply', arguments: { png: false } });
      expect(state.failed).toBe(true);
    } finally { await close(); }
  });
});
