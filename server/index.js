// 上线用的服务器：先 `npm run build`，再 `npm start`。提供 dist/ 里的页面和 /api 接口。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

// 读取 .env（有的话）。要在加载接口模块之前，因为它们启动时会读环境变量
if (fs.existsSync('.env')) process.loadEnvFile('.env');
const { apiMiddleware } = await import('./api.js');

const PORT = Number(process.env.PORT) || 3000;
const DIST = path.resolve('dist');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.onnx': 'application/octet-stream',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.json': 'application/json',
};

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('找不到 dist/index.html，请先运行 npm run build');
  process.exit(1);
}

function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end(); }
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { res.statusCode = 400; return res.end(); }
  let file = path.join(DIST, urlPath);
  if (!file.startsWith(DIST + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(DIST, 'index.html');
  }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  const rel = path.relative(DIST, file).split(path.sep)[0];
  if (rel === 'assets') res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  else if (rel === 'models' || rel === 'ort') res.setHeader('Cache-Control', 'public, max-age=604800');
  else res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Content-Length', fs.statSync(file).size);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
}

http.createServer((req, res) => {
  securityHeaders(res);
  apiMiddleware(req, res, () => serveStatic(req, res));
})
  .listen(PORT, () => console.log(`每日 已启动：http://localhost:${PORT}`));
