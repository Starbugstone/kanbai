import { defineConfig } from 'tsdown';

/*
 * One self-contained file, `dist/docker-up.mjs`: docker-up.sh copies it out of the image build and
 * runs it with the host's node, in a checkout that has no installed dependencies.
 */
export default defineConfig({
  entry: { 'docker-up': 'src/main.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  fixedExtension: true,
  clean: true,
  dts: false,
  sourcemap: false,
  deps: {
    onlyBundle: ['yaml', 'zod'],
    onlyImport: [],
  },
});
