import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Next bundles ws with optional native accelerators stubbed as empty modules.
  // Keep the portable JavaScript frame implementation in serverless functions.
  env: {
    WS_NO_BUFFER_UTIL: '1',
    WS_NO_UTF_8_VALIDATE: '1',
  },
  output: 'standalone',
  outputFileTracingRoot: path.resolve(__dirname, '../..'),
  outputFileTracingExcludes: {
    // CLI lookup is only for local development. A raw v2 executable alone exceeds 250 MB.
    '/*': ['./node_modules/@opencode/**/*', '../node_modules/@opencode/**/*', '../../node_modules/@opencode/**/*'],
    '/api/run': ['./.next/**/*', './.next-desktop/**/*', './site/**/*', './public/**/*',
      './online/public/**/*', './online/.next/cache/**/*', './online/.next/standalone/**/*',
      './online/.next/static/**/*', './online/.next/lock', './online/.next/trace'],
  },
  outputFileTracingIncludes: {
    '/api/run': [
      './runtime/mcp.cjs',
      './runtime/ggb_commands.json',
      './runtime/opencode.bin.gz',
      './runtime/opencode-binary.json',
      './runtime/skills/**/*',
      './node_modules/ws/**/*',
      '../node_modules/ws/**/*',
      '../../node_modules/ws/**/*',
    ],
  },
  async redirects() { return [{ source: '/', destination: '/dashboard', permanent: false }]; },
};
export default nextConfig;
