// 把景深模型和 ONNX 运行时放进 public/，让网站自己提供这些文件（国内访问不了 Hugging Face）。
// 构建时自动运行；已经下载过的文件会跳过。下载失败不会中断构建，网页会改从 Hugging Face 加载。
// 国内网络可以设置镜像：HF_ENDPOINT=https://hf-mirror.com npm run build
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// 设置了代理（HTTPS_PROXY）时，Node 的 fetch 需要 NODE_USE_ENV_PROXY=1 才会走代理
if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) {
  const r = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
  process.exit(r.status ?? 1);
}

const MODEL = 'onnx-community/depth-anything-v2-small';
const FILES = ['config.json', 'preprocessor_config.json', 'onnx/model_fp16.onnx', 'onnx/model_quantized.onnx'];
const HF = (process.env.HF_ENDPOINT || 'https://huggingface.co').replace(/\/$/, '');
const modelDir = path.resolve('public/models', MODEL);
const ortDir = path.resolve('public/ort');

// ONNX 运行时（WASM）直接从已安装的包里复制
const ortSrc = path.resolve('node_modules/@huggingface/transformers/dist');
fs.mkdirSync(ortDir, { recursive: true });
for (const f of ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm']) {
  fs.copyFileSync(path.join(ortSrc, f), path.join(ortDir, f));
}

let failed = false;
for (const f of FILES) {
  const dest = path.join(modelDir, f);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) continue;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let err;
  for (let attempt = 1; attempt <= 3; attempt++) {
    process.stdout.write(`下载 ${f}${attempt > 1 ? `（第 ${attempt} 次）` : ''} … `);
    try {
      const r = await fetch(`${HF}/${MODEL}/resolve/main/${f}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const tmp = `${dest}.part`;
      fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
      fs.renameSync(tmp, dest);
      console.log(`${(fs.statSync(dest).size / 1048576).toFixed(1)} MB`);
      err = null;
      break;
    } catch (e) {
      err = e;
      console.log(`失败（${e.message}）`);
    }
  }
  if (err) failed = true;
}

// 网页看到 ready.json 才会从本站加载模型，所以只在全部下载完时写它
const marker = path.resolve('public/models/ready.json');
if (failed) {
  fs.rmSync(marker, { force: true });
  console.warn('景深模型没有下载完整，网页会改从 Hugging Face 加载。再运行一次会接着下载。');
} else {
  fs.writeFileSync(marker, JSON.stringify({ model: MODEL }));
  console.log('景深模型已就绪');
}
