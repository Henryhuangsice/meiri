// 单张照片 → 景深图。优先用浏览器内的 Depth Anything 模型（照片不离开本机），
// 模型加载不了时退回到基于显著性的估计。
const MODEL = 'onnx-community/depth-anything-v2-small';
const STALL_MS = 30000;
const OUT_W = 256;

let pipePromise = null;

/** 本站有模型（构建时 scripts/fetch-model.mjs 放进去的）就从本站加载，否则从 Hugging Face */
async function useLocalFiles(env) {
  try {
    const r = await fetch('/models/ready.json', { cache: 'no-cache' });
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return;
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = '/models/';
    env.backends.onnx.wasm.wasmPaths = '/ort/';
  } catch { /* 用默认的远程地址 */ }
}

function loadPipe(onProgress) {
  if (pipePromise) return pipePromise;
  pipePromise = (async () => {
    const { pipeline, env } = await import('@huggingface/transformers');
    await useLocalFiles(env);
    const opts = {
      progress_callback: (p) => {
        if (p.status === 'progress' && p.file?.endsWith('.onnx')) onProgress?.(`下载景深模型 ${Math.round(p.progress)}%`, true);
        else onProgress?.(null, true);
      },
    };
    if (navigator.gpu) {
      try { return await pipeline('depth-estimation', MODEL, { ...opts, device: 'webgpu', dtype: 'fp16' }); } catch (e) { console.warn('WebGPU 不可用，改用 WASM', e); }
    }
    return pipeline('depth-estimation', MODEL, { ...opts, device: 'wasm', dtype: 'q8' });
  })();
  pipePromise.catch(() => { pipePromise = null; });
  return pipePromise;
}

/** 把任意尺寸的单通道数据缩到 OUT_W 宽的 Uint8 景深图 */
function pack(src, sw, sh, channels = 1) {
  const w = OUT_W, h = Math.max(1, Math.round((sh / sw) * w));
  const out = new Uint8Array(w * h);
  let lo = Infinity, hi = -Infinity;
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(sh - 1, ((y + 0.5) / h * sh) | 0);
    for (let x = 0; x < w; x++) {
      const sx = Math.min(sw - 1, ((x + 0.5) / w * sw) | 0);
      const v = src[(sy * sw + sx) * channels];
      tmp[y * w + x] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  const k = hi > lo ? 255 / (hi - lo) : 0;
  for (let i = 0; i < out.length; i++) out[i] = (tmp[i] - lo) * k;
  return { data: out, w, h };
}

/** 没有模型时的估计：与画面边缘颜色差异越大、越靠中间，就当作越近 */
export function heuristicDepth(canvas) {
  const w = 96, h = Math.max(8, Math.round((canvas.height / canvas.width) * w));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  let br = 0, bg = 0, bb = 0, bn = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x > 2 && x < w - 3 && y > 2 && y < h - 3) continue;
    const i = (y * w + x) * 4;
    br += px[i]; bg += px[i + 1]; bb += px[i + 2]; bn++;
  }
  br /= bn; bg /= bn; bb /= bn;
  let f = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const dist = Math.hypot(r - br, g - bg, b - bb) / 441;
    const sat = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    const cx = x / w - 0.5, cy = y / h - 0.5;
    f[y * w + x] = (dist + sat * 0.4) * (1 - Math.min(1, (cx * cx + cy * cy) * 2.2));
  }
  for (let pass = 0; pass < 3; pass++) {
    const g = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        s += f[yy * w + xx]; n++;
      }
      g[y * w + x] = s / n;
    }
    f = g;
  }
  return { ...pack(f, w, h), source: 'heuristic' };
}

export async function estimateDepth(canvas, onStatus) {
  try {
    let stall;
    const stalled = new Promise((_, rej) => {
      const arm = () => { clearTimeout(stall); stall = setTimeout(() => rej(new Error('模型加载超时')), STALL_MS); };
      arm();
      estimateDepth._arm = arm;
    });
    onStatus?.('准备景深模型…');
    const run = (async () => {
      const pipe = await loadPipe((msg) => { estimateDepth._arm?.(); if (msg) onStatus?.(msg); });
      estimateDepth._arm?.();
      onStatus?.('解析景深…');
      const { RawImage } = await import('@huggingface/transformers');
      const small = document.createElement('canvas');
      const s = Math.min(1, 640 / Math.max(canvas.width, canvas.height));
      small.width = Math.round(canvas.width * s); small.height = Math.round(canvas.height * s);
      small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
      const { depth } = await pipe(RawImage.fromCanvas(small));
      return { ...pack(depth.data, depth.width, depth.height, depth.channels), source: 'model' };
    })();
    try { return await Promise.race([run, stalled]); } finally { clearTimeout(stall); }
  } catch (e) {
    console.warn('景深模型不可用，使用估计景深：', e);
    onStatus?.('模型不可用，改用估计景深…');
    return heuristicDepth(canvas);
  }
}
