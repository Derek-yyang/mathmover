import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { createMcpServer } from './mcp-server.ts';
import type { ToolsLike } from './tools-http.ts';

const path = z.literal('construction.ggb.txt');
const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });

/** Scope every command to the host-selected courseware. No model-supplied OS paths. */
export async function openEmbeddedTools(rootDir: string, tools: ToolsLike) {
  const state = { pending: false, applied: false, failed: false };
  const server = createMcpServer({
    getState: options => tools.getState(options),
    readConstruction: () => tools.readConstruction(),
    writeConstruction: commands => tools.writeConstruction(commands),
    ping: () => tools.ping(),
    async apply(commands, options) {
      state.failed = true;
      const result = await tools.apply(commands, options);
      state.applied = true;
      state.pending = false;
      state.failed = !!result.unconfirmed || result.failedFirstPass.length > 0 || !result.state.objects.length;
      return result;
    },
    async reset() {
      await tools.reset();
      state.applied = true;
      state.pending = state.failed = false;
    },
  }, { name: 'mathmover', version: '1.0' }, { rootDir });

  const read = async () => (await tools.readConstruction()).join('\n');
  async function write(content: string) {
    const commands = content.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    if (!commands.length) throw new Error('工作稿为空。清空画板请使用 ggb_reset。');
    if (content.length > 500_000 || commands.length > 5000 || commands.some(line => line.length > 16000)) {
      throw new Error('工作稿过长，请减少指令。');
    }
    if (!await tools.writeConstruction(commands)) throw new Error('工作稿保存失败。');
    state.pending = true;
    return text(`工作稿已保存，共 ${commands.length} 行。请调用 mathmover_ggb_apply 应用。`);
  }
  server.registerTool('read', { description: '读取当前课件完整的 GeoGebra 工作稿。', inputSchema: { path } },
    async () => text(await read() || '工作稿为空'));
  server.registerTool('write', { description: '写入完整工作稿，每行一条指令。', inputSchema: { path, content: z.string() } },
    ({ content }) => write(content));
  server.registerTool('edit', { description: '精确替换唯一匹配的工作稿文本。', inputSchema: { path, oldString: z.string().min(1), newString: z.string() } },
    async ({ oldString, newString }) => {
      const draft = await read();
      if (!draft.includes(oldString) || draft.indexOf(oldString) !== draft.lastIndexOf(oldString)) {
        throw new Error('找不到唯一匹配的原文。请先读取最新工作稿。');
      }
      return write(draft.replace(oldString, () => newString));
    });

  const client = new Client({ name: 'mathmover-embedded', version: '1.0' });
  const close = async () => { await Promise.allSettled([client.close(), server.close()]); };
  try {
    const [local, remote] = InMemoryTransport.createLinkedPair();
    await server.connect(remote);
    await client.connect(local);
    const { tools: definitions } = await client.listTools();
    return { client, definitions, state, close };
  } catch (error) {
    await close();
    throw error;
  }
}
