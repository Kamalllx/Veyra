import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts', seed: 'src/seed/run-seed.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: false,
  // Internal workspace packages are TypeScript sources; bundle them into the API artifact.
  noExternal: [/^@veyra\//],
  banner: {
    js: "import { createRequire as __veyraCreateRequire } from 'module'; const require = __veyraCreateRequire(import.meta.url);",
  },
});
