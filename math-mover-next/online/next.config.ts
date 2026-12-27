import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  webpack(config, { isServer }) {
    if (isServer) {
      // Pi's Node environment probe imports node:fs/os/path via a computed specifier.
      // Leave import() native here instead of generating an empty webpack context.
      config.module.rules.push({ test: /[\\/]pi-ai[\\/]dist[\\/]env-api-keys\.js$/, parser: { import: false } });
    }
    return config;
  },
  // Next bundles ws with optional native accelerators stubbed as empty modules.
  // Keep the portable JavaScript frame implementation in serverless functions.
  env: {
    WS_NO_BUFFER_UTIL: '1',
    WS_NO_UTF_8_VALIDATE: '1',
  },
  output: 'standalone',
  outputFileTracingRoot: path.resolve(__dirname, '../..'),
  outputFileTracingExcludes: {
    '/api/run': ['./.next/**/*', './.next-desktop/**/*', './site/**/*', './public/**/*',
      './online/public/**/*', './online/.next/cache/**/*', './online/.next/standalone/**/*',
      './online/.next/static/**/*', './online/.next/lock', './online/.next/trace'],
  },
  outputFileTracingIncludes: {
    '/api/run': [
      './runtime/ggb_commands.json',
      './runtime/skills/**/*',
      './node_modules/ws/**/*',
      '../node_modules/ws/**/*',
      '../../node_modules/ws/**/*',
    ],
  },
  async redirects() { return [{ source: '/', destination: '/dashboard', permanent: false }]; },
};
export default nextConfig;
