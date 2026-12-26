import sharePreview from '../src/share-preview.sql';
import shareIndex from '../src/share-index.sql';
import covers from '../../../src/lib/friends-cover-hosts.json';
import { DAY, MINUTE, bad, id, flag, missing, ok, person, random, selectPerson, text } from './db.mjs';
import { offerActive } from './social.mjs';

const kinds = ['movie','tv','anime','short'];
const isBook = kind => kind === 'book' || kind === 'comic';
const bookKey = work => JSON.stringify([work.title.toLowerCase(), (work.author || '').toLowerCase()]);
const states = ['watching','watched','following','shared'];
const providers = ['doubanId','bangumiId','imdbId'];
const numeric = value => typeof value === 'string' && /^\d{1,30}$/.test(value) && /[1-9]/.test(value);
const titleKey = work => work.title.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const beforeSeq = value => value == null ? Number.MAX_SAFE_INTEGER : sequence(value);
function sequence(value) {
  if (!Number.isSafeInteger(value) || value < 1) bad('列表位置无效');
  return value;
}

function parseWork(input) {
  if (!input || !kinds.includes(input.kind) && !isBook(input.kind)) bad('作品资料无效');
  const work = { kind:input.kind, title:text(input.title,200) };
  if (!work.title || /[\p{Cc}]/u.test(work.title)) bad('作品资料无效');
  if (isBook(work.kind)) {
    const author = text(input.author, 120, '');
    if (/[\p{Cc}]/u.test(author) || [...providers,'seriesId','year','season'].some(key => input[key] != null)) bad('书籍资料无效');
    if (author) work.author = author;
  }
  for (const [key,min,max] of [['year',1800,2200], ['season',1,200]]) {
    if (input[key] == null) continue;
    if (!Number.isInteger(input[key]) || input[key] < min || input[key] > max) bad('作品资料无效');
    work[key] = input[key];
  }
  for (const key of [...providers,'seriesId']) {
    if (input[key] == null) continue;
    const value = input[key];
    if (key === 'imdbId' ? typeof value !== 'string' || !value.startsWith('tt') || !numeric(value.slice(2)) : !numeric(value)) bad('作品资料无效');
    work[key] = value;
  }
  if (work.kind === 'short' && !work.seriesId) bad('作品资料无效');
  if (typeof input.cover === 'string' && input.cover.length <= 1200) {
    const url = URL.parse(input.cover);
    if (url?.protocol === 'https:' && !url.username && !url.password && !url.port &&
        covers.some(host=>url.hostname===host || url.hostname.endsWith('.'+host))) {
      url.hash = '';
      url.search = '';
      work.cover = url.href;
    }
  }
  return work;
}
function matches(left, right) {
  if (left.kind !== right.kind || left.season && right.season && left.season !== right.season) return false;
  if (isBook(left.kind)) return bookKey(left) === bookKey(right);
  if (left.kind === 'short') return left.seriesId === right.seriesId;
  let same = false;
  for (const key of providers) {
    if (!left[key] || !right[key]) continue;
    if (left[key] !== right[key]) return false;
    same = true;
  }
  return same && left.season === right.season || Boolean(left.year && left.year === right.year && titleKey(left) && titleKey(left) === titleKey(right));
}
function identity(work, requestId) {
  if (isBook(work.kind)) return work.kind + ':' + bookKey(work);
  if (work.kind === 'short') return 'short:' + work.seriesId;
  const provider = providers.find(key=>work[key]);
  const season = work.season ?? 0;
  if (provider) return `${work.kind}:${provider.slice(0,-2)}:${work[provider]}:${season}`;
  const title = titleKey(work);
  return work.year && title ? `${work.kind}:${work.year}:${season}:${title}` : `${work.kind}:unverified:${requestId}`;
}
const inScope = '(SELECT scope FROM members WHERE account=?1)';

export async function status(db, me, includeBooks) {
  const [summary, updates] = await Promise.all([
    db.first(`SELECT
      0 AS friends,
      (SELECT count(*) FROM circle_requests q JOIN members m ON m.scope=q.scope
        WHERE m.account=?1 AND m.role<>'member' AND m.muted=0)
        + (SELECT count(*) FROM circle_offers o WHERE o.recipient=?1 AND ${offerActive}) AS circles,
      EXISTS(SELECT 1 FROM members WHERE account=?1 AND finished_since IS NOT NULL) AS auto,
      EXISTS(SELECT 1 FROM account_links WHERE account=?1 AND kind='bind' AND expires>?2) AS pending,
      EXISTS(SELECT 1 FROM finished f JOIN threads t ON t.id=f.thread
        JOIN members m ON m.scope=t.scope AND m.account=?1 LEFT JOIN recent_reads r ON r.account=?1
        WHERE f.viewer<>?1 AND m.muted=0 AND f.id>max(m.joined_finished,coalesce(r.seq,0))) AS recent`,me.id,Date.now()),
    db.first(`WITH unread AS (
      SELECT s.kind,(n.status IS NULL AND EXISTS(SELECT 1 FROM notes mine
        WHERE mine.thread=t.id AND mine.author=?1 AND mine.status IS NOT NULL AND mine.deleted=0)) AS sent
      FROM members m JOIN scopes s ON s.id=m.scope JOIN threads t ON t.scope=m.scope
      JOIN notes n ON n.thread=t.id LEFT JOIN reads r ON r.thread=t.id AND r.reader=?1
      WHERE m.account=?1 AND (?2 OR json_extract(t.media,'$.kind') NOT IN ('book','comic'))
        AND n.deleted=0 AND n.author<>?1 AND n.seq>max(m.joined_seq,coalesce(r.seq,0))
        AND (s.kind='direct' OR (m.muted=0 AND (m.notify_all=1 OR (m.notify_share=1 AND n.status IS NOT NULL)
        OR (m.notify_reply=1 AND n.reply_to=?1))))
    ) SELECT count(*) FILTER (WHERE kind='direct' AND sent=0) AS received,
      count(*) FILTER (WHERE kind='direct' AND sent=1) AS sent,
      count(*) FILTER (WHERE kind='circle') AS circles FROM unread`,me.id,Number(includeBooks===true)),
  ]);
  const unreadBy = { received:updates.received,sent:updates.sent,circles:summary.circles+updates.circles,friends:summary.friends };
  return { account:person(me),setup:Boolean(me.password && me.email),pendingBinding:Boolean(summary.pending),
    auto:Boolean(summary.auto),recent:Boolean(summary.recent),unread:Object.values(unreadBy).reduce((sum,n)=>sum+n,0),unreadBy };
}

// Page queries return the cards, reactions and at most three recommender previews together.
const reactionColumns = `(SELECT json_group_object(kind,json_object('count',total,'mine',mine)) FROM (
  SELECT kind,count(*) AS total,max(account=?1) AS mine FROM reactions WHERE thread=t.id GROUP BY kind
)) AS reactions,(SELECT count(*) FROM finished WHERE thread=t.id) AS completed`;
function reactions(row) {
  const mapped = JSON.parse(row.reactions || '{}');
  return Object.fromEntries([
    ...['want','seen','tracking'].map(kind=>[kind,{ count:mapped[kind]?.count ?? 0,mine:Boolean(mapped[kind]?.mine) }]),
    ['completed', row.completed],
  ]);
}
const scopeName = `coalesce(c.name,m.alias,peer.name,CASE WHEN t.scope=?1 THEN '我的粉丝' ELSE (SELECT name FROM accounts WHERE id=t.scope) END,'') AS scope_name`;
const scopeJoins = `LEFT JOIN circles c ON c.scope=t.scope LEFT JOIN friendships fship ON fship.scope=t.scope
  LEFT JOIN accounts peer ON peer.id=CASE WHEN fship.lo=?1 THEN fship.hi ELSE fship.lo END`;
function page(rows, size, cursor) {
  const next = rows.length > size ? rows[size-1][cursor] : null;
  return { items:rows.slice(0,size), next };
}
async function feed(db, me, input) {
  const before = beforeSeq(input.before);
  if (input.view === 'finished') {
    const result = page(await db.all(`SELECT f.id,f.thread,t.scope,t.scope=f.viewer AS fans,t.media,f.at,${selectPerson.replace('a.id','a.id AS author')},
      c.name AS circle,${scopeName}
      FROM members m JOIN threads t ON t.scope=m.scope JOIN finished f ON f.thread=t.id
      JOIN accounts a ON a.id=f.viewer ${scopeJoins}
      WHERE m.account=?1 AND f.id<?2 AND (?3 IS NULL OR json_extract(t.media,'$.kind')=?3)
      AND (f.viewer=?1)=?4 ORDER BY f.id DESC LIMIT 19`,
      me,before,kinds.includes(input.kind)?input.kind:null,Number(input.mine===true)),18,'id');
    return { ...result,items:result.items.map(row=>({ id:row.id,threadId:row.thread,scopeId:row.scope,fans:Boolean(row.fans),work:JSON.parse(row.media),
      viewer:person({ ...row,id:row.author }),at:row.at,scopeName:row.scope_name,circle:row.circle })) };
  }
  const filter = new Map([
    ['received', "s.kind='direct' AND n.author<>?1"], ['posts','t.scope=?1 AND n.author=?1 AND n.status IS NOT NULL'], ['sent','n.author=?1'], ['circles',"s.kind='circle'"],
  ]).get(input.view);
  if (!filter) bad('此栏目不可用');
  const circleId = input.circleId == null ? null : id(input.circleId);
  const rows = await db.all(`WITH relevant AS (
      SELECT t.id,t.scope,t.media,n.seq,n.author,n.text,n.status,n.at,n.spoiler,m.joined_seq,m.alias,
        (SELECT max(last.seq) FROM notes last WHERE last.thread=t.id AND last.deleted=0) AS activity,
        coalesce(r.seq,0) AS read_seq,row_number() OVER (PARTITION BY t.id ORDER BY n.seq DESC) AS position
      FROM members m JOIN scopes s ON s.id=m.scope JOIN threads t ON t.scope=m.scope
      JOIN social_notes n ON n.thread=t.id AND n.deleted=0
        AND (n.status IS NOT NULL OR NOT EXISTS(SELECT 1 FROM notes base WHERE base.thread=t.id AND base.status IS NOT NULL AND base.deleted=0))
      LEFT JOIN reads r ON r.thread=t.id AND r.reader=?1
      WHERE m.account=?1 AND (?2 IS NULL OR t.scope=?2) AND (${filter})
        AND (?4 OR json_extract(t.media,'$.kind') NOT IN ('book','comic'))
    )
    SELECT t.*,preview.text AS caption,preview.spoiler AS caption_spoiler,a.public_id,a.name,a.avatar,c.name AS circle,${scopeName.replace('m.alias','t.alias')},
      (SELECT count(*) FROM notes q WHERE q.thread=t.id AND q.author<>?1 AND q.deleted=0 AND q.seq>max(t.joined_seq,t.read_seq)) AS unread,
      CASE WHEN c.scope IS NOT NULL THEN (SELECT count(DISTINCT author) FROM notes q
        WHERE q.thread=t.id AND q.status IS NOT NULL AND q.deleted=0) ELSE 1 END AS recommendations,
      CASE WHEN c.scope IS NOT NULL THEN (SELECT json_group_array(json_object('id',u.id,'publicId',u.public_id,'name',u.name,'avatar',NULL))
        FROM (SELECT a.id,a.public_id,a.name,max(q.seq) AS latest FROM notes q JOIN accounts a ON a.id=q.author
          WHERE q.thread=t.id AND q.status IS NOT NULL AND q.deleted=0 GROUP BY q.author ORDER BY latest DESC LIMIT 3) u) ELSE '[]' END AS people,
      ${reactionColumns}
    FROM relevant t JOIN accounts a ON a.id=t.author ${scopeJoins} ${sharePreview}
    WHERE t.position=1 AND t.activity<?3 ORDER BY t.activity DESC LIMIT 19`,me,circleId,before,Number(input.includeBooks===true));
  const result = page(rows,18,'activity');
  return { ...result,items:result.items.map(row=>({
    id:row.id,scopeId:row.scope,circle:row.circle,scopeName:row.scope_name,work:JSON.parse(row.media),
    author:person({ ...row,id:row.author }),text:row.caption ?? row.text,status:row.status,at:row.at,spoiler:Boolean(row.caption_spoiler ?? row.spoiler),unread:row.unread,
    recommenders:JSON.parse(row.people),recommendationCount:row.recommendations,reactions:row.circle ? reactions(row) : null,
  })) };
}

export async function rank(db, scope, me, input) {
  const mode = new Map([['week',[7,'popular']],['month',[30,'popular']],['recommended',[0,'recommended']],['completed',[0,'completed']]]).get(input.mode);
  if (!mode) bad('榜单类型无效');
  const since = mode[0] ? Date.now() - mode[0]*DAY : 0;
  const rows = await db.all(`WITH activity AS (
    SELECT t.id,n.author AS person,n.at,CASE WHEN n.status IS NULL THEN 'note' ELSE 'recommended' END AS kind
      FROM threads t JOIN notes n ON n.thread=t.id WHERE t.scope=?2 AND n.deleted=0 AND n.at>=?3
    UNION ALL SELECT t.id,f.viewer,f.at,'completed' FROM threads t JOIN finished f ON f.thread=t.id WHERE t.scope=?2 AND f.at>=?3
    UNION ALL SELECT t.id,r.account,r.at,'reaction' FROM threads t JOIN reactions r ON r.thread=t.id WHERE t.scope=?2 AND r.at>=?3
    ) SELECT t.id,t.media,count(DISTINCT e.person) AS score,${reactionColumns}
    FROM activity e JOIN threads t ON t.id=e.id WHERE (?4='popular' OR e.kind=?4)
    GROUP BY t.id,t.media ORDER BY score DESC,max(e.at) DESC,t.id LIMIT 30`,me,scope,since,mode[1]);
  return { items:rows.map(row=>({ threadId:row.id,work:JSON.parse(row.media),count:row.score,reactions:reactions(row) })) };
}

function recipients(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) bad('请选择 1～20 个分享对象');
  const selected = new Map();
  for (const target of value) {
    if (!target || !['friend','circle','fans'].includes(target.kind)) bad('分享对象类型无效');
    selected.set(target.kind + ':' + id(target.id), { kind:target.kind, id:target.id });
  }
  return [...selected.values()];
}
async function targetScopes(db, me, targets) {
  const rows = await db.all(`SELECT scope,'friend' AS kind,CASE WHEN lo=?1 THEN hi ELSE lo END AS target
    FROM friendships WHERE lo=?1 OR hi=?1 UNION ALL SELECT c.scope,'circle',c.scope
    FROM members m JOIN circles c ON c.scope=m.scope WHERE m.account=?1`,me);
  const byTarget = new Map(rows.map(row=>[row.kind+':'+row.target,row.scope]));
  byTarget.set('fans:'+me,me);
  return targets.map(target=>({ ...target,scope:byTarget.get(target.kind+':'+target.id) }));
}
async function share(db, me, action, input) {
  const requestId = id(input.requestId);
  const work = parseWork(input.work);
  const now = Date.now();
  const recommend = action === 'share';
  const state = recommend ? input.status : null;
  if (isBook(work.kind) && (state !== 'shared' || !Array.isArray(input.targets) || input.targets.some(target => target?.kind !== 'fans'))) bad('书籍仅支持分享给粉丝');
  if (recommend && !states.includes(state)) bad('观看状态无效');
  const note = recommend ? text(input.text,300,'') : '';
  const finished = !recommend || state==='watched' && input.includeFinished===true;
  const mediaKey = identity(work,requestId);
  const media = JSON.stringify(work);
  const kind = recommend ? 'share' : 'finished';
  const automatic = action==='finished-auto';
  let targets;
  if (automatic) {
    if (!Number.isSafeInteger(input.at) || input.at > now+MINUTE || input.at < now-DAY) bad('观看时间已过期');
    targets = await db.all('SELECT scope FROM members WHERE account=? AND finished_since<=? AND scope NOT IN (SELECT scope FROM circles)',me,input.at);
  } else {
    targets = await targetScopes(db,me,recipients(input.targets));
  }
  const scopes = [...new Set(targets.map(target=>target.scope).filter(Boolean))];
  if (scopes.length) {
    const database = await db.all(`SELECT t.id,t.scope,t.media_key,t.media FROM threads t WHERE
      t.scope IN (SELECT value FROM json_each(?1)) AND (t.media_key=?2 OR
      json_extract(media,'$.kind')=json_extract(?3,'$.kind') AND (
        json_extract(media,'$.doubanId')=json_extract(?3,'$.doubanId') OR
        json_extract(media,'$.bangumiId')=json_extract(?3,'$.bangumiId') OR
        json_extract(media,'$.imdbId')=json_extract(?3,'$.imdbId') OR
        json_extract(media,'$.year')=json_extract(?3,'$.year')))`,JSON.stringify(scopes),mediaKey,media);
    const delivered = await db.all(`SELECT scope FROM deliveries WHERE sender=? AND request_id=? AND kind=?`,me,requestId,kind);
    const done = new Set(delivered.map(row=>row.scope));
    for (const scope of scopes) {
      if (done.has(scope)) continue;
      const choices = database.filter(row=>row.scope===scope);
      const similar = choices.filter(row=>matches(work,JSON.parse(row.media)));
      const current = choices.find(row=>row.media_key===mediaKey) ?? (similar.length===1 ? similar[0] : null);
      const thread = current?.id ?? random();
      db.run('INSERT INTO deliveries VALUES(?,?,?,?,?)',me,scope,requestId,kind,now);
      if (current) db.run('UPDATE threads SET media=? WHERE id=?',JSON.stringify({ ...JSON.parse(current.media),...work }),thread);
      else db.run('INSERT INTO threads VALUES(?,?,?,?)',thread,scope,mediaKey,media);
      if (recommend && scope === me && current) {
        const old = await db.first('SELECT seq FROM notes WHERE thread=? AND author=? AND status IS NOT NULL AND deleted=0',thread,me);
        if (old) continue;
      }
      if (recommend) {
        db.run(`INSERT INTO notes(thread,author,text,status,at,request_id,spoiler) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(thread,author,request_id) DO NOTHING`,thread,me,note,state,now,requestId,Number(input.spoiler===true));
        if (state==='following') db.run(`INSERT OR IGNORE INTO reactions
          SELECT ?1,?2,'tracking',?4,1 FROM members m JOIN circles c ON c.scope=m.scope
          WHERE c.scope=?3 AND m.account=?2 AND m.tracking=1`,thread,me,scope,now);
      }
      if (finished) db.run('INSERT OR IGNORE INTO finished(thread,viewer,at) VALUES(?,?,?)',thread,me,now);
    }
  }
  if (automatic) return ok();
  return { results:targets.map(({kind,id:target,scope})=>({ kind,id:target,...(!scope && {error:'该内容已不可用'}) })) };
}

async function thread(db, me, action, input) {
  const threadId = id(input.threadId);
  const current = await db.first(`SELECT t.media,t.scope,s.kind,m.role FROM threads t JOIN scopes s ON s.id=t.scope
    JOIN members m ON m.scope=t.scope WHERE t.id=? AND m.account=?`,threadId,me);
  if (!current) missing();
  if (action === 'share-edit' || action === 'share-remove') {
    if (current.scope !== me || !(await db.first('SELECT seq FROM notes WHERE thread=? AND author=? AND status IS NOT NULL AND deleted=0',threadId,me))) missing();
    if (action === 'share-edit') {
      db.run('UPDATE notes SET text=? WHERE seq=(SELECT max(seq) FROM notes WHERE thread=? AND author=? AND status IS NOT NULL AND deleted=0)',text(input.text,300),threadId,me);
    } else {
      db.run('DELETE FROM notes WHERE thread=?',threadId);
      db.run('DELETE FROM threads WHERE id=? AND NOT EXISTS(SELECT 1 FROM finished WHERE thread=?)',threadId,threadId);
    }
    return ok();
  }
  const circle = current.kind === 'circle';
  const moderator = circle && current.role !== 'member';
  const now = Date.now();
  switch (action) {
    case 'thread': {
      const rows = await db.all(`SELECT ${selectPerson},n.seq,n.text,n.status,n.at,n.spoiler,peer.name AS reply
        FROM social_notes n JOIN accounts a ON a.id=n.author LEFT JOIN accounts peer ON peer.id=n.reply_to
        WHERE n.thread=? AND n.deleted=0 AND n.seq<? ORDER BY n.seq DESC LIMIT 41`,threadId,beforeSeq(input.before));
      const result = page(rows,40,'seq');
      return { work:JSON.parse(current.media),moderator,next:result.next,
        notes:result.items.reverse().map(row=>({ id:row.seq,author:person(row),text:row.text,status:row.status,
          at:row.at,spoiler:Boolean(row.spoiler),replyName:row.reply })) };
    }
    case 'note': {
      const note = text(input.text,300);
      if (!note) bad('请输入留言');
      const reply = input.replyTo == null ? null : await db.first('SELECT author FROM notes WHERE thread=? AND seq=? AND deleted=0',threadId,sequence(input.replyTo));
      if (input.replyTo != null && !reply) missing();
      db.run(`INSERT INTO notes(thread,author,text,at,request_id,spoiler,reply_to) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(thread,author,request_id) DO NOTHING`,threadId,me,note,now,id(input.requestId),Number(input.spoiler===true),reply?.author??null);
      break;
    }
    case 'note-delete': {
      const seq = sequence(input.noteId);
      if (!await db.first('SELECT 1 FROM notes WHERE thread=? AND seq=? AND (author=? OR ?=1)',threadId,seq,me,Number(moderator))) missing();
      db.run("UPDATE notes SET deleted=1,text='' WHERE thread=? AND seq=?",threadId,seq);
      break;
    }
    case 'read':
      db.run(`INSERT INTO reads(thread,reader,seq) VALUES(?1,?2,coalesce((SELECT max(seq) FROM notes WHERE thread=?1 AND seq<=?3),0))
        ON CONFLICT(thread,reader) DO UPDATE SET seq=max(seq,excluded.seq)`,threadId,me,sequence(input.through));
      break;
    case 'finished-remove':
      db.run('DELETE FROM finished WHERE thread=? AND viewer=?',threadId,me);
      break;
    case 'react': {
      if (!circle) missing();
      const kind = input.kind;
      if (!['want','seen','tracking'].includes(kind)) bad('无效的互动类型');
      const enabled = flag(input.enabled);
      const counts = reactions(await db.first(`SELECT ${reactionColumns} FROM threads t WHERE t.id=?2`,me,threadId));
      if (enabled) db.run(`INSERT INTO reactions VALUES(?,?,?,?,0) ON CONFLICT(thread,account,kind) DO UPDATE SET automatic=0`,threadId,me,kind,now);
      else db.run('DELETE FROM reactions WHERE thread=? AND account=? AND kind=?',threadId,me,kind);
      counts[kind] = { mine:enabled,count:counts[kind].count + Number(enabled) - Number(counts[kind].mine) };
      return counts;
    }
    default: missing();
  }
  return ok();
}

export function content(db, me, action, input) {
  if (action === 'share-index') return db.all(shareIndex,me,Number(input.includeBooks===true)).then(rows=>({items:rows.map(row=>({id:row.id,work:JSON.parse(row.work)}))}));
  if (action === 'feed') return feed(db,me,input);
  if (['share','finished','finished-auto'].includes(action)) return share(db,me,action,input);
  if (action === 'recent-read') {
    db.run(`INSERT INTO recent_reads(account,seq) VALUES(?1,coalesce(
      (SELECT max(f.id) FROM finished f JOIN threads t ON t.id=f.thread
        WHERE t.scope IN ${inScope} AND f.id<=?2 AND f.viewer<>?1),0))
      ON CONFLICT(account) DO UPDATE SET seq=max(seq,excluded.seq)`,me,sequence(input.through));
    return ok();
  }
  return thread(db,me,action,input);
}
