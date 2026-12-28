import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

const out = 'dist/web';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: { app: 'src/web/main.ts', styles: 'src/web/styles.css' },
  outdir: out, bundle: true, minify: true, format: 'esm', target: 'es2022',
  loader: { '.woff2': 'file' }, assetNames: 'fonts/[name]-[hash]',
});
await cp('src/web/index.html', `${out}/index.html`);
await cp('src/web/images', `${out}/images`, { recursive: true });
