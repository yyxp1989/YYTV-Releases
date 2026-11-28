import type { NextConfig } from 'next';
import fs from 'node:fs';
import path from 'node:path';

/** 版本号以 package.json 为单一来源，构建时注入 process.env.APP_VERSION（/api/status 使用） */
function readAppVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const nextConfig: NextConfig = {
  // Docker 与桌面版均使用 standalone 输出；
  // 本地 next start 在 standalone 模式下不受支持，故按环境切换
  output: process.env.DOCKER_BUILD === '1' || process.env.DESKTOP_BUILD === '1' ? 'standalone' : undefined,
  reactStrictMode: true,
  serverExternalPackages: ['quickjs-emscripten-core', '@jitl/quickjs-wasmfile-release-asyncify', 'onnxruntime-node', 'onnxruntime-common'],
  // Next's matcher uses contains:true; an unanchored dist/** also removes
  // node_modules/next/dist. Keep local/private artifact excludes absolute.
  outputFileTracingExcludes: { '*': ['./.secrets/**', './.git/**', ...['local-sources', '.desktop', 'dist'].map(folder => path.join(process.cwd(), folder, '**'))] },
  env: { APP_VERSION: readAppVersion() },
  // 采集站/豆瓣等上游地址在运行时由用户配置，构建期无法枚举，关闭图片优化改用 <img>
  images: { unoptimized: true },
};

export default nextConfig;
