// 所有 /api/* 接口。开发时挂在 Vite 上，上线时由 server/index.js 提供。
import crypto from 'node:crypto';
import fs from 'node:fs';
import { db, photoPath } from './db.js';
import * as auth from './auth.js';
import { HttpError, send, readJson, rateLimiter } from './http.js';

const ENTRY_BODY_LIMIT = 8 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{16}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RGB_RE = /^rgb\(\d{1,3},\d{1,3},\d{1,3}\)$/;
const DEPTH_SOURCES = new Set(['model', 'heuristic', 'demo']);

// ---- 体验版的用量上限（可用环境变量调整） ----
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const DAILY_UPLOADS = num(process.env.MEIRI_DAILY_UPLOADS, 20);   // 每人每 24 小时最多新建几条
const MAX_ENTRIES = num(process.env.MEIRI_MAX_ENTRIES, 300);      // 每人最多存几条
const REPORT_HIDE = num(process.env.MEIRI_REPORT_HIDE, 3);        // 几个人举报后自动隐藏
export const REPORT_REASONS = { spam: '广告或垃圾信息', porn: '色情低俗', violence: '暴力或令人不适', privacy: '侵犯他人隐私', other: '其他' };
const reportLimit = rateLimiter(30, 24 * 3600 * 1000, '今天举报次数太多了');

const str = (v, max) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return [...s].slice(0, max).join('');
};

/** 把数据库里的一行转成前端用的记录。别人看你的记录时，不给出 GPS 坐标 */
function toEntry(row, viewerId, withDepth) {
  const mine = row.user_id === viewerId;
  const info = JSON.parse(row.info);
  if (!mine) { delete info.lat; delete info.lon; }
  const e = {
    id: row.id,
    date: row.date,
    note: row.note,
    subject: row.subject,
    tags: JSON.parse(row.tags),
    info,
    palette: JSON.parse(row.palette),
    size: row.size ? JSON.parse(row.size) : null,
    isPublic: Boolean(row.is_public),
    mine,
    ...(mine && row.hidden ? { hidden: true } : {}),
    createdAt: row.created_at,
    photoUrl: `/api/photos/${row.id}`,
    likeCount: db.prepare('SELECT COUNT(*) AS n FROM likes WHERE entry_id = ?').get(row.id).n,
    liked: viewerId != null && Boolean(db.prepare('SELECT 1 FROM likes WHERE entry_id = ? AND user_id = ?').get(row.id, viewerId)),
  };
  if (withDepth) {
    e.depth = { data: Buffer.from(row.depth).toString('base64'), w: row.depth_w, h: row.depth_h, source: row.depth_source };
  }
  return e;
}

/** 只留下认识的 EXIF 字段，防止任意内容写进数据库 */
function cleanInfo(info) {
  const out = {};
  if (!info || typeof info !== 'object') return out;
  if (typeof info.takenAt === 'string' && !Number.isNaN(Date.parse(info.takenAt))) out.takenAt = info.takenAt;
  if (Number.isFinite(info.lat) && Number.isFinite(info.lon) && Math.abs(info.lat) <= 90 && Math.abs(info.lon) <= 180) {
    out.lat = info.lat;
    out.lon = info.lon;
  }
  for (const k of ['camera', 'lens', 'settings']) if (typeof info[k] === 'string') out[k] = str(info[k], 80);
  return out;
}

function decodeBase64(v, what) {
  if (typeof v !== 'string' || !v) throw new HttpError(400, `缺少${what}`);
  return Buffer.from(v, 'base64');
}

function checkQuota(user) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM entries WHERE user_id = ?').get(user.id);
  if (n >= MAX_ENTRIES) throw new HttpError(403, `体验版每人最多保存 ${MAX_ENTRIES} 条记录`);
  const { d } = db.prepare('SELECT COUNT(*) AS d FROM entries WHERE user_id = ? AND created_at > ?').get(user.id, Date.now() - 864e5);
  if (d >= DAILY_UPLOADS) throw new HttpError(429, `24 小时内最多记录 ${DAILY_UPLOADS} 条，明天再来吧`);
}

function createEntry(user, body) {
  checkQuota(user);
  const date = DATE_RE.test(body.date) ? body.date : null;
  if (!date) throw new HttpError(400, '日期格式不对');

  const photo = decodeBase64(body.photo, '照片');
  if (photo.length > 5 * 1024 * 1024) throw new HttpError(413, '照片太大');
  if (photo[0] !== 0xff || photo[1] !== 0xd8) throw new HttpError(400, '照片需要是 JPEG');

  const d = body.depth || {};
  const depth = decodeBase64(d.data, '景深数据');
  const w = Number(d.w), h = Number(d.h);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 1024 || h > 1024 || depth.length !== w * h) {
    throw new HttpError(400, '景深数据不完整');
  }
  const source = DEPTH_SOURCES.has(d.source) ? d.source : 'heuristic';

  const tags = Array.isArray(body.tags) ? [...new Set(body.tags.map((t) => str(t, 10)).filter(Boolean))].slice(0, 12) : [];
  const palette = Array.isArray(body.palette) ? body.palette.filter((c) => typeof c === 'string' && RGB_RE.test(c)).slice(0, 8) : [];
  const size = body.size && Number.isInteger(body.size.w) && Number.isInteger(body.size.h) ? { w: body.size.w, h: body.size.h } : null;

  const id = crypto.randomBytes(12).toString('base64url');
  fs.writeFileSync(photoPath(id), photo);
  try {
    db.prepare(`INSERT INTO entries
      (id, user_id, date, note, subject, tags, info, palette, size, depth, depth_w, depth_h, depth_source, is_public, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, user.id, date, str(body.note, 300), str(body.subject, 20), JSON.stringify(tags),
      JSON.stringify(cleanInfo(body.info)), JSON.stringify(palette), size ? JSON.stringify(size) : null,
      depth, w, h, source, body.isPublic === false ? 0 : 1, Date.now(),
    );
  } catch (e) {
    fs.rmSync(photoPath(id), { force: true });
    throw e;
  }
  return id;
}

const entryRow = (id) => (ID_RE.test(id) ? db.prepare('SELECT * FROM entries WHERE id = ?').get(id) : null);

/** 能看这条记录吗：自己的都能看，别人的只能看公开且没被举报隐藏的 */
function visibleRow(id, viewer) {
  const row = entryRow(id);
  if (!row || (row.user_id !== viewer?.id && (!row.is_public || row.hidden))) throw new HttpError(404, '找不到这条记录');
  return row;
}

function ownRow(id, user) {
  const row = entryRow(id);
  if (!row || row.user_id !== user.id) throw new HttpError(404, '找不到这条记录');
  return row;
}

const findUser = (name) => db.prepare('SELECT id, username, display_name FROM users WHERE username = ?').get(name);

/** 盲盒：从某人公开的记录里抽一条。访客只拿到抽中的这一条，看不到完整列表 */
function draw(owner, viewer, body) {
  const ids = db.prepare('SELECT id FROM entries WHERE user_id = ? AND is_public = 1 AND hidden = 0').all(owner.id).map((r) => r.id);
  if (!ids.length) return { entry: null, total: 0, remaining: 0, reset: false };
  const seen = new Set(Array.isArray(body.seen) ? body.seen.filter((s) => typeof s === 'string').slice(0, 10000) : []);
  let pool = ids.filter((id) => !seen.has(id));
  let reset = false;
  if (!pool.length) {
    // 全部开过一轮了，重新开始；尽量别让新一轮的第一张和上一张相同
    reset = true;
    pool = ids.length > 1 ? ids.filter((id) => id !== body.last) : ids;
  }
  const pick = pool[crypto.randomInt(pool.length)];
  return { entry: toEntry(entryRow(pick), viewer?.id, true), total: ids.length, remaining: pool.length - 1, reset };
}

async function route(req, res, path) {
  const m = req.method;
  let p;

  // ---- 基本信息 ----
  if (path === '/api/health' && m === 'GET') return send(res, 200, { ok: true });
  if (path === '/api/config' && m === 'GET') {
    return send(res, 200, { inviteRequired: auth.inviteRequired(), reportReasons: REPORT_REASONS, dailyUploads: DAILY_UPLOADS, maxEntries: MAX_ENTRIES });
  }

  // ---- 账号 ----
  if (path === '/api/me' && m === 'GET') {
    const u = auth.currentUser(req);
    return send(res, 200, { user: u ? auth.publicUser(u) : null });
  }
  if (path === '/api/register' && m === 'POST') {
    return send(res, 200, { user: await auth.register(req, res, await readJson(req, 4096)) });
  }
  if (path === '/api/login' && m === 'POST') {
    return send(res, 200, { user: await auth.login(req, res, await readJson(req, 4096)) });
  }
  if (path === '/api/me' && m === 'PATCH') {
    const u = auth.requireUser(req);
    return send(res, 200, { user: auth.updateProfile(u, await readJson(req, 4096)) });
  }
  if (path === '/api/me/password' && m === 'POST') {
    const u = auth.requireUser(req);
    await auth.changePassword(req, res, u, await readJson(req, 4096));
    return send(res, 200, { ok: true });
  }
  if (path === '/api/me/delete' && m === 'POST') {
    const u = auth.requireUser(req);
    const ids = await auth.deleteAccount(req, res, u, await readJson(req, 4096));
    for (const id of ids) fs.rmSync(photoPath(id), { force: true });
    return send(res, 200, { ok: true });
  }
  if (path === '/api/logout' && m === 'POST') {
    auth.logout(req, res);
    return send(res, 200, { ok: true });
  }

  // ---- 我的记录 ----
  if (path === '/api/entries' && m === 'GET') {
    const u = auth.requireUser(req);
    const rows = db.prepare('SELECT * FROM entries WHERE user_id = ? ORDER BY date DESC, created_at DESC').all(u.id);
    return send(res, 200, { entries: rows.map((r) => toEntry(r, u.id, false)) });
  }
  if (path === '/api/entries' && m === 'POST') {
    const u = auth.requireUser(req);
    const id = createEntry(u, await readJson(req, ENTRY_BODY_LIMIT));
    return send(res, 201, { entry: toEntry(entryRow(id), u.id, true) });
  }
  if ((p = path.match(/^\/api\/entries\/([^/]+)$/))) {
    const id = p[1];
    if (m === 'GET') {
      const viewer = auth.currentUser(req);
      return send(res, 200, { entry: toEntry(visibleRow(id, viewer), viewer?.id, true) });
    }
    if (m === 'PATCH') {
      const u = auth.requireUser(req);
      ownRow(id, u);
      const body = await readJson(req, 4096);
      if (typeof body.isPublic === 'boolean') db.prepare('UPDATE entries SET is_public = ? WHERE id = ?').run(body.isPublic ? 1 : 0, id);
      return send(res, 200, { entry: toEntry(entryRow(id), u.id, false) });
    }
    if (m === 'DELETE') {
      const u = auth.requireUser(req);
      ownRow(id, u);
      db.prepare('DELETE FROM entries WHERE id = ?').run(id);
      fs.rmSync(photoPath(id), { force: true });
      return send(res, 200, { ok: true });
    }
  }

  // ---- 喜欢：登录后才能点，只能点能看到的、别人的记录 ----
  if ((p = path.match(/^\/api\/entries\/([^/]+)\/like$/)) && (m === 'POST' || m === 'DELETE')) {
    const u = auth.requireUser(req);
    const row = visibleRow(p[1], u);
    if (row.user_id === u.id) throw new HttpError(400, '不能给自己点喜欢');
    if (m === 'POST') db.prepare('INSERT OR IGNORE INTO likes (entry_id, user_id, created_at) VALUES (?, ?, ?)').run(row.id, u.id, Date.now());
    else db.prepare('DELETE FROM likes WHERE entry_id = ? AND user_id = ?').run(row.id, u.id);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM likes WHERE entry_id = ?').get(row.id);
    return send(res, 200, { liked: m === 'POST', likeCount: n });
  }

  // ---- 举报：登录后才能举报别人的公开记录；够多人举报就先自动隐藏，等管理员处理 ----
  if ((p = path.match(/^\/api\/entries\/([^/]+)\/report$/)) && m === 'POST') {
    const u = auth.requireUser(req);
    const row = visibleRow(p[1], u);
    if (row.user_id === u.id) throw new HttpError(400, '不能举报自己');
    const body = await readJson(req, 4096);
    if (!Object.hasOwn(REPORT_REASONS, body.reason)) throw new HttpError(400, '请选择举报原因');
    reportLimit.check(u.id);
    const r = db.prepare('INSERT OR IGNORE INTO reports (entry_id, user_id, reason, created_at) VALUES (?, ?, ?, ?)')
      .run(row.id, u.id, body.reason, Date.now());
    if (r.changes) reportLimit.hit(u.id);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM reports WHERE entry_id = ?').get(row.id);
    if (n >= REPORT_HIDE) db.prepare('UPDATE entries SET hidden = 1 WHERE id = ?').run(row.id);
    return send(res, 200, { ok: true });
  }

  // ---- 照片文件 ----
  if ((p = path.match(/^\/api\/photos\/([^/]+)$/)) && m === 'GET') {
    const row = visibleRow(p[1], auth.currentUser(req));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    fs.createReadStream(photoPath(row.id)).on('error', () => res.destroy()).pipe(res);
    return;
  }

  // ---- 别人的主页：盲盒 ----
  if ((p = path.match(/^\/api\/u\/([^/]+)(\/draw)?$/))) {
    const owner = findUser(decodeURIComponent(p[1]));
    if (!owner) throw new HttpError(404, '没有这个用户');
    const viewer = auth.currentUser(req);
    if (!p[2] && m === 'GET') {
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM entries WHERE user_id = ? AND is_public = 1 AND hidden = 0').get(owner.id);
      return send(res, 200, { user: auth.publicUser(owner), total: n, isMe: viewer?.id === owner.id });
    }
    if (p[2] && m === 'POST') return send(res, 200, draw(owner, viewer, await readJson(req, 512 * 1024)));
  }

  // ---- 识别照片内容（会产生 API 费用，只给登录用户用） ----
  if (path === '/api/describe') {
    if (m === 'POST') auth.requireUser(req);
    const { handler } = await import('./describe.js');
    return handler(req, res);
  }

  throw new HttpError(404, '没有这个接口');
}

/** connect 风格中间件：不是 /api/ 开头的请求交给下一个处理 */
export async function apiMiddleware(req, res, next) {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (!path.startsWith('/api/')) return next();
  try {
    await route(req, res, path);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: '服务器出错了，请稍后再试' });
  }
}
