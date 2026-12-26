const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicJSON } = require('./updater.cjs');

function normalizeNotice(value, native = false) {
  if (!value || typeof value.id !== 'string' || !value.id.trim() || value.id.length > 512 || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 200) throw new Error('无效的关注通知');
  const a = value.availability;
  if (!a || !(['episodes', 'feature', 'pv', 'unknown'].includes(a.state) || native && a.state === 'online')) throw new Error('无效的资源状态');
  if (a.state === 'episodes' && (!Number.isSafeInteger(a.latestEpisode) || a.latestEpisode < 1 || a.latestEpisode > 1_000_000)) throw new Error('无效的更新集数');
  if (a.previewLabels !== undefined && (!Array.isArray(a.previewLabels) || a.previewLabels.length > 100 || a.previewLabels.some(label => typeof label !== 'string' || label.length > 128))) throw new Error('无效的预告标签');
  return { id: value.id, title: value.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim(), availability: {
    state: a.state,
    ...(a.state === 'episodes' ? { latestEpisode: a.latestEpisode, completed: a.completed === true } : {}),
    ...(a.state === 'pv' ? { previewLabels: [...new Set(a.previewLabels || [])].sort() } : {}),
  } };
}

function truncateBytes(value, max) {
  let result = '';
  for (const character of value) { if (Buffer.byteLength(result + character) > max - 3) return result + '…'; result += character; }
  return result;
}
function noticeBody(notice) {
  const a = notice.availability;
  const update = a.state === 'episodes' ? `${a.completed ? '已完结，更新至' : '更新至'}第 ${a.latestEpisode} 集` : a.state === 'feature' ? '已有正片资源' : a.state === 'pv' ? '有新的 PV / 预告' : a.state === 'online' ? '预约的短剧已上线' : '发现新资源';
  return truncateBytes(`《${notice.title}》${update}，点击查看`, 200);
}
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Native notifications accept only trusted, bounded follow data; the ledger stores hashes, not titles. */
class FollowNotifications {
  constructor({ userData, NotificationClass, onOpen, log = () => {} }) {
    Object.assign(this, { NotificationClass, onOpen, log });
    this.file = path.join(userData, 'Notifications', 'follows.json');
    this.ledger = new Map(); this.active = new Map(); this.queue = Promise.resolve();
    this.loaded = fs.readFile(this.file, 'utf8').then(text => {
      const rows = JSON.parse(text);
      if (Array.isArray(rows)) for (const row of rows.slice(-1000)) if (/^[a-f0-9]{64}$/.test(row.key) && /^[a-f0-9]{64}$/.test(row.fingerprint) && Number.isFinite(row.at)) this.ledger.set(row.key, row);
    }).catch(() => {});
  }
  serialize(action) { const result = this.queue.then(action); this.queue = result.catch(() => {}); return result; }
  persist() {
    return this.serialize(async () => {
      const rows = [...this.ledger.values()].sort((a,b) => a.at - b.at).slice(-1000);
      this.ledger = new Map(rows.map(row => [row.key, row]));
      await atomicJSON(this.file, rows);
    }).catch(() => this.log('Follow notification history could not be saved.'));
  }
  async notify(values, accountScope = '') {
    if (!Array.isArray(values) || values.length > 64) throw new Error('无效的关注通知批次');
    const notices = values.map(value => normalizeNotice(value, !!accountScope));
    return this.serialize(async () => {
      await this.loaded;
      const supported = this.NotificationClass.isSupported(); let submitted = 0;
      if (!supported) return { submitted, supported };
      for (const notice of notices) {
        const fingerprint = digest(notice.availability), key = digest(accountScope ? [accountScope, notice.id, fingerprint] : [notice.id, fingerprint]), activeKey = key;
        if (this.ledger.has(key) || this.active.has(activeKey)) continue;
        const notification = new this.NotificationClass({ id: `yytv-follow-${activeKey}`, groupId: 'yytv-follow-updates', title: 'YYTV · 关注更新', body: noticeBody(notice), silent: true });
        this.active.set(activeKey, notification);
        notification.on('click', () => this.onOpen(notice.id));
        notification.once('show', () => { this.ledger.set(key, { key, fingerprint, at: Date.now() }); void this.persist(); });
        notification.once('close', () => this.active.delete(activeKey));
        notification.once('failed', () => { this.active.delete(activeKey); this.log('macOS did not accept a follow notification; check YYTV notification permissions.'); });
        try { notification.show(); submitted++; }
        catch { this.active.delete(activeKey); this.log('Follow notification could not be submitted.'); }
      }
      return { submitted, supported };
    });
  }
  async flush() { await this.loaded; await this.queue; }
}

module.exports = { FollowNotifications, normalizeNotice, noticeBody };
