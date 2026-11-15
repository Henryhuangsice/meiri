// 账号与登录会话。密码用 scrypt 加盐存储；会话令牌只存哈希，放在 HttpOnly Cookie 里。
import crypto from 'node:crypto';
import { db } from './db.js';
import { HttpError, parseCookies, isHttps, clientIp, rateLimiter } from './http.js';

const COOKIE = 'meiri_session';
const SESSION_DAYS = 30;
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;

const scrypt = (pw, salt) => new Promise((resolve, reject) =>
  crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, key) => (e ? reject(e) : resolve(key))));

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await scrypt(pw, salt)).toString('base64')}`;
}

async function verifyPassword(pw, stored) {
  const [, salt, hash] = stored.split('$');
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

// 用户不存在时也做一次同样耗时的校验，避免靠响应时间猜出哪些用户名已注册
const DUMMY_HASH = await hashPassword(crypto.randomBytes(16).toString('hex'));

// ---- 登录失败限流：同一 IP + 用户名 15 分钟内最多失败 8 次 ----
const failures = rateLimiter(8, 15 * 60 * 1000, '尝试次数太多，请 15 分钟后再试');
const failKey = (req, username) => `${clientIp(req)}|${username.toLowerCase()}`;
const checkLimit = (key) => failures.check(key);
const recordFailure = (key) => failures.hit(key);

// ---- 注册限流：同一 IP 每小时最多注册几个账号（默认 5） ----
const signups = rateLimiter(Number(process.env.MEIRI_SIGNUPS_PER_HOUR) || 5, 60 * 60 * 1000, '注册太频繁了，请一小时后再试');

/** 体验版可以设置邀请码（MEIRI_INVITE_CODE），只有拿到邀请码的人能注册 */
export const inviteRequired = () => Boolean(process.env.MEIRI_INVITE_CODE);

function checkInvite(code) {
  const want = process.env.MEIRI_INVITE_CODE;
  if (!want) return;
  const a = crypto.createHash('sha256').update(String(code || '').trim()).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  if (!crypto.timingSafeEqual(a, b)) throw new HttpError(403, '邀请码不对');
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function setCookie(req, res, value, maxAge) {
  const parts = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (isHttps(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(sha256(token), userId, Date.now() + SESSION_DAYS * 864e5);
  setCookie(req, res, token, SESSION_DAYS * 86400);
}

export const publicUser = (u) => ({ username: u.username, displayName: u.display_name });

export function currentUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  return db.prepare(`
    SELECT u.id, u.username, u.display_name FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256(token), Date.now()) || null;
}

export function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new HttpError(401, '请先登录');
  return u;
}

export async function register(req, res, body) {
  const username = String(body.username || '').trim();
  const displayName = String(body.displayName || '').trim() || username;
  const password = String(body.password || '');
  if (!USERNAME_RE.test(username)) throw new HttpError(400, '用户名需要 3–20 位字母、数字或下划线');
  if ([...displayName].length > 20) throw new HttpError(400, '昵称最多 20 个字');
  if (password.length < 8) throw new HttpError(400, '密码至少 8 位');
  if (password.length > 200) throw new HttpError(400, '密码太长');
  if (body.agree !== true) throw new HttpError(400, '请先阅读并同意用户协议和隐私说明');
  checkInvite(body.invite);
  const ip = clientIp(req);
  signups.check(ip);
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, '这个用户名已经被用了');
  signups.hit(ip);
  const { lastInsertRowid } = db.prepare('INSERT INTO users (username, display_name, pass_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(username, displayName, await hashPassword(password), Date.now());
  startSession(req, res, Number(lastInsertRowid));
  return { username, displayName };
}

export async function login(req, res, body) {
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const key = failKey(req, username);
  checkLimit(key);
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  const ok = await verifyPassword(password, u?.pass_hash || DUMMY_HASH);
  if (!u || !ok) {
    recordFailure(key);
    throw new HttpError(401, '用户名或密码不对');
  }
  failures.clear(key);
  startSession(req, res, u.id);
  return publicUser(u);
}

export function updateProfile(user, body) {
  const displayName = String(body.displayName || '').trim();
  if (!displayName) throw new HttpError(400, '昵称不能为空');
  if ([...displayName].length > 20) throw new HttpError(400, '昵称最多 20 个字');
  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, user.id);
  return { username: user.username, displayName };
}

async function checkPassword(req, user, password) {
  const key = failKey(req, user.username);
  checkLimit(key);
  const { pass_hash } = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(user.id);
  if (!(await verifyPassword(String(password || ''), pass_hash))) {
    recordFailure(key);
    throw new HttpError(403, '当前密码不对');
  }
  failures.clear(key);
}

/** 改密码后，其他设备上的登录全部失效，当前设备换一个新会话 */
export async function changePassword(req, res, user, body) {
  await checkPassword(req, user, body.current);
  const next = String(body.next || '');
  if (next.length < 8) throw new HttpError(400, '新密码至少 8 位');
  if (next.length > 200) throw new HttpError(400, '密码太长');
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(await hashPassword(next), user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  startSession(req, res, user.id);
}

/** 注销：需要再输一次密码。返回这个人所有记录的 id，调用方负责删照片文件 */
export async function deleteAccount(req, res, user, body) {
  await checkPassword(req, user, body.password);
  const ids = db.prepare('SELECT id FROM entries WHERE user_id = ?').all(user.id).map((r) => r.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id); // 会话、记录、喜欢随外键一起删掉
  setCookie(req, res, '', 0);
  return ids;
}

export function logout(req, res) {
  const token = parseCookies(req)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  setCookie(req, res, '', 0);
}
