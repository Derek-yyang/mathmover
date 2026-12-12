import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import runtime from '../math-mover-next/geogebra-runtime.json';

const root = path.dirname(fileURLToPath(import.meta.url));
const nextRoot = path.resolve(root, '../math-mover-next').replace(/\\/g, '/');

export default defineConfig({
  publicDir: path.join(nextRoot, 'public'),
  plugins: [react(), tailwindcss(), {
    name: 'ggb-vendor',
    apply: 'build',
    async writeBundle({ dir }) {
      if (!dir) throw new Error('缺少移动端构建目录');
      const vendor = path.join('vendor', 'geogebra', runtime.version);
      await fs.promises.cp(path.join(nextRoot, 'public', vendor), path.join(dir, vendor), { recursive: true });
    },
  }],
  resolve: {
    // ggb-canvas/ggb-bridge 仍然复用桌面的 GeoGebra 运行库与桥接层。
    alias: [
      { find: /^@\/lib\//, replacement: `${nextRoot}/lib/` },
      { find: /^@\/components\//, replacement: `${nextRoot}/components/` },
    ],
  },
  build: {
    outDir: 'www',
    // 仅复制当前版本，跳过官网题图和运行库备份。
    copyPublicDir: false,
    emptyOutDir: false,
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
  },
  server: {
    host: true,
  },
});
