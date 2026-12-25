'use client';

import { useEffect, useState } from 'react';
import { SectionTitle } from './settings-shared';
import { useToast } from './toast';

export function McpSettings() {
  const { toast } = useToast();
  const [settings, setSettings] = useState<{ command: string; port: number | null } | null>();
  useEffect(() => {
    let active = true;
    window.libreTVDesktop?.mcpSettings?.().then(value => {
      if (active) setSettings(value);
    }).catch(() => { if (active) setSettings(null); });
    return () => { active = false; };
  }, []);

  if (!settings?.port) return <p className="text-sm text-muted" role="status">
    {settings === undefined ? '正在读取接入配置…' : settings === null ? '未找到可执行的 yytv-mcp，请检查 YYTV 安装是否完整。' :
      '本机书架服务未启动，请检查服务是否已关闭或端口被占用，然后重启 YYTV。'}
  </p>;

  const server = { command: settings.command, args: [],
    ...(settings.port !== 19392 ? { env: { YYTV_BOOKSHELF_PORT: String(settings.port) } } : {}) };
  const config = JSON.stringify({ mcpServers: { 'yytv-mcp': server } }, null, 2);
  const prompt = [
    '请为当前 AI 客户端接入 YYTV 图书馆的只读 MCP 服务（stdio）。按客户端格式添加或更新 yytv-mcp，保留其他配置。',
    config,
    '请将 command 视为完整路径。接入后只验证能否发现 7 个工具（含 list_books 和 read_chapter），不读取书架或正文。如需重启客户端，请告诉我。',
  ].join('\n\n');

  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); toast(label + '已复制', 'success'); }
    catch { toast('复制失败，请选中文字手动复制', 'error'); }
  }

  return <section>
    <SectionTitle title="图书馆 MCP" hint="把提示词发给同一台 Mac 上的 AI Agent，即可接入书架、阅读进度和小说章节。使用时请保持 YYTV 运行。" />
    <div className="flex flex-wrap items-center gap-2 mb-3">
      <button type="button" className="btn-primary text-sm" onClick={() => void copy(prompt, '提示词')}>复制提示词</button>
      <button type="button" className="btn-ghost text-sm" onClick={() => void copy(config, '配置')}>复制 JSON 配置</button>
    </div>
    <pre className="select-text whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg bg-[rgb(var(--c-chip))] p-4 text-sm leading-relaxed font-sans" aria-label="MCP 接入提示词">{prompt}</pre>
    <p className="mt-3 text-xs leading-relaxed text-muted">提示词包含本机安装路径。移动应用后请重新复制。接入后，Agent 可读取书架内容，请仅连接可信客户端。</p>
  </section>;
}
