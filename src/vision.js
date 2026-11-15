// 调用本应用自己的 /api/describe（服务端再去请求 Claude），浏览器里不接触密钥。
export async function visionAvailable() {
  try {
    const r = await fetch('/api/describe');
    return r.ok && (await r.json()).available === true;
  } catch {
    return false;
  }
}

export async function describePhoto(canvas) {
  const s = Math.min(1, 1024 / Math.max(canvas.width, canvas.height));
  const c = document.createElement('canvas');
  c.width = Math.round(canvas.width * s);
  c.height = Math.round(canvas.height * s);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  const image = c.toDataURL('image/jpeg', 0.85).split(',')[1];
  const r = await fetch('/api/describe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `识别失败（${r.status}）`);
  return body;
}
