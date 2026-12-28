import { build } from 'esbuild';

await build({
  entryPoints: ['src/server/index.ts'], outdir: 'dist/server',
  bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22',
});
