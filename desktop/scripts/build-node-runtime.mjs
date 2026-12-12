import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire, isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const cookieModule = 'next/dist/compiled/@edge-runtime/cookies/index.js';
const responseShim = new URL('../server-node/response.mjs', import.meta.url);

async function copyPackages(root, destination, imports) {
  const installed = path.join(root, 'node_modules');
  const copied = new Set();

  async function copy(name, requiredFrom, optional = false) {
    // Search in Node's resolution order, including nested and scoped packages.
    const require = createRequire(path.join(requiredFrom, 'package.json'));
    for (const dir of require.resolve.paths(name) || []) {
      if (dir !== installed && !dir.startsWith(installed + path.sep)) continue;
      const folder = path.join(dir, name);
      const info = await fs.readFile(path.join(folder, 'package.json'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      });
      if (!info) continue;
      const pkg = JSON.parse(info);
      if (pkg.os?.length && !pkg.os.includes(process.platform) || pkg.cpu?.length && !pkg.cpu.includes(process.arch)) break;
      if (copied.has(folder)) return;
      copied.add(folder);
      const relative = path.relative(root, folder);
      await fs.cp(folder, path.join(destination, relative), {
        recursive: true,
        dereference: true,
        filter(file) {
          const parts = path.relative(folder, file).split(path.sep);
          if (parts.includes('node_modules')) return false;
          if (name === 'onnxruntime-node' && parts[0] === 'bin') {
            return (!parts[2] || parts[2] === 'darwin') && (!parts[3] || parts[3] === 'arm64');
          }
          return true;
        },
      });
      const optionalDependencies = pkg.optionalDependencies || {};
      for (const dependency of Object.keys(pkg.dependencies || {})) {
        await copy(dependency, folder, Object.hasOwn(optionalDependencies, dependency));
      }
      for (const dependency of Object.keys(optionalDependencies)) await copy(dependency, folder, true);
      return;
    }
    if (!optional) throw new Error(`桌面服务缺少依赖 ${name}`);
  }

  for (const name of imports) await copy(name, root);
  return copied.size;
}

export async function buildNodeRuntime(root, destination, version) {
  const routes = path.join(root, 'src/app/api');
  const entries = (await fs.readdir(routes, { recursive: true })).filter(file => file.endsWith('/route.ts')).sort();
  const registry = entries.map(file => {
    const endpoint = '/api/' + file.slice(0, -'/route.ts'.length);
    return `${JSON.stringify(endpoint)}: () => import(${JSON.stringify(path.join(routes, file))})`;
  }).join(',\n');
  const syncStore = JSON.stringify(path.join(root, 'src/lib/user-state-store.ts'));
  const cmsService = JSON.stringify(path.join(root, 'src/lib/cms-service.ts'));
  const result = await build({
    absWorkingDir: root,
    stdin: { contents: `export const routes = Object.freeze({${registry}});
      export const openSyncStore = async () => (await import(${syncStore})).userStateStore().ready();
      export const closeSyncStore = async () => (await import(${syncStore})).closeUserStateStore();
      export const closeCmsService = async () => (await import(${cmsService})).closeCmsService();`, resolveDir: root, sourcefile: 'routes.mjs' },
    outdir: path.join(destination, 'api'),
    outExtension: { '.js': '.mjs' },
    platform: 'node', format: 'esm', target: 'node22', bundle: true, splitting: true,
    packages: 'external', entryNames: 'routes', metafile: true, legalComments: 'linked',
    alias: { 'next/server': fileURLToPath(responseShim), [cookieModule]: path.join(root, 'node_modules', cookieModule) },
    define: { 'process.env.APP_VERSION': JSON.stringify(version) },
  });
  const imports = [...new Set(Object.values(result.metafile.outputs).flatMap(output =>
    output.imports.filter(entry => entry.external && !isBuiltin(entry.path)).map(({ path }) =>
      path.split('/').slice(0, path.startsWith('@') ? 2 : 1).join('/'))))];
  if (imports.includes('next')) throw new Error('桌面运行包仍包含 Next.js 服务端依赖');
  const dependencies = await copyPackages(root, destination, imports);
  await fs.copyFile(path.join(root, 'desktop/server-node/server.cjs'), path.join(destination, 'server.js'));
  console.log(`Prepared ${entries.length} API routes with ${dependencies} desktop runtime packages.`);
}
