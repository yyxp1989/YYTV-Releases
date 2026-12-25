'use client';

import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { friendsCall, friendsKey, type FriendPerson, type FriendStatus } from '@/lib/friends';
import { ACHIEVEMENT_PROFILE_LIMIT } from '@/lib/achievements';
import { achievementStateKey, useAchievementState } from './achievement-queries';
import { Switch } from '../settings-shared';
import { Icon } from '../icon';
import { useToast } from '../toast';
import { AvatarInput, Block, CopyText, inputClass, labelClass, Problem, Stamp, useFriendAction } from './controls';

const passwordHint = '6～12 位，仅限英文字母、数字、@ 和下划线，不要求混用。';

function PasswordField({ label, value, onChange, creating = false }: {
  label: string; value: string; onChange: (value: string) => void; creating?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  const toggle = visible ? '隐藏密码' : '显示密码';
  return <div className={labelClass}>
    <label htmlFor={id}>{label}</label>
    <div className="relative">
      <input id={id} className={inputClass + ' pr-11'} type={visible ? 'text' : 'password'} required
        autoComplete={creating ? 'new-password' : 'current-password'} value={value} onChange={event => onChange(event.target.value)}
        {...creating && { pattern: '[A-Za-z0-9@_]{6,12}', placeholder: '6～12 位', title: passwordHint, 'aria-describedby': id + '-hint' }} />
      <button type="button" className="absolute inset-y-0 right-0 grid w-10 place-items-center text-muted hover:text-content"
        aria-label={toggle} title={toggle} aria-controls={id} onClick={() => setVisible(!visible)}>
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
          <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" /><circle cx="12" cy="12" r="3" />
          {visible && <path d="M3 3L21 21" />}
        </svg>
      </button>
    </div>
    {creating && <p id={id + '-hint'} className="text-xs">{passwordHint}</p>}
  </div>;
}

export function FriendLogin({ close, onLogin }: { close: () => void; onLogin: (account: FriendPerson) => Promise<void> }) {
  const [recover, setRecover] = useState(false);
  const [sent, setSent] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { error, busy, run } = useFriendAction();
  return <Block title={recover ? '找回密码' : '登录账号'} close={close}>
    <form className="grid max-w-md gap-3" onSubmit={event => {
      event.preventDefault();
      void run(async () => {
        if (recover) { await friendsCall('account-recover', { email }); setSent(true); return; }
        const { account } = await friendsCall('password-login', { email, password });
        setPassword('');
        await onLogin(account);
      });
    }}>
      <label className={labelClass}>邮箱<input className={inputClass} type="email" required autoComplete="username" maxLength={254} value={email} onChange={event => { setEmail(event.target.value); setSent(false); }} /></label>
      {!recover && <PasswordField label="密码" value={password} onChange={setPassword} />}
      {sent && <p role="status" className="text-sm text-muted">如邮箱已绑定，我们会发送重置邮件。</p>}
      <Problem text={error} />
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={busy}>{recover ? '发送重置邮件' : '登录'}</button>
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => { setRecover(!recover); setSent(false); setPassword(''); }}>{recover ? '返回登录' : '忘记密码'}</button>
      </div>
    </form>
  </Block>;
}

export function FriendSetup({ close, onLogin, onCheck, changing = false, existingEmail }: {
  close: () => void; onLogin: () => void; onCheck: () => Promise<FriendStatus | undefined>; changing?: boolean; existingEmail?: string | null;
}) {
  const [email, setEmail] = useState(existingEmail || '');
  const [password, setPassword] = useState('');
  const [current, setCurrent] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [confirmingSetup, setConfirmingSetup] = useState(false);
  const confirmSetup = async () => {
    const verified = await onCheck();
    if (!verified?.setup) throw new Error('暂未确认注册状态，请稍后重试');
  };
  const { busy, error, run } = useFriendAction();
  const title = changing ? '更改邮箱或密码' : '设置账号';
  return <Block title={title} close={close}>
    {confirmingSetup ? <div className="grid gap-3">
      <p role="status" className="text-sm text-muted">正在确认账号，连接恢复后会自动刷新…</p>
      <Problem text={error} retry={busy ? undefined : () => void run(confirmSetup)} />
    </div> : waiting ? <div className="grid gap-3">
      <p className="break-all text-sm text-muted" role="status">确认邮件已发到 {email}。打开链接确认后回到 YYTV。</p>
      <Problem text={error} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void run(async () => {
          const status = await onCheck();
          if (!status?.setup || status.pendingBinding) throw new Error('邮箱还未确认');
          if (changing) close();
        })}>我已确认</button>
        <button type="button" className="btn-ghost" onClick={() => setWaiting(false)}>更换邮箱</button>
      </div>
    </div> : <form className="grid max-w-md gap-3" onSubmit={event => {
      event.preventDefault();
      void run(async () => {
        const result = await friendsCall('account-begin', { email, password, ...(changing && { currentPassword: current }) });
        setPassword(''); setCurrent('');
        if (result.setup) {
          setConfirmingSetup(true);
          await confirmSetup();
          return;
        }
        setWaiting(true);
      });
    }}>
      {!changing && <p className="text-sm text-muted">请填写本人邮箱，方便在其他设备登录或找回密码。</p>}
      <label className={labelClass}>登录邮箱<input className={inputClass} type="email" required autoComplete="username" maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label>
      {changing && <PasswordField label="当前密码" value={current} onChange={setCurrent} />}
      <PasswordField label={changing ? '新密码' : '密码'} value={password} onChange={setPassword} creating />
      <Problem text={error} />
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={busy}>{changing ? '发送确认邮件' : '完成设置'}</button>
        {!changing && <button type="button" className="btn-ghost" onClick={onLogin}>登录已有账号</button>}
      </div>
    </form>}
  </Block>;
}

export function useFriendProfile(id: string, enabled = true) {
  return useQuery({
    queryKey: [...friendsKey, id, 'profile'], queryFn: () => friendsCall('profile', {}),
    enabled, retry: 2, retryDelay: attempt => 1000 * (attempt + 1),
    refetchInterval: enabled ? query => query.state.status === 'error' ? 5000 : 30000 : false,
  });
}

export function FriendProfile({ me, setup, close, refresh, onSetup, onLogin, onLogout }: {
  me: FriendPerson; setup: boolean; close: () => void; refresh: () => Promise<unknown>;
  onSetup: (email: string | null) => void; onLogin: () => void; onLogout: () => Promise<void>;
}) {
  const [name, setName] = useState(me.name);
  const [avatar, setAvatar] = useState<string | null>();
  const [bioEdit, setBioEdit] = useState<string>();
  const [section, setSection] = useState<'个人资料' | '隐私设置' | '账号安全'>('个人资料');
  const [seeDevices, setSeeDevices] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const { busy, error, run } = useFriendAction();
  const { toast } = useToast();
  const profile = useFriendProfile(me.id);
  const client = useQueryClient();
  const achievements = useAchievementState(setup && section === '隐私设置' ? me.id : undefined);
  const devices = useQuery({ queryKey: [...friendsKey, me.id, 'devices'], queryFn: () => friendsCall('devices', {}), enabled: section === '账号安全' && seeDevices, retry: false });
  const bio = bioEdit ?? profile.data?.bio ?? '';
  const changePrivacy = (field: 'discover' | 'watching', value: boolean) => {
    const saved = profile.data;
    if (!saved) return;
    void run(async () => {
      await friendsCall('profile-update', {
        name: saved.account.name, bio: saved.bio, discover: saved.discover, watching: saved.watching, [field]: value,
      });
      await refresh();
    });
  };
  const changed = name.trim() !== me.name || avatar !== undefined || bio !== profile.data?.bio;
  return <section className="profile-settings" aria-label="个人资料">
    <div className="profile-nav">
      {(['个人资料','隐私设置','账号安全'] as const).map(key => <button type="button" key={key}
        aria-pressed={section === key} disabled={busy} onClick={() => { setSection(key); setConfirmLogout(false); }}>{key}</button>)}
      <button type="button" aria-label="关闭个人资料" title="关闭" onClick={close}><Icon name="close" className="h-4 w-4" /></button>
    </div>
    <form hidden={section !== '个人资料'} className="social-profile" onSubmit={event => {
      event.preventDefault();
      if (!profile.data || !changed || busy) return;
      void run(async () => {
        await friendsCall('profile-update', { name, bio, discover: profile.data!.discover, watching: profile.data!.watching,
          ...(avatar !== undefined ? { avatar } : {}) });
        await refresh();
        setAvatar(undefined); setBioEdit(undefined);
        toast('已保存个人资料', 'success');
      });
    }}>
      <AvatarInput person={{ ...me, avatar: avatar === undefined ? me.avatar : avatar }} onChange={setAvatar} />
      <div className="profile-fields">
        <label>昵称<input className={inputClass} maxLength={32} required value={name} onChange={event => setName(event.target.value)} /></label>
        <label>简介<input className={inputClass} placeholder="喜欢的电影、导演或类型…" maxLength={120} value={bio} onChange={event => setBioEdit(event.target.value)} /></label>
        <div className="flex items-center gap-2 text-sm text-muted">ID <code aria-label="我的好友 ID" className="select-all text-content">{me.publicId}</code>
          <CopyText value={me.publicId} label="复制 ID" /></div>
      </div>
      <div className="profile-save"><button className="btn-primary" disabled={busy || !profile.isSuccess || !name.trim() || !changed}>保存</button></div>
    </form>
    {section === '隐私设置' && <div>
      {profile.isPending && <p role="status">正在读取隐私设置…</p>}
      {profile.isSuccess && ([
        ['discover', '在广场显示我', '关闭后，其他人仍可通过 ID 或邮箱关注你。'],
        ['watching', '展示正在观看', '仅粉丝可见当前片名。关闭后立即隐藏。'],
      ] as const).map(([key, label, description]) => <div className="profile-line" key={key}>
        <div><strong>{label}</strong><p>{description}</p></div>
        <Switch label={label} checked={profile.data[key]} disabled={busy} onChange={value => changePrivacy(key,value)} />
      </div>)}
      {achievements.isSuccess && <div className="profile-line">
        <div><strong>展示观影成就</strong><p>广场简介展示累计看完部数、成就总数和最多 {ACHIEVEMENT_PROFILE_LIMIT} 枚徽章，粉丝可见成就动态。贡献片单仅自己可见。</p></div>
        <Switch label="展示观影成就" checked={achievements.data.visible} disabled={busy}
          onChange={visible => void run(async () => {
            await friendsCall('achievement-update', { accountId:me.id, visible });
            await client.invalidateQueries({ queryKey:achievementStateKey(me.id), exact:true });
          })} />
      </div>}
    </div>}
    {section === '账号安全' && <div>
      <div className="profile-line">
        <div><strong>登录邮箱</strong><p>{setup ? profile.data?.email : '尚未绑定'}</p></div>
        <button type="button" className="btn-ghost" onClick={() => onSetup(profile.data?.email ?? null)} disabled={setup && !profile.isSuccess}>{setup ? '更改邮箱或密码' : '设置账号'}</button>
      </div>
      {!setup && <div className="profile-line"><strong>切换账号</strong><button type="button" className="btn-ghost" onClick={onLogin}>登录已有账号</button></div>}
      {setup && <button type="button" className="profile-line w-full" aria-expanded={seeDevices} onClick={() => setSeeDevices(!seeDevices)}>
        <strong>已登录设备</strong><Icon name="chevronRight" className={seeDevices ? 'w-4 h-4 rotate-90' : 'w-4 h-4'} /></button>}
    {seeDevices && (devices.isPending ? <p role="status" className="text-sm text-muted">正在读取设备…</p> : devices.isError
      ? <Problem text="暂时无法读取设备" retry={() => void devices.refetch()} />
      : <ul className="grid gap-2">{devices.data.devices.map(device => <li key={device.id} className="flex flex-wrap items-center gap-2 text-sm">
        <span>{device.name}{device.current ? ' · 当前设备' : ''}</span><Stamp at={device.seen} />
        {!device.current && <button type="button" className="btn-ghost ml-auto" disabled={busy} onClick={() => void run(async () => {
          await friendsCall('device-remove', { id: device.id }); await devices.refetch();
        })}>移除</button>}
      </li>)}</ul>)}
      <button type="button" className="mt-6 text-sm text-danger" disabled={busy} onClick={() => setup ? void run(onLogout) : setConfirmLogout(true)}>退出登录</button>
    {confirmLogout && <div className="flex flex-wrap items-center gap-2 text-sm">
      <span>这个 ID 尚未绑定邮箱，退出后无法找回。</span>
      <button type="button" className="btn-ghost text-danger" onClick={() => void run(onLogout)}>仍要退出</button>
      <button type="button" className="btn-ghost" onClick={() => setConfirmLogout(false)}>取消</button>
    </div>}
    </div>}
    {profile.isError && <Problem text="暂时无法读取账号资料" retry={() => void profile.refetch()} />}
    <Problem text={error} />
  </section>;
}
