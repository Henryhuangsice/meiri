// 程序画出来的示例记录（带景深），让应用在没有真实照片时也能看到效果、凑满一包盲盒。
import { toBlob, palette } from './photo.js';
import { autoTags, toneTags } from './tags.js';

const W = 600, H = 800;

function painter() {
  const c = document.createElement('canvas'), d = document.createElement('canvas');
  c.width = d.width = W; c.height = d.height = H;
  const cx = c.getContext('2d'), dx = d.getContext('2d');
  dx.fillStyle = '#000';
  dx.fillRect(0, 0, W, H);
  cx.lineCap = dx.lineCap = 'round';
  const gray = (v) => { const g = Math.round(v * 255); return `rgb(${g},${g},${g})`; };
  return {
    c, d,
    bg(top, bottom) {
      const g = cx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, top); g.addColorStop(1, bottom);
      cx.fillStyle = g; cx.fillRect(0, 0, W, H);
    },
    /** 同一个形状同时画到颜色图和景深图。depth 为 0 时只画颜色（算作背景） */
    shape(color, depth, fn) {
      for (const [ctx, style] of [[cx, color], [dx, gray(depth)]]) {
        if (ctx === dx && depth <= 0) continue;
        ctx.fillStyle = ctx.strokeStyle = style;
        ctx.beginPath();
        fn(ctx);
      }
    },
  };
}

const ell = (x, y, rx, ry, rot = 0) => (g) => { g.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); g.fill(); };
const rand = (a, b) => a + Math.random() * (b - a);

function flower(p) {
  p.bg('#0c1512', '#14261a');
  for (let i = 0; i < 40; i++) p.shape(`rgba(${rand(20, 50)},${rand(60, 100)},${rand(40, 60)},0.5)`, 0, ell(rand(0, W), rand(200, H), rand(8, 16), rand(50, 120), rand(-1, 1)));
  p.shape('#3f6f3c', 0.7, (g) => { g.lineWidth = 9; g.moveTo(300, 790); g.bezierCurveTo(330, 600, 250, 420, 300, 170); g.stroke(); });
  p.shape('#3f6f3c', 0.68, (g) => { g.lineWidth = 6; g.moveTo(292, 520); g.quadraticCurveTo(380, 470, 410, 380); g.stroke(); });
  [[240, 640, -0.9], [360, 590, 0.9], [235, 470, -1.1], [345, 400, 1.0], [250, 300, -0.8], [340, 250, 0.9], [300, 720, 0.3]].forEach(([x, y, r], i) =>
    p.shape(i % 2 ? '#5d9b56' : '#4a8347', 0.74 + (i % 3) * 0.03, ell(x, y, 16, 62, r)));
  for (const [x, y, s] of [[300, 150, 1], [415, 360, 0.8], [215, 250, 0.7]]) {
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      p.shape(k % 2 ? '#8f7be0' : '#a391ee', 0.9, ell(x + Math.cos(a) * 30 * s, y + Math.sin(a) * 30 * s, 30 * s, 20 * s, a));
    }
    p.shape('#f2e08c', 0.95, ell(x, y, 11 * s, 11 * s));
  }
}

function moon(p) {
  p.bg('#070a1c', '#1b2242');
  for (let i = 0; i < 90; i++) p.shape('rgba(255,255,255,0.7)', 0, ell(rand(0, W), rand(0, 520), rand(0.6, 1.8), rand(0.6, 1.8)));
  p.shape('#f4e8c2', 0.62, ell(400, 230, 92, 92));
  for (const [x, y, r] of [[370, 200, 18], [430, 260, 24], [420, 190, 10], [365, 270, 12]]) p.shape('#dccf9f', 0.62, ell(x, y, r, r));
  [[520, '#27325c', 0.5, 60, 0.008], [600, '#1c2648', 0.72, 80, 0.011], [690, '#111830', 0.92, 50, 0.016]].forEach(([base, col, dep, amp, f], i) =>
    p.shape(col, dep, (g) => {
      g.moveTo(0, H);
      for (let x = 0; x <= W; x += 6) g.lineTo(x, base - Math.sin(x * f + i * 2) * amp - Math.sin(x * f * 2.7 + i) * amp * 0.3);
      g.lineTo(W, H); g.fill();
    }));
}

function cup(p) {
  p.bg('#2a1c15', '#3b281d');
  p.shape('#5a3f2c', 0.45, ell(300, 640, 290, 120));
  p.shape('#e6ddcf', 0.78, ell(300, 600, 190, 52));
  p.shape('#cfc5b4', 0.8, ell(300, 596, 130, 32));
  p.shape('#efe8dc', 0.86, (g) => { g.lineWidth = 20; g.arc(425, 480, 48, -1.2, 1.5); g.stroke(); });
  p.shape('#f5efe4', 0.9, (g) => { g.moveTo(180, 400); g.lineTo(420, 400); g.quadraticCurveTo(415, 590, 300, 598); g.quadraticCurveTo(185, 590, 180, 400); g.fill(); });
  p.shape('#f5efe4', 0.9, ell(300, 400, 120, 30));
  p.shape('#5b3520', 0.9, ell(300, 402, 106, 23));
  p.shape('#8a5a3a', 0.9, ell(280, 398, 40, 8));
  for (const [x, s] of [[260, 1], [300, -1], [340, 1]])
    p.shape('rgba(240,235,228,0.75)', 0.84, (g) => { g.lineWidth = 7; g.moveTo(x, 360); g.bezierCurveTo(x + 30 * s, 300, x - 30 * s, 250, x + 10 * s, 170); g.stroke(); });
}

function tree(p) {
  p.bg('#1b1630', '#5a3140');
  p.shape('#2c4a33', 0.6, ell(300, 760, 280, 70));
  p.shape('#5a3d2a', 0.8, (g) => { g.moveTo(275, 750); g.quadraticCurveTo(290, 560, 270, 430); g.lineTo(330, 430); g.quadraticCurveTo(315, 560, 335, 750); g.fill(); });
  p.shape('#5a3d2a', 0.8, (g) => { g.lineWidth = 14; g.moveTo(300, 480); g.lineTo(210, 380); g.moveTo(300, 500); g.lineTo(400, 390); g.stroke(); });
  for (let i = 0; i < 70; i++) {
    const a = rand(0, Math.PI * 2), r = Math.sqrt(Math.random()) * 190;
    const x = 300 + Math.cos(a) * r, y = 290 + Math.sin(a) * r * 0.82;
    const near = 1 - r / 190;
    p.shape(`rgb(${rand(40, 80)},${rand(110, 160)},${rand(60, 90)})`, 0.74 + near * 0.2, ell(x, y, rand(26, 46), rand(24, 40)));
  }
  for (let i = 0; i < 9; i++) p.shape('#f0963c', 0.97, ell(rand(170, 430), rand(190, 400), 10, 10));
}

function fish(p) {
  p.bg('#062a33', '#041318');
  for (const x of [90, 150, 470, 530])
    p.shape('#1d6b52', 0.55, (g) => { g.lineWidth = 14; g.moveTo(x, 800); g.bezierCurveTo(x + 50, 650, x - 50, 520, x + 20, 380); g.stroke(); });
  p.shape('#f39a3d', 0.84, (g) => { g.moveTo(190, 400); g.quadraticCurveTo(110, 300, 70, 300); g.quadraticCurveTo(120, 400, 70, 500); g.quadraticCurveTo(110, 500, 190, 400); g.fill(); });
  p.shape('#f7ad4e', 0.86, (g) => { g.moveTo(300, 330); g.quadraticCurveTo(330, 240, 400, 300); g.fill(); });
  p.shape('#f58a2a', 0.92, ell(320, 400, 150, 82));
  p.shape('#fbd9a8', 0.93, ell(350, 430, 100, 40));
  p.shape('#f7ad4e', 0.95, (g) => { g.moveTo(300, 420); g.quadraticCurveTo(260, 500, 330, 470); g.fill(); });
  p.shape('#ffffff', 0.96, ell(410, 380, 16, 16));
  p.shape('#111111', 0.96, ell(414, 380, 8, 8));
  for (const [x, y, r] of [[500, 300, 12], [520, 240, 8], [495, 190, 15], [530, 130, 6]])
    p.shape('rgba(190,235,240,0.8)', 0.8, (g) => { g.lineWidth = 3; g.arc(x, y, r, 0, Math.PI * 2); g.stroke(); });
}

const SCENES = [
  { id: 'demo-flower', subject: '紫花', paint: flower, date: '2026-10-01', note: '清晨下楼，草丛里开着几朵紫色的小花。\n没人照看，它自己开得很认真。' },
  { id: 'demo-moon', subject: '月亮', paint: moon, date: '2026-10-06', note: '加班回来，月亮刚好挂在山脊上。\n站着看了五分钟才上楼。' },
  { id: 'demo-cup', subject: '咖啡', paint: cup, date: '2026-10-12', note: '周日的第一杯咖啡。\n今天什么都不赶。' },
  { id: 'demo-tree', subject: '橘子树', paint: tree, date: '2026-10-20', note: '路口那棵树结果了，\n橙色的，一颗一颗藏在叶子里。' },
  { id: 'demo-fish', subject: '金鱼', paint: fish, date: '2026-11-02', note: '花鸟市场带回来一条金鱼，\n给它起名叫“周一”。' },
];

function grain(canvas) {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, W, H);
  const px = img.data;
  for (let i = 0; i < px.length; i += 4) {
    const n = (Math.random() - 0.5) * 22;
    px[i] += n; px[i + 1] += n; px[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
}

function readDepth(canvas) {
  const w = 192, h = 256;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = px[i * 4];
  return { data, w, h, source: 'demo' };
}

export async function demoEntries() {
  const out = [];
  for (const s of SCENES) {
    const p = painter();
    s.paint(p);
    grain(p.c);
    out.push({
      id: s.id, demo: true, date: s.date, note: s.note, createdAt: 0,
      subject: s.subject, tags: autoTags({ date: s.date, tone: toneTags(p.c) }),
      photo: await toBlob(p.c), depth: readDepth(p.d), palette: palette(p.c), size: { w: W, h: H }, info: {},
    });
  }
  return out;
}
