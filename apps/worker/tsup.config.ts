import { defineConfig } from 'tsup';

// One self-contained file: the container image carries no node_modules.
export default defineConfig({
  entry: { worker: 'src/index.ts' },
  format: 'cjs',
  target: 'node22',
  platform: 'node',
  noExternal: [/.*/],
  // Optional native bindings that pg only loads when asked to.
  external: ['pg-native'],
  clean: true,
});
