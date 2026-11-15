// 前端调用后端接口。登录状态放在 HttpOnly Cookie 里，这里不接触任何令牌。

async function call(method, path, body) {
  let r;
  try {
    r = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('连不上服务器，检查一下网络');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `请求失败（${r.status}）`), { status: r.status });
  return data;
}

// ---- base64 <-> 二进制 ----
function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function base64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
const blobToBase64 = async (blob) => bytesToBase64(new Uint8Array(await blob.arrayBuffer()));

/** 服务器返回的景深是 base64，转回 Uint8Array 给点云用 */
function hydrate(entry) {
  if (entry?.depth && typeof entry.depth.data === 'string') {
    entry.depth = { ...entry.depth, data: base64ToBytes(entry.depth.data) };
  }
  return entry;
}

// ---- 账号 ----
export const me = async () => (await call('GET', '/api/me')).user;
export const config = () => call('GET', '/api/config');
export const register = async ({ username, displayName, password, invite, agree }) =>
  (await call('POST', '/api/register', { username, displayName, password, invite, agree })).user;
export const login = async (username, password) => (await call('POST', '/api/login', { username, password })).user;
export const logout = () => call('POST', '/api/logout');
export const updateProfile = async (displayName) => (await call('PATCH', '/api/me', { displayName })).user;
export const changePassword = (current, next) => call('POST', '/api/me/password', { current, next });
export const deleteAccount = (password) => call('POST', '/api/me/delete', { password });

// ---- 我的记录 ----
export const listEntries = async () => (await call('GET', '/api/entries')).entries;
export const getEntry = async (id) => hydrate((await call('GET', `/api/entries/${encodeURIComponent(id)}`)).entry);
export const deleteEntry = (id) => call('DELETE', `/api/entries/${encodeURIComponent(id)}`);
export const setPublic = async (id, isPublic) => (await call('PATCH', `/api/entries/${encodeURIComponent(id)}`, { isPublic })).entry;

/** entry.photo 是 JPEG Blob，entry.depth.data 是 Uint8Array */
export async function createEntry(entry) {
  const body = {
    date: entry.date,
    note: entry.note,
    subject: entry.subject,
    tags: entry.tags,
    info: entry.info,
    palette: entry.palette,
    size: entry.size,
    isPublic: entry.isPublic !== false,
    photo: await blobToBase64(entry.photo),
    depth: { data: bytesToBase64(entry.depth.data), w: entry.depth.w, h: entry.depth.h, source: entry.depth.source },
  };
  return hydrate((await call('POST', '/api/entries', body)).entry);
}

export const report = (id, reason) => call('POST', `/api/entries/${encodeURIComponent(id)}/report`, { reason });
export const like = (id, on) => call(on ? 'POST' : 'DELETE', `/api/entries/${encodeURIComponent(id)}/like`);

// ---- 别人的主页 ----
export const profile = (username) => call('GET', `/api/u/${encodeURIComponent(username)}`);
export async function draw(username, seen, last) {
  const r = await call('POST', `/api/u/${encodeURIComponent(username)}/draw`, { seen, last });
  hydrate(r.entry);
  return r;
}
