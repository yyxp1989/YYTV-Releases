'use client';

import { useRef, useState, type PropsWithChildren } from 'react';
import type { FriendPerson } from '@/lib/friends';
import BoringAvatar from 'boring-avatars';
import { Icon, type IconName } from '../icon';
import { useToast } from '../toast';

export const inputClass = 'input w-full';
export const labelClass = 'grid min-w-0 gap-1.5 text-sm text-muted';
export const sectionClass = 'grid gap-3 rounded-lg border border-line bg-surface-raised p-4';
export const cardClass = 'min-w-0 rounded-lg border border-line bg-card p-3';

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
const circleBadges = [
  { label: '蓝色胶片', icon: 'cinema', color: '#16457c', ink: '#c4e6ff' },
  { label: '金色奖杯', icon: 'trophy', color: '#694415', ink: '#ffe29a' },
  { label: '紫色放映', icon: 'play', color: '#4a3977', ink: '#e6d5ff' },
  { label: '绿色书页', icon: 'book', color: '#205a51', ink: '#b5f3d8' },
  { label: '红色闪电', icon: 'bolt', color: '#76323c', ink: '#ffd1a8' },
  { label: '青色书签', icon: 'bookmark', color: '#14596f', ink: '#c7f1ff' },
  { label: '玫色对白', icon: 'message', color: '#753e65', ink: '#ffd5f4' },
  { label: '灰蓝片格', icon: 'grid', color: '#374c62', ink: '#d9e6f4' },
] satisfies { label: string; icon: IconName; color: string; ink: string }[];

function CircleBadge({ badge }: { badge: (typeof circleBadges)[number] }) {
  return <svg width="96" height="96" viewBox="0 0 96 96" color={badge.ink} aria-hidden>
    <rect width="96" height="96" fill={badge.color} />
    <circle cx="48" cy="48" r="40" stroke={badge.ink} strokeOpacity=".55" strokeWidth="2" fill="none" />
    <svg x="24" y="24" width="48" height="48"><Icon name={badge.icon} /></svg>
  </svg>;
}

// Use the existing JPEG format so profiles and circles also display on older clients.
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

export function Avatar({ person, size = 'h-8 w-8', circle = false }: { person: AvatarPerson; size?: string; circle?: boolean }) {
  const [broken, setBroken] = useState<string>();
  const image = person.avatar;
  const showImage = image && broken !== image && /^[A-Za-z0-9+/=]+$/.test(image);
  return <span aria-hidden className={`friend-avatar ${size}`}>
    {showImage ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={`data:image/jpeg;base64,${image}`} alt="" onError={() => setBroken(image)} className="absolute inset-0 h-full w-full object-cover" />
    ) : circle ? <CircleBadge badge={circleBadges[0]} /> :
      <BoringAvatar name={person.publicId} colors={avatarColors} variant="beam" size={96} square />}
  </span>;
}

export function PersonLabel({ person, alias, showId = false, circle = false }: { person: FriendPerson; alias?: string | null; showId?: boolean; circle?: boolean }) {
  return <span className="flex min-w-0 items-center gap-2.5">
    <Avatar person={person} circle={circle} />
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

export function AvatarInput({ person, onChange, circle = false }: {
  person: AvatarPerson; onChange: (value: string | null) => void; circle?: boolean;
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
      if (id === sequence.current) toast(circle ? '无法生成徽章，请重试' : '无法生成头像，请重试', 'error');
    }
  };
  const options = circle
    ? circleBadges.map(badge => ({ label: badge.label, artwork: <CircleBadge badge={badge} /> }))
    : avatarPresets.map((seed, index) => ({
      label: `头像 ${index + 1}`,
      artwork: <BoringAvatar name={seed} variant="beam" colors={avatarColors} size={96} square />,
    }));

  return <div className={circle ? 'circle-badge-input' : 'profile-avatar'}>
    <Avatar person={person} size="h-12 w-12" circle={circle} />
    {person.avatar && <button type="button" className="btn-ghost" onClick={() => {
      sequence.current++;
      setSelected(undefined);
      onChange(null);
    }}>恢复默认</button>}
    <div className="friend-picker" role="group" aria-label={circle ? '预设徽章' : '预设头像'}>
      <p>{circle ? '预设徽章' : '预设头像'}</p>
      <div className="friend-preset-grid">
        {options.map(({ label, artwork }) => <button type="button" key={label} className="friend-preset"
          aria-pressed={selected?.label === label && selected.value === person.avatar}
          aria-label={label} onClick={event => void choose(event.currentTarget.querySelector('svg'), label)}>{artwork}</button>)}
        {!circle && <button type="button" className="friend-preset friend-random" aria-label="随机生成头像"
          title="随机生成头像" onClick={event => {
            void choose(event.currentTarget.querySelector<SVGSVGElement>('span svg'), '随机生成头像');
            setRandomSeed(crypto.randomUUID());
          }}>
          <span hidden><BoringAvatar name={randomSeed} variant="beam" colors={avatarColors} size={96} square /></span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="5" />
            <path strokeLinecap="round" strokeWidth="2.6" d="M8 8h0m8 0h0m-4 4h0m-4 4h0m8 0h0" />
          </svg>
        </button>}
      </div>
    </div>
  </div>;
}
