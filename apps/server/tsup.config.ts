import { defineConfig } from 'tsup';

// Self-contained files: the container image carries no node_modules.
export default defineConfig({
  entry: {
    server: 'src/index.ts',
    cli: 'src/cli.ts',
    migrate: '../../packages/database/src/migrate-cli.ts',
  },
  format: 'cjs',
  target: 'node22',
  platform: 'node',
  noExternal: [/.*/],
  // Optional native bindings that pg only loads when asked to.
  external: ['pg-native'],
  clean: true,
});
