// 不靠图像识别，从照片已有的信息里推出标签：拍摄时刻、季节、是否周末、画面色调。全部在本机计算。

function timeOfDay(hour) {
  if (hour >= 5 && hour < 8) return '清晨';
  if (hour >= 8 && hour < 11) return '上午';
  if (hour >= 11 && hour < 13) return '正午';
  if (hour >= 13 && hour < 17) return '午后';
  if (hour >= 17 && hour < 19) return '傍晚';
  if (hour >= 19 && hour < 23) return '夜晚';
  return '深夜';
}

/** 按月份分季；有 GPS 且在南半球时季节相反 */
function season(month, lat) {
  const north = ['冬', '冬', '春', '春', '春', '夏', '夏', '夏', '秋', '秋', '秋', '冬'][month - 1];
  if (typeof lat !== 'number' || lat >= 0) return north;
  return { 春: '秋', 夏: '冬', 秋: '春', 冬: '夏' }[north];
}

/** 画面色调：冷暖、明暗、鲜艳程度。取不到明显倾向时不出标签 */
export function toneTags(canvas) {
  const n = 32;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, n, n);
  const px = ctx.getImageData(0, 0, n, n).data;
  let lum = 0, sat = 0, warm = 0;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    lum += 0.299 * r + 0.587 * g + 0.114 * b;
    sat += max > 0 ? (max - min) / max : 0;
    warm += r - b;
  }
  const count = px.length / 4;
  lum /= count; sat /= count; warm /= count;
  const out = [];
  if (warm > 0.06) out.push('暖调');
  else if (warm < -0.06) out.push('冷调');
  if (lum > 0.6) out.push('明亮');
  else if (lum < 0.28) out.push('幽暗');
  if (sat > 0.5) out.push('鲜艳');
  else if (sat < 0.14) out.push('素净');
  return out;
}

/** date: 'YYYY-MM-DD'；info: EXIF 信息（takenAt、lat 可缺）；tone: toneTags 的结果 */
export function autoTags({ date, info = {}, tone = [] }) {
  const tags = [];
  if (info.takenAt) tags.push(timeOfDay(new Date(info.takenAt).getHours()));
  if (date) {
    const [y, m, d] = date.split('-').map(Number);
    tags.push(season(m, info.lat));
    const day = new Date(y, m - 1, d).getDay();
    if (day === 0 || day === 6) tags.push('周末');
  }
  return [...tags, ...tone];
}
