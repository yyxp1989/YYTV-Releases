'use client';

import { useState } from 'react';
import type { HongguoCard } from '@/lib/hongguo';
import { Icon } from './icon';
import { useToast } from './toast';

export function CancelReservation({ card, className, onCancelled }: {
  card: HongguoCard; className?: string; onCancelled?: () => void;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const { itemId, reservationGeneration: generation, title } = card;
  if (!itemId || generation === undefined) return null;

  async function cancel() {
    if (busy || !itemId || generation === undefined || !window.confirm(`确认取消红果账号中《${title}》的预约？`)) return;
    setBusy(true);
    try {
      await window.libreTVDesktop!.cancelShortDramaReservation(itemId, generation);
      toast(`已取消《${title}》的预约`, 'success');
      onCancelled?.();
    } catch {
      toast('未能确认取消结果，请刷新红果预约列表', 'error');
    } finally {
      setBusy(false);
    }
  }

  return <button type="button" className={className} title="取消预约" aria-label={`取消预约《${title}》`}
    disabled={busy} aria-busy={busy} onClick={() => void cancel()}>
    {onCancelled ? '取消预约' : <Icon name="close" className="w-4 h-4" />}
  </button>;
}
