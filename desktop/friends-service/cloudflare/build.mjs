import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const output = process.argv[2];
if (!output) throw new Error('请指定生成的 Worker 模块路径');
await build({
  entryPoints: [fileURLToPath(new URL('./worker.mjs', import.meta.url))],
  outfile: path.resolve(output),
  bundle: true,
  platform: 'node',
  format: 'esm',
  loader: { '.html': 'text', '.css': 'text', '.sql': 'text' },
  plugins: [{
    name: 'mail-confirmation-script',
    setup(builder) {
      builder.onLoad({ filter: /\/src\/mail\.js$/ }, async ({ path }) => ({ contents: await readFile(path, 'utf8'), loader: 'text' }));
    },
  }],
});
