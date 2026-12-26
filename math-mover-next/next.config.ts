import path from 'node:path';
import type { NextConfig } from "next";

// 桌面构建在 prepare.mjs 里注入（与 layout.tsx 的标题栏开关同一个变量）。
const desktopBuild = process.env.MATHMOVER_DESKTOP === '1';

const nextConfig: NextConfig = {
  // 首页只用于项目宣发，桌面应用里不该出现：直接送到工作台。
  async redirects() {
    if (!desktopBuild) return [];
    return [{ source: '/', destination: '/dashboard', permanent: false }];
  },

  output: 'standalone',
  // Desktop stages a single executable separately. A standalone local server needs its own.
  ...(!desktopBuild ? { outputFileTracingIncludes: {
    '/api/agent': [`./node_modules/@opencode/cli-${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}/bin/*`],
  } } : {}),
  distDir: process.env.MATHMOVER_NEXT_DIST_DIR || '.next',

  // Turbopack 默认只解析项目根内的模块。我们的共享包在仓库根的 packages/ 下
  // （@mathmover/agent-runtime 等，经 file: 依赖软链进来），必须把根提到仓库级，
  // 否则报 "Module not found"。这同时也消除了"多个 lockfile 导致根目录推断"的警告。
  turbopack: {
    root: path.resolve(__dirname, '..'),
  },

  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },
};

export default nextConfig;
