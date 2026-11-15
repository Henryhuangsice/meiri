// 服务端检查：起一个独立服务器（数据放在临时目录），走一遍账号、记录、隐私、盲盒、喜欢、账号设置。
// 运行：npm test
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meiri-test-'));
process.env.MEIRI_DATA = dataDir;
process.env.MEIRI_SIGNUPS_PER_HOUR = '6';
const { apiMiddleware } = await import('../server/api.js');
const srv = http.createServer((req, res) => apiMiddleware(req, res, () => { res.statusCode = 404; res.end(); }));
await new Promise((r) => srv.listen(0, r));
const base = `http://localhost:${srv.address().port}`;

const jar = {};
async function call(who, method, url, body) {
  if (url === '/api/register' && body && !('agree' in body)) body = { ...body, agree: true };
  const r = await fetch(base + url, {
    method,
    headers: { ...(body && { 'Content-Type': 'application/json' }), ...(jar[who] && { Cookie: jar[who] }) },
    body: body && JSON.stringify(body),
  });
  const sc = r.headers.get('set-cookie');
  if (sc) jar[who] = sc.split(';')[0];
  const ct = r.headers.get('content-type') || '';
  return { s: r.status, b: ct.includes('json') ? await r.json() : await r.arrayBuffer() };
}
const results = [];
const check = (name, ok) => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}`);

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]).toString('base64');
const depth = { data: Buffer.alloc(4 * 3, 128).toString('base64'), w: 4, h: 3, source: 'heuristic' };
const entry = (extra) => ({ date: '2026-10-01', note: '测试', subject: '花', tags: ['秋'], palette: ['rgb(1,2,3)'], info: { lat: 31.2, lon: 121.4, camera: 'X' }, size: { w: 4, h: 3 }, photo: jpeg, depth, ...extra });

try {
  // ---- 基本信息 ----
  check('健康检查', (await call('x', 'GET', '/api/health')).b.ok === true);
  const cfg = (await call('x', 'GET', '/api/config')).b;
  check('配置里有举报原因、默认不要邀请码', cfg.inviteRequired === false && 'spam' in cfg.reportReasons);

  // ---- 账号 ----
  check('未同意协议不能注册', (await call('q', 'POST', '/api/register', { username: 'quinn', password: 'password123', agree: false })).s === 400);
  process.env.MEIRI_INVITE_CODE = 'hello2026';
  check('要邀请码时，配置会说明', (await call('x', 'GET', '/api/config')).b.inviteRequired === true);
  check('没有邀请码不能注册', (await call('q', 'POST', '/api/register', { username: 'quinn', password: 'password123' })).s === 403);
  check('邀请码错不能注册', (await call('q', 'POST', '/api/register', { username: 'quinn', password: 'password123', invite: 'nope' })).s === 403);
  check('邀请码对可以注册', (await call('q', 'POST', '/api/register', { username: 'quinn', password: 'password123', invite: ' hello2026 ' })).s === 200);
  delete process.env.MEIRI_INVITE_CODE;
  check('未登录 /me 为空', (await call('a', 'GET', '/api/me')).b.user === null);
  check('短密码被拒', (await call('a', 'POST', '/api/register', { username: 'alice', password: '123' })).s === 400);
  check('注册成功', (await call('a', 'POST', '/api/register', { username: 'alice', displayName: '爱丽丝', password: 'password123' })).s === 200);
  check('重复用户名被拒（不分大小写）', (await call('x', 'POST', '/api/register', { username: 'ALICE', password: 'password123' })).s === 409);
  check('注册后已登录', (await call('a', 'GET', '/api/me')).b.user?.displayName === '爱丽丝');

  // ---- 记录 ----
  check('未登录不能建记录', (await call('x', 'POST', '/api/entries', entry())).s === 401);
  const pub = await call('a', 'POST', '/api/entries', entry());
  check('建公开记录', pub.s === 201);
  const priv = await call('a', 'POST', '/api/entries', entry({ isPublic: false, note: '私密' }));
  check('建私密记录', priv.s === 201 && priv.b.entry.isPublic === false);
  check('非 JPEG 被拒', (await call('a', 'POST', '/api/entries', entry({ photo: Buffer.from('hello').toString('base64') }))).s === 400);
  check('景深尺寸不符被拒', (await call('a', 'POST', '/api/entries', entry({ depth: { ...depth, w: 5 } }))).s === 400);
  check('我的列表 2 条', (await call('a', 'GET', '/api/entries')).b.entries?.length === 2);
  check('自己能看到 GPS', (await call('a', 'GET', `/api/entries/${pub.b.entry.id}`)).b.entry.info.lat === 31.2);

  // ---- 隐私 ----
  await call('b', 'POST', '/api/register', { username: 'bob', password: 'password456' });
  const seenByBob = await call('b', 'GET', `/api/entries/${pub.b.entry.id}`);
  check('别人看不到 GPS', seenByBob.s === 200 && seenByBob.b.entry.info.lat === undefined && seenByBob.b.entry.info.camera === 'X');
  check('别人看不到私密记录', (await call('b', 'GET', `/api/entries/${priv.b.entry.id}`)).s === 404);
  check('别人拿不到私密照片', (await call('x', 'GET', `/api/photos/${priv.b.entry.id}`)).s === 404);
  check('访客能拿到公开照片', (await call('x', 'GET', `/api/photos/${pub.b.entry.id}`)).s === 200);
  check('别人不能删', (await call('b', 'DELETE', `/api/entries/${pub.b.entry.id}`)).s === 404);
  check('别人不能改公开状态', (await call('b', 'PATCH', `/api/entries/${priv.b.entry.id}`, { isPublic: true })).s === 404);

  // ---- 盲盒 ----
  const prof = await call('x', 'GET', '/api/u/alice');
  check('主页只数公开的', prof.b.total === 1 && prof.b.user.displayName === '爱丽丝');
  const d1 = await call('x', 'POST', '/api/u/alice/draw', { seen: [] });
  check('盲盒抽到公开记录且带景深', d1.b.entry?.id === pub.b.entry.id && d1.b.entry.depth?.w === 4 && d1.b.remaining === 0);
  check('盲盒里没有 GPS', d1.b.entry.info.lat === undefined);
  const d2 = await call('x', 'POST', '/api/u/alice/draw', { seen: [pub.b.entry.id], last: pub.b.entry.id });
  check('开完一轮会重新开始', d2.b.reset === true && d2.b.entry?.id === pub.b.entry.id);
  check('不存在的用户 404', (await call('x', 'GET', '/api/u/nobody')).s === 404);
  check('设为公开', (await call('a', 'PATCH', `/api/entries/${priv.b.entry.id}`, { isPublic: true })).b.entry?.isPublic === true);
  check('公开后主页 2 条', (await call('x', 'GET', '/api/u/alice')).b.total === 2);
  check('删除自己的', (await call('a', 'DELETE', `/api/entries/${priv.b.entry.id}`)).s === 200);
  check('删除后照片也没了', (await call('a', 'GET', `/api/photos/${priv.b.entry.id}`)).s === 404);

  // ---- 登录 ----
  check('错误密码', (await call('y', 'POST', '/api/login', { username: 'alice', password: 'wrong-pass' })).s === 401);
  check('正确密码登录（不分大小写）', (await call('y', 'POST', '/api/login', { username: 'Alice', password: 'password123' })).b.user?.username === 'alice');
  await call('y', 'POST', '/api/logout');
  check('退出后失效', (await call('y', 'GET', '/api/entries')).s === 401);
  let last;
  for (let i = 0; i < 9; i++) last = await call('z', 'POST', '/api/login', { username: 'bob', password: 'nope' });
  check('连续失败被限流', last.s === 429);
  check('识别接口需要登录', (await call('x', 'POST', '/api/describe', { image: 'x' })).s === 401);

  // ---- 喜欢 ----
  const pid = pub.b.entry.id;
  check('访客不能点喜欢', (await call('x', 'POST', `/api/entries/${pid}/like`)).s === 401);
  const lk = await call('b', 'POST', `/api/entries/${pid}/like`);
  check('别人可以点喜欢', lk.s === 200 && lk.b.likeCount === 1 && lk.b.liked === true);
  check('重复点不会多算', (await call('b', 'POST', `/api/entries/${pid}/like`)).b.likeCount === 1);
  check('不能给自己点', (await call('a', 'POST', `/api/entries/${pid}/like`)).s === 400);
  check('主人看到喜欢数', (await call('a', 'GET', `/api/entries/${pid}`)).b.entry.likeCount === 1);
  check('点过的人看到已喜欢', (await call('b', 'GET', `/api/entries/${pid}`)).b.entry.liked === true);
  check('取消喜欢', (await call('b', 'DELETE', `/api/entries/${pid}/like`)).b.likeCount === 0);
  await call('a', 'PATCH', `/api/entries/${pid}`, { isPublic: false });
  check('私密记录不能被点喜欢', (await call('b', 'POST', `/api/entries/${pid}/like`)).s === 404);
  await call('a', 'PATCH', `/api/entries/${pid}`, { isPublic: true });

  // ---- 举报 ----
  check('访客不能举报', (await call('x', 'POST', `/api/entries/${pid}/report`, { reason: 'spam' })).s === 401);
  check('不能举报自己', (await call('a', 'POST', `/api/entries/${pid}/report`, { reason: 'spam' })).s === 400);
  check('原因不对被拒', (await call('b', 'POST', `/api/entries/${pid}/report`, { reason: 'xx' })).s === 400);
  check('可以举报', (await call('b', 'POST', `/api/entries/${pid}/report`, { reason: 'spam' })).s === 200);
  await call('b', 'POST', `/api/entries/${pid}/report`, { reason: 'spam' }); // 同一个人重复举报只算一次
  await call('c1', 'POST', '/api/register', { username: 'carol', password: 'password123' });
  await call('c1', 'POST', `/api/entries/${pid}/report`, { reason: 'porn' });
  check('两人举报还不隐藏', (await call('x', 'GET', '/api/u/alice')).b.total === 1);
  await call('c2', 'POST', '/api/register', { username: 'dave', password: 'password123' });
  await call('c2', 'POST', `/api/entries/${pid}/report`, { reason: 'other' });
  check('三人举报后访客看不到', (await call('x', 'GET', '/api/u/alice')).b.total === 0
    && (await call('x', 'GET', `/api/entries/${pid}`)).s === 404
    && (await call('x', 'POST', '/api/u/alice/draw', { seen: [] })).b.entry === null);
  const own = (await call('a', 'GET', `/api/entries/${pid}`)).b.entry;
  check('主人还能看到，并知道被隐藏', own?.hidden === true);
  check('别人看不到“被隐藏”字段', !('hidden' in ((await call('a', 'GET', '/api/entries')).b.entries.find((e) => e.id !== pid) || {})));
  const { db } = await import('../server/db.js');
  db.prepare('UPDATE entries SET hidden = 0 WHERE id = ?').run(pid); // 相当于管理员 unhide
  db.prepare('DELETE FROM reports WHERE entry_id = ?').run(pid);
  check('取消隐藏后恢复', (await call('x', 'GET', '/api/u/alice')).b.total === 1);

  // ---- 用量上限 ----
  let lastUp;
  for (let i = 0; i < 21; i++) lastUp = await call('q', 'POST', '/api/entries', entry());
  check('每天新建条数有上限', lastUp.s === 429);

  // ---- 账号设置 ----
  check('改昵称', (await call('a', 'PATCH', '/api/me', { displayName: '新昵称' })).b.user?.displayName === '新昵称');
  check('空昵称被拒', (await call('a', 'PATCH', '/api/me', { displayName: '  ' })).s === 400);
  await call('a2', 'POST', '/api/login', { username: 'alice', password: 'password123' });
  check('当前密码错不能改', (await call('a', 'POST', '/api/me/password', { current: 'wrong', next: 'newpassword1' })).s === 403);
  check('新密码太短被拒', (await call('a', 'POST', '/api/me/password', { current: 'password123', next: 'short' })).s === 400);
  check('改密码成功', (await call('a', 'POST', '/api/me/password', { current: 'password123', next: 'newpassword1' })).s === 200);
  check('当前设备仍登录', (await call('a', 'GET', '/api/me')).b.user?.username === 'alice');
  check('其他设备被退出', (await call('a2', 'GET', '/api/me')).b.user === null);
  check('旧密码不能登录', (await call('a3', 'POST', '/api/login', { username: 'alice', password: 'password123' })).s === 401);
  check('新密码能登录', (await call('a3', 'POST', '/api/login', { username: 'alice', password: 'newpassword1' })).s === 200);

  // ---- 注销 ----
  check('注销要密码', (await call('a', 'POST', '/api/me/delete', { password: 'wrong' })).s === 403);
  check('注销成功', (await call('a', 'POST', '/api/me/delete', { password: 'newpassword1' })).s === 200);
  check('注销后照片没了', (await call('x', 'GET', `/api/photos/${pid}`)).s === 404);
  check('注销后照片文件也删了', !fs.existsSync(path.join(dataDir, 'photos', `${pid}.jpg`)));
  check('注销后主页没了', (await call('x', 'GET', '/api/u/alice')).s === 404);
  check('注销后其他设备也失效', (await call('a3', 'GET', '/api/me')).b.user === null);
  check('用户名可以重新注册', (await call('n', 'POST', '/api/register', { username: 'alice', password: 'password789' })).s === 200);
  check('同一 IP 注册太多次被限流', (await call('n2', 'POST', '/api/register', { username: 'erin', password: 'password789' })).s === 429);
} finally {
  srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(failed ? `\n${failed} 项失败` : `\n全部 ${results.length} 项通过`);
process.exitCode = failed ? 1 : 0;
