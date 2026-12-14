import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // Secrets the deployed app gets from `wrangler secret put`.
        bindings: {
          SETUP_TOKEN: 'test-setup-token-0123456789abcdef',
          MOCK_PUBLISHING: 'true',
          PUBLIC_ORIGIN: 'https://social.example.test',
          META_APP_SECRET: 'test-meta-app-secret-not-real',
        },
      },
    }),
  ],
  test: { include: ['test/**/*.test.ts', 'src/**/*.test.ts'] },
});
