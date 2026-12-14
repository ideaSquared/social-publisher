import { defineConfig } from 'tsup';

// One self-contained file: the container image carries no node_modules.
export default defineConfig({
  entry: { worker: 'src/index.ts' },
  format: 'cjs',
  target: 'node22',
  platform: 'node',
  noExternal: [/.*/],
  clean: true,
});
