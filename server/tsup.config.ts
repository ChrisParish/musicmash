import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  clean: true,
  // Workspace packages are TypeScript source, so they must be bundled rather than resolved at runtime.
  noExternal: [/^@musicmash\//],
});
