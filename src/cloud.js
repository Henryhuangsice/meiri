// 照片 + 景深图 → 粒子点云。从一团“土壤”里长出来，再分出一束粒子拼回原照片。
import * as THREE from 'three';

const CAM_Z = 6;
const FOV = 30;
const T_GROW_START = 1.0;
const T_GROW = 6.5;
const T_STREAM = 8.0;
const T_STREAM_LEN = 3.2;
const STREAM_N = 36000;

const CLOUD_VERT = /* glsl */ `
attribute vec3 aSeed;
attribute vec4 aRand;   // x: 归一化高度, y/z/w: 随机
uniform float uGrow, uTime, uSize;
varying vec3 vColor;
void main() {
  float h = aRand.x;
  float t = clamp((uGrow * 1.47 - h - aRand.y * 0.12) / 0.35, 0.0, 1.0);
  float e = t * t * (3.0 - 2.0 * t);
  vec3 p = mix(aSeed, position, e);
  float sw = sin(e * 3.14159);
  p.x += sin(uTime * 1.3 + aRand.z * 40.0) * 0.07 * sw;
  p.z += cos(uTime * 1.1 + aRand.w * 40.0) * 0.07 * sw;
  p.y += sw * 0.05 * aRand.w;
  // 长成之后随风轻摆
  p.x += sin(uTime * 0.9 + position.y * 3.0) * 0.012 * h * e;
  p += 0.002 * vec3(sin(uTime * 1.7 + aRand.z * 50.0), cos(uTime * 1.3 + aRand.w * 50.0), 0.0);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = max(1.0, uSize * (0.7 + aRand.y * 0.7) / -mv.z);
  vColor = color * (0.55 + 0.45 * e + 0.25 * sw);
}`;

const CLOUD_FRAG = /* glsl */ `
uniform float uFade;
varying vec3 vColor;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r = dot(c, c);
  if (r > 0.25) discard;
  gl_FragColor = vec4(vColor * (1.0 - r * 1.4), uFade);
}`;

const STREAM_VERT = /* glsl */ `
attribute vec3 aEnd;
attribute vec3 aEndColor;
attribute vec2 aRand;   // x: 延迟, y: 随机
uniform float uP, uTime, uPx;
varying vec3 vColor;
varying float vA;
void main() {
  float t = clamp((uP - aRand.x * 0.55) / 0.45, 0.0, 1.0);
  float e = t * t * (3.0 - 2.0 * t);
  vec3 ctrl = mix(position, aEnd, 0.5) + vec3(0.0, 0.7 + aRand.y * 0.9, 0.5 * (aRand.y - 0.3));
  vec3 p = mix(mix(position, ctrl, e), mix(ctrl, aEnd, e), e);
  float sw = sin(e * 3.14159);
  p.x += sin(uTime * 2.0 + aRand.y * 60.0) * 0.08 * sw;
  p.y += cos(uTime * 1.6 + aRand.x * 60.0) * 0.08 * sw;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPx * (0.8 + aRand.y * 0.6);
  vColor = mix(color, aEndColor, e);
  vA = smoothstep(0.0, 0.06, t);
}`;

const STREAM_FRAG = /* glsl */ `
uniform float uFade;
varying vec3 vColor;
varying float vA;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  if (dot(c, c) > 0.25) discard;
  gl_FragColor = vec4(vColor, vA * uFade);
}`;

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** 在景深直方图上用 Otsu 找前景/背景分界 */
function splitDepth(dd) {
  const hist = new Float64Array(256);
  for (let i = 0; i < dd.length; i++) hist[dd[i]]++;
  const total = dd.length;
  let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= total * 0.02) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= total * 0.02) { hi = i; break; } }
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  // 前景和背景之间常有一段空档，方差在其中持平：取这段的中点而不是起点
  let sumB = 0, wB = 0, best = 0, first = 128, last = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const diff = sumB / wB - (sum - sumB) / wF;
    const v = wB * wF * diff * diff;
    if (v > best * 1.0005) { best = v; first = last = i; }
    else if (v >= best * 0.9995) last = i;
  }
  let thr = Math.round((first + last) / 2);
  const flat = hi - lo < 30;
  const fracAt = (th) => {
    let k = 0;
    for (let i = 0; i < 256; i++) k += hist[i] * smooth(th - 14, th + 6, i);
    return k / total;
  };
  let frac = flat ? 1 : fracAt(thr);
  while (!flat && frac < 0.04 && thr > 8) { thr -= 8; frac = fracAt(thr); }
  const keep = flat ? () => 1 : (d) => smooth(thr - 14, thr + 6, d);
  return { keep, frac, lo, hi };
}

export class CloudView {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 50);
    this.camera.position.z = CAM_Z;
    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.time = { value: 0 };
    this.cu = { uGrow: { value: 0 }, uTime: this.time, uSize: { value: 4 }, uFade: { value: 0 } };
    this.su = { uP: { value: 0 }, uTime: this.time, uPx: { value: 3 }, uFade: { value: 0 } };
    this.dragRot = 0;
    this.running = false;
    this.count = 0;
    this._loop = this._loop.bind(this);
    this._bindDrag();
  }

  _bindDrag() {
    let last = null;
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => { last = e.clientX; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', (e) => {
      if (last === null) return;
      this.dragRot = Math.max(-0.9, Math.min(0.9, this.dragRot + (e.clientX - last) * 0.006));
      last = e.clientX;
    });
    const end = () => { last = null; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  get viewH() { return 2 * Math.tan((FOV * Math.PI) / 360) * CAM_Z; }

  /** 屏幕像素 → z=0 平面上的世界坐标 */
  toWorld(px, py) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const vh = this.viewH, vw = vh * (w / h);
    return [(px / w - 0.5) * vw, (0.5 - py / h) * vh];
  }

  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.stageEl && this.dims) {
      const r = this.stageEl.getBoundingClientRect();
      const [cx, cy] = this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
      const pxToWorld = this.viewH / h;
      const scale = Math.min((r.width * pxToWorld) / (this.dims.w * 1.3), (r.height * pxToWorld) / (this.dims.h * 1.3));
      this.group.position.set(cx, cy + scale * 0.04, 0);
      this.group.scale.setScalar(scale);
      const bufH = this.renderer.domElement.height;
      this.cu.uSize.value = Math.max(1.6 * this.renderer.getPixelRatio() * CAM_Z, 1.7 * (scale / this.dims.rows) * (bufH / this.viewH) * CAM_Z);
      this.su.uPx.value = 2.4 * this.renderer.getPixelRatio();
    }
  }

  _clear() {
    for (const k of ['points', 'stream']) {
      if (this[k]) {
        this[k].parent.remove(this[k]);
        this[k].geometry.dispose();
        this[k].material.dispose();
        this[k] = null;
      }
    }
  }

  /** image: 任意可 drawImage 的源；depth: {data: Uint8Array, w, h}，数值越大越近 */
  setEntry(image, imgW, imgH, depth) {
    this._clear();
    const mobile = Math.min(window.innerWidth, window.innerHeight) < 600;
    const target = mobile ? 120000 : 230000;
    const { keep, frac, lo, hi } = splitDepth(depth.data);
    const ar = imgW / imgH;
    const total = Math.min(target / Math.max(frac, 0.05), target * 5);
    const gh = Math.max(8, Math.round(Math.sqrt(total / ar)));
    const gw = Math.max(8, Math.round(gh * ar));

    const cv = document.createElement('canvas');
    cv.width = gw; cv.height = gh;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, gw, gh);
    const pix = ctx.getImageData(0, 0, gw, gh).data;
    this.pix = { data: pix, w: gw, h: gh };

    const objW = ar >= 1 ? 1 : ar;
    const objH = ar >= 1 ? 1 / ar : 1;
    this.dims = { w: objW, h: objH, rows: gh / objH };

    const cap = gw * gh;
    const pos = new Float32Array(cap * 3);
    const col = new Float32Array(cap * 3);
    const rnd = new Float32Array(cap * 4);
    const mid = (lo + hi) / 2;
    const span = Math.max(hi - lo, 1);
    let n = 0;
    for (let y = 0; y < gh; y++) {
      const v = (y + 0.5) / gh;
      const dy = Math.min(depth.h - 1, (v * depth.h) | 0) * depth.w;
      for (let x = 0; x < gw; x++) {
        const u = (x + 0.5) / gw;
        const di = dy + Math.min(depth.w - 1, (u * depth.w) | 0);
        const d = depth.data[di];
        // 用邻域里最远的值做取舍，削掉主体边缘那圈带着背景颜色的点
        const far = Math.min(d, depth.data[di - 1] ?? d, depth.data[di + 1] ?? d, depth.data[di - depth.w] ?? d, depth.data[di + depth.w] ?? d);
        if (Math.random() > keep(far)) continue;
        const i = (y * gw + x) * 4;
        pos[n * 3] = (u - 0.5) * objW + (Math.random() - 0.5) / gw;
        pos[n * 3 + 1] = (0.5 - v) * objH + (Math.random() - 0.5) / gh;
        pos[n * 3 + 2] = ((d - mid) / span) * 0.42 + (Math.random() - 0.5) * 0.012;
        col[n * 3] = pix[i] / 255; col[n * 3 + 1] = pix[i + 1] / 255; col[n * 3 + 2] = pix[i + 2] / 255;
        rnd[n * 4] = 1 - v; rnd[n * 4 + 1] = Math.random(); rnd[n * 4 + 2] = Math.random(); rnd[n * 4 + 3] = Math.random();
        n++;
      }
    }

    // 土壤：一小团留在底部的粒子，其余粒子也从这里出发
    const m = Math.round(n * 0.16);
    const N = n + m;
    const P = new Float32Array(N * 3), C = new Float32Array(N * 3), R = new Float32Array(N * 4), S = new Float32Array(N * 3);
    P.set(pos.subarray(0, n * 3)); C.set(col.subarray(0, n * 3)); R.set(rnd.subarray(0, n * 4));
    const rad = Math.max(0.26, objW * 0.4);
    const yb = -objH / 2;
    const mound = (out, o) => {
      const r = rad * Math.sqrt(Math.random()), a = Math.random() * Math.PI * 2;
      const k = 1 - (r / rad) ** 2;
      out[o] = Math.cos(a) * r;
      out[o + 1] = yb - 0.03 + k * 0.07 * Math.random() - (1 - k) * 0.02 * Math.random();
      out[o + 2] = Math.sin(a) * r * 0.7;
    };
    for (let i = 0; i < n; i++) mound(S, i * 3);
    for (let i = n; i < N; i++) {
      mound(P, i * 3);
      S[i * 3] = P[i * 3]; S[i * 3 + 1] = P[i * 3 + 1]; S[i * 3 + 2] = P[i * 3 + 2];
      const j = ((Math.random() * n) | 0) * 3;
      const g = 0.55 + Math.random() * 0.35;
      C[i * 3] = (col[j] * 0.75 + 0.16) * g; C[i * 3 + 1] = (col[j + 1] * 0.75 + 0.09) * g; C[i * 3 + 2] = (col[j + 2] * 0.75 + 0.1) * g;
      R[i * 4] = 0; R[i * 4 + 1] = Math.random(); R[i * 4 + 2] = Math.random(); R[i * 4 + 3] = Math.random();
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(C, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(S, 3));
    geo.setAttribute('aRand', new THREE.BufferAttribute(R, 4));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 3);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.cu, vertexShader: CLOUD_VERT, fragmentShader: CLOUD_FRAG, vertexColors: true, transparent: true,
    });
    this.points = new THREE.Points(geo, mat);
    this.group.add(this.points);
    this.cloudN = n;
    this.count = N;
    return N;
  }

  _fireStream(rect) {
    const n = this.cloudN, src = this.points.geometry;
    const P = src.getAttribute('position').array, C = src.getAttribute('color').array;
    const start = new Float32Array(STREAM_N * 3), end = new Float32Array(STREAM_N * 3);
    const c0 = new Float32Array(STREAM_N * 3), c1 = new Float32Array(STREAM_N * 3), rnd = new Float32Array(STREAM_N * 2);
    this.group.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    const { data, w, h } = this.pix;
    for (let i = 0; i < STREAM_N; i++) {
      const j = ((Math.random() * n) | 0) * 3;
      v.set(P[j], P[j + 1], P[j + 2]).applyMatrix4(this.group.matrixWorld);
      start[i * 3] = v.x; start[i * 3 + 1] = v.y; start[i * 3 + 2] = v.z;
      c0[i * 3] = C[j]; c0[i * 3 + 1] = C[j + 1]; c0[i * 3 + 2] = C[j + 2];
      const u = Math.random(), t = Math.random();
      const [ex, ey] = this.toWorld(rect.left + u * rect.width, rect.top + t * rect.height);
      end[i * 3] = ex; end[i * 3 + 1] = ey; end[i * 3 + 2] = 0;
      const k = (Math.min(h - 1, (t * h) | 0) * w + Math.min(w - 1, (u * w) | 0)) * 4;
      c1[i * 3] = data[k] / 255; c1[i * 3 + 1] = data[k + 1] / 255; c1[i * 3 + 2] = data[k + 2] / 255;
      rnd[i * 2] = Math.random(); rnd[i * 2 + 1] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(start, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(c0, 3));
    geo.setAttribute('aEnd', new THREE.BufferAttribute(end, 3));
    geo.setAttribute('aEndColor', new THREE.BufferAttribute(c1, 3));
    geo.setAttribute('aRand', new THREE.BufferAttribute(rnd, 2));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 20);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.su, vertexShader: STREAM_VERT, fragmentShader: STREAM_FRAG, vertexColors: true,
      transparent: true, depthWrite: false, depthTest: false,
    });
    this.stream = new THREE.Points(geo, mat);
    this.scene.add(this.stream);
  }

  /** 播放整段动画。onReveal 在粒子拼成照片时触发，onTick(秒, 已生长比例) 每帧触发 */
  play({ stageEl, photoEl, onReveal, onTick, instant = false }) {
    this.stageEl = stageEl;
    this.photoEl = photoEl;
    this.onReveal = onReveal;
    this.onTick = onTick;
    if (this.stream) { this.scene.remove(this.stream); this.stream.geometry.dispose(); this.stream.material.dispose(); this.stream = null; }
    this.fired = false;
    this.revealed = false;
    this.dragRot = 0;
    this.t0 = performance.now() - (instant ? 60000 : 0);
    this.resize();
    if (!this.running) { this.running = true; requestAnimationFrame(this._loop); }
  }

  stop() { this.running = false; }

  _loop(now) {
    if (!this.running) return;
    requestAnimationFrame(this._loop);
    const T = (now - this.t0) / 1000;
    this.time.value = (now / 1000) % 1000;
    this.cu.uFade.value = Math.min(1, T / 1.2);
    const grow = ease((T - T_GROW_START) / T_GROW);
    this.cu.uGrow.value = grow;
    this.group.rotation.y = Math.sin(T * 0.32) * 0.3 * Math.min(1, T / 4) + this.dragRot;

    if (T >= T_STREAM && !this.fired) {
      this.fired = true;
      if (T < T_STREAM + T_STREAM_LEN + 2) this._fireStream(this.photoEl.getBoundingClientRect());
    }
    if (this.stream) {
      const p = (T - T_STREAM) / T_STREAM_LEN;
      this.su.uP.value = Math.min(1, p);
      this.su.uFade.value = p < 1 ? 1 : Math.max(0, 1 - (p - 1) * 2.4);
      if (p > 1.6) { this.scene.remove(this.stream); this.stream.geometry.dispose(); this.stream.material.dispose(); this.stream = null; }
    }
    if (T >= T_STREAM + T_STREAM_LEN * 0.92 && !this.revealed) {
      this.revealed = true;
      this.onReveal?.();
    }
    this.onTick?.(T, grow);
    this.renderer.render(this.scene, this.camera);
  }
}
