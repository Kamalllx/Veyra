import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts', 'replay-dlq': 'src/replay-dlq.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: [/^@veyra\//],
});
