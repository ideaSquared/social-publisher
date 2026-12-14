import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // Secrets the deployed app gets from `wrangler secret put`.
        bindings: { SETUP_TOKEN: 'test-setup-token-0123456789abcdef', MOCK_PUBLISHING: 'true' },
      },
    }),
  ],
  test: { include: ['test/**/*.test.ts', 'src/**/*.test.ts'] },
});
