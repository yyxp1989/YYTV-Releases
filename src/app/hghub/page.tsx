'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Header } from '@/components/header';
import { useHghubHidden } from '@/components/hghub-visibility';
import { consumeHghubEntry } from '@/lib/hghub-entry';

const MODULE_ORIGIN = 'https://hghub.localhost';

export default function HghubPage() {
  const router = useRouter();
  const hidden = useHghubHidden();
  const iframe = useRef<HTMLIFrameElement>(null);
  const [moduleURL, setModuleURL] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (hidden !== false) {
      if (hidden || !window.libreTVDesktop?.hghubOpen) router.replace('/');
      return;
    }
    let active = true;
    void window.libreTVDesktop?.hghubOpen(consumeHghubEntry()).then(url => {
      if (active) setModuleURL(url);
    }).catch(() => {
      if (active) setError('无法启动 HGhub，请重试。');
    });
    return () => { active = false; };
  }, [attempt, hidden, router]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin === MODULE_ORIGIN && event.source === iframe.current?.contentWindow && event.data === 'hghub:exit') {
        router.replace('/');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [router]);

  return (
    <div className="hghub-page">
      <Header />
      <main aria-label="HGhub">
        {moduleURL && hidden === false ? (
          <iframe ref={iframe} title="HGhub" src={moduleURL}
            sandbox="allow-scripts allow-same-origin"
            allow="autoplay; fullscreen; clipboard-write; picture-in-picture" allowFullScreen />
        ) : hidden === false && (
          <div className="hghub-page-status">
            {error ? <>
              <p role="alert">{error}</p>
              <button type="button" className="btn-ghost" onClick={() => {
                setError('');
                setAttempt(value => value + 1);
              }}>重试</button>
            </> : <p role="status">正在打开 HGhub…</p>}
          </div>
        )}
      </main>
    </div>
  );
}
