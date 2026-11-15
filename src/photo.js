// 读取照片：解码缩放、EXIF 信息、主色调
import exifr from 'exifr';

const MAX_SIDE = 1280;

/** 看文件头判断是不是 HEIC/HEIF（iPhone 默认格式），不用先加载解码库 */
async function looksHeic(file) {
  if (/\.(heic|heif)$/i.test(file.name || '') || /image\/hei[cf]/i.test(file.type)) return true;
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const ascii = String.fromCharCode(...head);
  return ascii.slice(4, 8) === 'ftyp' && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(ascii.slice(8, 12));
}

/** 浏览器能直接解码就直接解；Chrome 等不认识 HEIC 时，按需加载解码库转换 */
async function toBitmap(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    if (!(await looksHeic(file))) throw new Error('这张照片的格式无法读取，换一张 JPG、PNG 或 HEIC 试试');
  }
  try {
    const { heicTo } = await import('heic-to');
    return await heicTo({ blob: file, type: 'bitmap', options: { imageOrientation: 'from-image' } });
  } catch (e) {
    console.warn('HEIC 转换失败', e);
    throw new Error('这张 HEIC 照片没能转换，换一张试试');
  }
}

export async function decode(file) {
  const bmp = await toBitmap(file);
  const s = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * s);
  canvas.height = Math.round(bmp.height * s);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const size = { w: bmp.width, h: bmp.height };
  bmp.close?.();
  return { canvas, size };
}

export const toBlob = (canvas, q = 0.88) => new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));

export async function readInfo(file) {
  const info = {};
  try {
    const x = await exifr.parse(file, { gps: true, tiff: true, exif: true });
    if (!x) return info;
    const t = x.DateTimeOriginal || x.CreateDate;
    if (t instanceof Date && !isNaN(t)) info.takenAt = t.toISOString();
    if (typeof x.latitude === 'number' && typeof x.longitude === 'number') { info.lat = x.latitude; info.lon = x.longitude; }
    const cam = [x.Make, x.Model].filter(Boolean).join(' ').trim();
    if (cam) info.camera = x.Model?.startsWith(x.Make) ? x.Model : cam;
    if (x.LensModel) info.lens = x.LensModel;
    const s = [];
    if (x.FNumber) s.push(`f/${x.FNumber}`);
    if (x.ExposureTime) s.push(x.ExposureTime >= 1 ? `${x.ExposureTime}s` : `1/${Math.round(1 / x.ExposureTime)}s`);
    if (x.ISO) s.push(`ISO ${x.ISO}`);
    if (x.FocalLengthIn35mmFormat || x.FocalLength) s.push(`${Math.round(x.FocalLengthIn35mmFormat || x.FocalLength)}mm`);
    if (s.length) info.settings = s.join(' · ');
  } catch (e) {
    console.warn('读取 EXIF 失败', e);
  }
  return info;
}

/** 取 5 个主色（偏向饱和的颜色） */
export function palette(canvas) {
  const w = 48, h = 48;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const bins = new Map();
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const sat = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    const wgt = 0.25 + sat;
    const e = bins.get(key) || [0, 0, 0, 0];
    e[0] += r * wgt; e[1] += g * wgt; e[2] += b * wgt; e[3] += wgt;
    bins.set(key, e);
  }
  const sorted = [...bins.values()].sort((a, b) => b[3] - a[3]).map((e) => [e[0] / e[3], e[1] / e[3], e[2] / e[3]]);
  const out = [];
  for (const cnd of sorted) {
    if (out.every((o) => Math.hypot(o[0] - cnd[0], o[1] - cnd[1], o[2] - cnd[2]) > 60)) out.push(cnd);
    if (out.length === 5) break;
  }
  return out.map((o) => `rgb(${o.map(Math.round).join(',')})`);
}

export function infoChips(entry) {
  const i = entry.info || {};
  const chips = [];
  if (i.takenAt) {
    const d = new Date(i.takenAt);
    chips.push(['拍摄', `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`]);
  }
  if (i.camera) chips.push(['相机', i.camera]);
  if (i.settings) chips.push(['参数', i.settings]);
  if (typeof i.lat === 'number') chips.push(['坐标', `${Math.abs(i.lat).toFixed(3)}°${i.lat >= 0 ? 'N' : 'S'} ${Math.abs(i.lon).toFixed(3)}°${i.lon >= 0 ? 'E' : 'W'}`]);
  if (entry.size) chips.push(['尺寸', `${entry.size.w}×${entry.size.h}`]);
  return chips;
}

export function renderChips(ul, entry) {
  ul.replaceChildren();
  for (const t of entry.tags || []) {
    const li = document.createElement('li');
    li.className = 'tag';
    li.textContent = `# ${t}`;
    ul.append(li);
  }
  for (const [k, v] of infoChips(entry)) {
    const li = document.createElement('li');
    const b = document.createElement('b');
    b.textContent = v;
    li.append(k, b);
    ul.append(li);
  }
  if (entry.palette?.length) {
    const li = document.createElement('li');
    li.append('色彩');
    for (const c of entry.palette) {
      const s = document.createElement('i');
      s.className = 'sw';
      s.style.background = c;
      li.append(s);
    }
    ul.append(li);
  }
}
