'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { HongguoLoginReason } from '@/lib/hongguo';
import { Icon } from '@/components/icon';
import './hongguo-login.css';

export function ShortDramaDialog({ title, close, wide = false, className = '', children }: { title: string; close: () => void; wide?: boolean; className?: string; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const popup = dialog.current;
    popup?.addEventListener('close', close);
    return () => popup?.removeEventListener('close', close);
  }, [close]);
  const isBackdrop = (event: React.MouseEvent<HTMLDialogElement>) => {
    const panel = event.currentTarget;
    if (event.target !== panel) return false;
    const { left, top, right, bottom } = panel.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  };
  return <dialog ref={dialog} onPointerDown={event => { pressedBackdrop.current = isBackdrop(event); }}
    onClick={event => {
      if (pressedBackdrop.current && isBackdrop(event)) event.currentTarget.close();
      pressedBackdrop.current = false;
    }} className={`short-drama-dialog${wide ? ' short-drama-topic-dialog' : ''} ${className}`} role="dialog" aria-label={title}>
    <header>
      <h2>{title}</h2>
      <button type="button" className="short-drama-close" aria-label="关闭" onClick={() => dialog.current?.close()}>
        <Icon name="close" className="size-6" />
      </button>
    </header>
    <div className="short-drama-dialog-content">{children}</div>
  </dialog>;
}

export function HongguoQrLogin({ autoStart = false, onSignedIn }: { autoStart?: boolean; onSignedIn?: () => void }) {
  const [qr, setQr] = useState<{ id: string; image: string }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const session = useRef('');
  const generation = useRef(0);
  useEffect(() => () => {
    generation.current++;
    if (session.current) void window.libreTVDesktop!.shortDramaLogin({ action: 'cancel', loginId: session.current }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!qr) return;
    let active = true;
    let timer = 0;
    const poll = async () => {
      try {
        const result = await window.libreTVDesktop!.shortDramaLogin({ action: 'poll', loginId: qr.id });
        if (!active) return;
        if (result.status === 'pending') {
          timer = window.setTimeout(poll, 1800);
          return;
        }
        session.current = '';
        if (result.status === 'signed-in') {
          if (!result.storageWarning) onSignedIn?.();
        }
        setMessage(result.status === 'expired' || result.status === 'cancelled' ? '请重新获取登录二维码。' : result.storageWarning || '');
      } catch {
        if (active) setMessage('扫码状态暂不可用，请重新获取二维码。');
      }
      if (active) setQr(undefined);
    };
    timer = window.setTimeout(poll, 1800);
    return () => { active = false; window.clearTimeout(timer); };
  }, [onSignedIn, qr]);

  const start = useCallback(async () => {
    const request = ++generation.current;
    setBusy(true);
    setMessage('');
    try {
      const result = await window.libreTVDesktop!.shortDramaLogin({ action: 'start' });
      if (!result.loginId || !result.image) throw new Error('没有收到二维码');
      if (request !== generation.current) {
        void window.libreTVDesktop!.shortDramaLogin({ action: 'cancel', loginId: result.loginId }).catch(() => {});
        return;
      }
      session.current = result.loginId;
      setQr({ id: result.loginId, image: result.image });
    } catch {
      if (request === generation.current) setMessage('暂时无法获取二维码，请重试。');
    } finally { if (request === generation.current) setBusy(false); }
  }, []);
  useEffect(() => {
    if (!autoStart) return;
    const timer = window.setTimeout(() => void start(), 0);
    return () => window.clearTimeout(timer);
  }, [autoStart, start]);

  const cancel = () => {
    if (!qr) return;
    if (session.current === qr.id) session.current = '';
    void window.libreTVDesktop!.shortDramaLogin({ action: 'cancel', loginId: qr.id }).catch(() => {});
    setQr(undefined);
  };
  return <div className="short-drama-qr">
    {qr && <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={qr.image} alt="红果登录二维码" width={160} height={160} />
      <p>使用手机红果 App 扫码确认。</p>
    </>}
    {message && <p role="status">{message}</p>}
    <button type="button" className="btn btn-ghost" disabled={busy} onClick={qr ? cancel : () => void start()}>
      {qr ? '取消扫码' : busy ? '正在获取二维码…' : '获取登录二维码'}
    </button>
  </div>;
}

export function HongguoReservationLoginPrompt() {
  const [reason, setReason] = useState<HongguoLoginReason | null>(null);
  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!desktop) return;
    let active = true;
    const off = desktop.onShortDramaLoginRequired(setReason);
    void desktop.shortDramaLoginPrompt().then(initial => {
      if (active && initial) setReason(current => current || initial);
    }).catch(() => {});
    return () => { active = false; off(); };
  }, []);

  const close = useCallback(() => {
    setReason(null);
    void window.libreTVDesktop?.shortDramaLoginPrompt(true).catch(() => {});
  }, []);
  return reason ? <ShortDramaDialog title="登录红果账号" close={close}>
    <p>{reason === 'expired' ? '红果登录已过期，请重新扫码登录。' : '请扫码登录红果账号后预约。'}</p>
    <HongguoQrLogin autoStart onSignedIn={close} />
  </ShortDramaDialog> : null;
}
