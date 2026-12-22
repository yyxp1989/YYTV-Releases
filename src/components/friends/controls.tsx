'use client';

import { useRef, useState, type PropsWithChildren } from 'react';
import type { FriendPerson } from '@/lib/friends';
import BoringAvatar from 'boring-avatars';
import { Icon } from '../icon';
import { useToast } from '../toast';

export const inputClass = 'input w-full';
export const labelClass = 'grid min-w-0 gap-1.5 text-sm text-muted';
const sectionClass = 'grid gap-3 rounded-lg border border-line bg-surface-raised p-4';

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
export function Stamp({ at }: { at: number }) {
  return <time className="shrink-0 text-xs text-faint" dateTime={new Date(at).toISOString()}>{dateFormat.format(at)}</time>;
}

export function useFriendAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const run = async (work: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '操作未完成，请重试'); }
    finally { running.current = false; setBusy(false); }
  };
  return { busy, error, run };
}

export function Problem({ text, retry }: { text?: string; retry?: () => void }) {
  return text ? <p role="alert" className="break-words text-sm text-danger">{text}{retry &&
    <button type="button" className="btn-ghost ml-2" onClick={retry}>重试</button>}</p> : null;
}

export function Block({ title, close, children }: PropsWithChildren<{ title: string; close: () => void }>) {
  return <section className={sectionClass} aria-label={title}>
    <div className="flex min-w-0 items-center justify-between gap-3">
      <h3 className="text-base font-semibold text-content">{title}</h3>
      <button type="button" className="btn-ghost p-2" aria-label={`关闭${title}`} title="关闭" onClick={close}><Icon name="close" className="h-4 w-4" /></button>
    </div>
    {children}
  </section>;
}

const avatarColors = ['#19385a', '#168bff', '#91cdf1', '#286f87', '#ebaa72'];
const avatarPresets = [
  ...Array.from({ length: 8 }, (_, index) => `yytv-beam-${index + 1}`),
  ...[3, 32, 0, 11, 71, 45, 24, 9, 61, 72, 14, 42, 6, 52, 78].map(id => `cast-${id}`),
];

async function avatarThumbnail(svg: SVGSVGElement) {
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法绘制头像');
  context.drawImage(image, 0, 0, 96, 96);
  const [, value] = canvas.toDataURL('image/jpeg', 0.88).split(',');
  if (!value) throw new Error('无法生成头像');
  return value;
}

type AvatarPerson = Pick<FriendPerson, 'avatar' | 'publicId'>;

export function Avatar({ person, size = 'h-8 w-8' }: { person: AvatarPerson; size?: string }) {
  const [broken, setBroken] = useState<string>();
  const image = person.avatar;
  const showImage = image && broken !== image && /^[A-Za-z0-9+/=]+$/.test(image);
  return <span aria-hidden className={`friend-avatar ${size}`}>
    {showImage ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={`data:image/jpeg;base64,${image}`} alt="" onError={() => setBroken(image)} className="absolute inset-0 h-full w-full object-cover" />
    ) :
      <BoringAvatar name={person.publicId} colors={avatarColors} variant="beam" size={96} square />}
  </span>;
}

export function PersonLabel({ person, alias, showId = false }: { person: FriendPerson; alias?: string | null; showId?: boolean }) {
  return <span className="flex min-w-0 items-center gap-2.5">
    <Avatar person={person} />
    <span className="grid min-w-0">
      <strong className="truncate text-sm font-medium">{alias || person.name}</strong>
      {showId && <span className="font-mono text-xs text-muted">{person.publicId}</span>}
    </span>
  </span>;
}

export function CopyText({ value, label }: { value: string; label: string }) {
  const { toast } = useToast();
  return <button type="button" className="btn-ghost" onClick={async () => {
    try { await navigator.clipboard.writeText(value); toast('已复制', 'success'); }
    catch { toast('复制失败，请手动复制', 'error'); }
  }}>{label}</button>;
}

export function Check({ checked, onChange, disabled, children }: PropsWithChildren<{
  checked: boolean; onChange: (next: boolean) => void; disabled?: boolean;
}>) {
  return <label className="flex w-fit items-center gap-2 text-sm text-muted">
    <input type="checkbox" className="accent-accent" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />
    {children}
  </label>;
}

export function AvatarInput({ person, onChange }: {
  person: AvatarPerson; onChange: (value: string | null) => void;
}) {
  const sequence = useRef(0);
  const [selected, setSelected] = useState<{ label: string; value: string }>();
  const { toast } = useToast();
  const [randomSeed, setRandomSeed] = useState(() => crypto.randomUUID());
  const choose = async (svg: SVGSVGElement | null, label: string) => {
    if (!svg) return;
    const id = ++sequence.current;
    try {
      const value = await avatarThumbnail(svg);
      if (id !== sequence.current) return;
      setSelected({ label, value });
      onChange(value);
    } catch {
      if (id === sequence.current) toast('无法生成头像，请重试', 'error');
    }
  };
  const options = avatarPresets.map((seed, index) => ({
    label: `头像 ${index + 1}`,
    artwork: <BoringAvatar name={seed} variant="beam" colors={avatarColors} size={96} square />,
  }));

  return <div className="profile-avatar">
    <Avatar person={person} size="h-12 w-12" />
    {person.avatar && <button type="button" className="btn-ghost" onClick={() => {
      sequence.current++;
      setSelected(undefined);
      onChange(null);
    }}>恢复默认</button>}
    <div className="friend-picker" role="group" aria-label="预设头像">
      <p>预设头像</p>
      <div className="friend-preset-grid">
        {options.map(({ label, artwork }) => <button type="button" key={label} className="friend-preset"
          aria-pressed={selected?.label === label && selected.value === person.avatar}
          aria-label={label} onClick={event => void choose(event.currentTarget.querySelector('svg'), label)}>{artwork}</button>)}
        <button type="button" className="friend-preset friend-random" aria-label="随机生成头像"
          title="随机生成头像" onClick={event => {
            void choose(event.currentTarget.querySelector<SVGSVGElement>('span svg'), '随机生成头像');
            setRandomSeed(crypto.randomUUID());
          }}>
          <span hidden><BoringAvatar name={randomSeed} variant="beam" colors={avatarColors} size={96} square /></span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="5" />
            <path strokeLinecap="round" strokeWidth="2.6" d="M8 8h0m8 0h0m-4 4h0m-4 4h0m8 0h0" />
          </svg>
        </button>
      </div>
    </div>
  </div>;
}
