// 极简 HTTP 工具：读 JSON、回 JSON、解析 Cookie
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export function readJson(req, limit) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    return Promise.reject(new HttpError(415, '请求格式不对'));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, '内容太大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new HttpError(400, '请求内容无法解析')); }
    });
    req.on('error', reject);
  });
}

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// 部署在反向代理 / 托管平台后面时设置 MEIRI_TRUST_PROXY=1，才会相信 X-Forwarded-* 头
const trustProxy = () => process.env.MEIRI_TRUST_PROXY === '1';

export const isHttps = (req) => Boolean(req.socket.encrypted) || (trustProxy() && req.headers['x-forwarded-proto'] === 'https');

/** 访客 IP，用于限流 */
export function clientIp(req) {
  if (trustProxy()) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress || '';
}

/** 简单的内存计数限流：key 在 windowMs 内最多 max 次 */
export function rateLimiter(max, windowMs, message) {
  const hits = new Map();
  return {
    check(key) {
      const now = Date.now();
      const h = hits.get(key);
      if (h && h.until > now && h.n >= max) throw new HttpError(429, message);
    },
    hit(key) {
      const now = Date.now();
      const h = hits.get(key);
      if (!h || h.until < now) hits.set(key, { n: 1, until: now + windowMs });
      else h.n++;
      if (hits.size > 10000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    },
    clear(key) { hits.delete(key); },
  };
}
