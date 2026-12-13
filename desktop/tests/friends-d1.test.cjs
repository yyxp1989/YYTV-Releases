const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const miniflare = process.env.YYTV_TEST_MINIFLARE;
const schema = fs.readFileSync(path.resolve(__dirname,'../friends-service/src/schema.sql'),'utf8');
const statements = schema.split(';').map(part => part.trim()).filter(Boolean);
test('the D1 candidate enforces the same schema and transaction invariants', { skip: !miniflare }, async t => {
  const { Miniflare } = require(path.resolve(miniflare));
  const mf = new Miniflare({
    host: '127.0.0.1', port: 0, telemetry: { enabled: false }, workers: [{
      config: {
        name: 'partners', compatibilityDate: '2026-12-01',
        manifest: { mainModule: 'probe.mjs', modules: {
          'probe.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("local D1 probe"); } };' },
        } },
        env: { DB: { type: 'd1', id: randomUUID() } },
      },
    }],
  });
  const local = new DatabaseSync(':memory:');
  local.exec('PRAGMA foreign_keys=ON');

  t.after(async () => { await mf.dispose(); local.close(); });
  const db = await mf.getD1Database('DB','partners');
  await db.batch(statements.map(sql => db.prepare(sql)));
  local.exec(schema);
  const metrics = await Promise.all([
    evaluate('D1 simulation', {
      first: (sql, ...args) => db.prepare(sql).bind(...args).first(),
      batch: entries => db.batch(entries.map(([sql,...args]) => db.prepare(sql).bind(...args))),
    }),
    evaluate('SQLite memory', {
      first: async (sql, ...args) => local.prepare(sql).get(...args),
      batch: async entries => {
        local.exec('BEGIN IMMEDIATE');
        try {
          const results = entries.map(([sql,...args]) => local.prepare(sql).run(...args));
          local.exec('COMMIT');
          return results;
        } catch (error) { local.exec('ROLLBACK'); throw error; }
      },
    }),
  ]);
  t.diagnostic(JSON.stringify(metrics));
});

async function evaluate(engine, db) {
  const start = performance.now();
  await db.batch(Array.from({length:51},(_,i) => ['INSERT INTO accounts(id,public_id,name) VALUES(?,?,?)','u'+i,'TEST'+i,'测试'+i]));
  const binds = await Promise.allSettled([0, 1].map(i => db.batch([
    ['UPDATE accounts SET email=? WHERE id=?', 'one@example.test','u'+i],
    ['INSERT INTO scopes VALUES(?,?)','bind'+i,'direct'],
  ])));
  assert.equal(binds.filter(result => result.status === 'fulfilled').length,1);
  assert.equal((await db.first('SELECT count(*) AS n FROM accounts WHERE email IS NOT NULL')).n,1);
  assert.equal((await db.first("SELECT count(*) AS n FROM scopes WHERE id LIKE 'bind%'")).n,1);

  await db.batch([
    ["INSERT INTO scopes VALUES('circle','circle')"],
    ["INSERT INTO circles(scope,public_id,name,about,approval,created) VALUES('circle','CIRCLE01','预览圈子','',0,0)"],
    ["INSERT INTO members(scope,account,role) VALUES('circle','u0','owner')"],
    ...Array.from({length:48},(_,i) => ["INSERT INTO members(scope,account) VALUES('circle',?)",'u'+(i+1)]),
  ]);
  await Promise.all([49,50].map(i => db.batch([
    ["INSERT INTO members(scope,account) SELECT 'circle',? WHERE (SELECT count(*) FROM members WHERE scope='circle')<50",'u'+i],
    ["INSERT INTO circle_requests SELECT 'circle',?,1 WHERE changes()=1",'u'+i],
  ])));
  assert.equal((await db.first("SELECT count(*) AS n FROM members WHERE scope='circle'")).n,50);
  assert.equal((await db.first("SELECT count(*) AS n FROM circle_requests WHERE scope='circle'")).n,1);

  await assert.rejects(db.batch([
    ["INSERT INTO threads VALUES('broken','circle','movie:1','{}')"],
    ["INSERT INTO notes(thread,author,text,at,request_id) VALUES('broken','unknown','',0,'1')"],
  ]));
  assert.equal((await db.first("SELECT count(*) AS n FROM threads WHERE id='broken'")).n,0);
  return {engine, elapsedMs:Math.round(performance.now()-start),
    checks:['schema', 'unique email rollback', '50 member cap under concurrent requests', 'conditional batch writes', 'failed note rolls back thread']};
}
