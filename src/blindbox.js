// 盲盒：别人来访时看不到完整列表，只能撕开一包，每包开出一段记录。

export function createBox({ root, urlOf, fmtDate, onOpen }) {
  const pack = root.querySelector('#pack');
  const cards = root.querySelector('#cards');
  const hint = root.querySelector('#box-hint');
  const again = root.querySelector('#box-again');
  const fx = root.querySelector('#box-fx');
  const dots = root.querySelector('#pack-dots');
  const countEl = root.querySelector('#pack-count');
  const ctx = fx.getContext('2d');
  let draw = null, hand = [], opened = false, loading = false, parts = [], raf = 0, emptyText = '';

  /** 先抽好下一张（并预载照片），再把卡包摆出来 */
  async function reset() {
    opened = false;
    loading = true;
    hand = [];
    cards.replaceChildren();
    again.hidden = true;
    hint.style.opacity = 1;
    hint.textContent = '正在准备卡包…';
    const myDraw = draw;
    let result = null;
    try {
      result = await myDraw();
    } catch (e) {
      if (myDraw !== draw) return;
      loading = false;
      hint.textContent = e.message || '卡包没能准备好，返回再试一次';
      return;
    }
    if (myDraw !== draw) return; // 期间换了别人的盲盒
    loading = false;
    if (result?.entry) {
      hand = [result.entry];
      const img = new Image();
      img.src = urlOf(result.entry);
    }
    paint(result);
  }

  function paint(result) {
    pack.classList.remove('open', 'rtl');
    pack.style.setProperty('--p', 0);
    const pal = hand.flatMap((e) => e.palette || []);
    // 卡包颜色取这一包里最鲜艳的那个主色
    const vivid = (c) => { const [r, g, b] = c.match(/\d+/g).map(Number); return Math.max(r, g, b) - Math.min(r, g, b); };
    pack.style.setProperty('--c1', [...pal].sort((a, b) => vivid(b) - vivid(a))[0] || '#3a2f5c');
    pack.style.setProperty('--c2', '#14121f');
    countEl.textContent = result?.entry ? `1 段记忆 · 还有 ${result.remaining} 段没开` : '';
    dots.replaceChildren();
    for (let i = 0; i < 46; i++) {
      const d = document.createElement('i');
      const s = 2 + Math.random() * 5;
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 42;
      Object.assign(d.style, {
        width: `${s}px`, height: `${s}px`, left: `${50 + Math.cos(a) * r}%`, top: `${50 + Math.sin(a) * r * 0.9}%`,
        background: pal[(Math.random() * pal.length) | 0] || '#b7a4ff', opacity: 0.5 + Math.random() * 0.5,
      });
      dots.append(d);
    }
    hint.style.opacity = 1;
    hint.textContent = hand.length ? '沿封口划开，或轻点卡包' : emptyText;
    pack.hidden = !hand.length;
  }

  // ---- 撕开 ----
  let drag = null;
  pack.addEventListener('pointerdown', (e) => {
    if (opened || loading || !hand.length) return;
    pack.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, moved: 0 };
  });
  pack.addEventListener('pointermove', (e) => {
    if (!drag || opened) return;
    const dx = e.clientX - drag.x;
    drag.moved = Math.max(drag.moved, Math.abs(dx));
    pack.classList.toggle('rtl', dx < 0);
    const p = Math.min(1, Math.abs(dx) / (pack.offsetWidth * 0.85));
    pack.style.setProperty('--p', p);
    if (p >= 1) { drag = null; open(); }
  });
  const release = () => {
    if (!drag || opened) return;
    const tapped = drag.moved < 6;
    const p = parseFloat(pack.style.getPropertyValue('--p')) || 0;
    drag = null;
    if (tapped || p > 0.55) autoTear(p);
    else pack.style.setProperty('--p', 0);
  };
  pack.addEventListener('pointerup', release);
  pack.addEventListener('pointercancel', release);
  pack.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !opened && !loading && hand.length) { e.preventDefault(); autoTear(0); }
  });

  function autoTear(from) {
    if (opened) return;
    opened = true;
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, from + (now - t0) / 450);
      pack.style.setProperty('--p', p);
      if (p < 1) requestAnimationFrame(step);
      else { opened = false; open(); }
    };
    requestAnimationFrame(step);
  }

  function open() {
    if (opened) return;
    opened = true;
    hint.style.opacity = 0;
    const pr = pack.getBoundingClientRect();
    const ox = pr.left + pr.width / 2, oy = pr.top + pr.height * 0.14;
    burst(ox, oy, hand.flatMap((e) => e.palette || []));
    pack.classList.add('open');

    hand.forEach((entry, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'card';
      b.style.setProperty('--i', i);
      b.style.setProperty('--tilt', `${(Math.random() - 0.5) * 3}deg`);
      b.style.setProperty('--fr', `${(Math.random() - 0.5) * 60}deg`);
      b.setAttribute('aria-label', `${fmtDate(entry.date)} 的记录`);
      const inner = document.createElement('span');
      inner.className = 'card-in';
      const img = document.createElement('img');
      img.src = urlOf(entry);
      img.alt = '';
      img.draggable = false;
      const meta = document.createElement('span');
      meta.className = 'meta';
      const date = document.createElement('span');
      date.className = 'mono';
      date.textContent = entry.subject ? `${fmtDate(entry.date)} · ${entry.subject}` : fmtDate(entry.date);
      const line = document.createElement('span');
      line.className = 'line';
      line.textContent = entry.note || '（没有写下什么）';
      meta.append(date, line);
      const sheen = document.createElement('span');
      sheen.className = 'sheen';
      inner.append(img, meta, sheen);
      b.append(inner);
      b.addEventListener('pointermove', (e) => {
        const r = b.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
        inner.style.setProperty('--ry', `${(x - 0.5) * 22}deg`);
        inner.style.setProperty('--rx', `${(0.5 - y) * 18}deg`);
        inner.style.setProperty('--mx', `${x * 100}%`);
        inner.style.setProperty('--my', `${y * 100}%`);
      });
      b.addEventListener('pointerleave', () => { inner.style.setProperty('--ry', '0deg'); inner.style.setProperty('--rx', '0deg'); });
      b.addEventListener('click', () => onOpen(entry));
      cards.append(b);
    });
    // 每张卡从卡包开口处飞到自己的位置
    for (const b of cards.children) {
      const r = b.getBoundingClientRect();
      b.style.setProperty('--fx', `${ox - (r.left + r.width / 2)}px`);
      b.style.setProperty('--fy', `${oy - (r.top + r.height / 2)}px`);
    }
    setTimeout(() => {
      if (!opened) return;
      again.hidden = false;
      hint.textContent = '点开卡片，看它重新长出来';
      hint.style.opacity = 1;
    }, 1400);
  }

  // ---- 粒子 ----
  function burst(x, y, colors) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    fx.width = fx.clientWidth * dpr; fx.height = fx.clientHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const pal = colors.length ? colors : ['#b7a4ff', '#f2e08c', '#ece7df'];
    parts = Array.from({ length: 420 }, () => {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2, v = 4 + Math.random() * 15;
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, s: 1 + Math.random() * 2.6, c: pal[(Math.random() * pal.length) | 0], life: 1, k: 0.006 + Math.random() * 0.01 };
    });
    cancelAnimationFrame(raf);
    const step = () => {
      ctx.clearRect(0, 0, fx.clientWidth, fx.clientHeight);
      parts = parts.filter((p) => p.life > 0);
      for (const p of parts) {
        p.vx *= 0.975; p.vy = p.vy * 0.975 + 0.13;
        p.x += p.vx; p.y += p.vy; p.life -= p.k;
        ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 1.5));
        ctx.fillStyle = p.c;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.s, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (parts.length) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  again.addEventListener('click', reset);

  return {
    /** 进入盲盒页；keep 为 true 时保留已经拆开的那一包（从查看页返回） */
    /** draw: 异步返回 { entry, remaining } 或 null；keep 为 true 时保留已经开出来的那张（从查看页返回） */
    show({ draw: nextDraw, empty = '这里还没有记录', keep = false }) {
      emptyText = empty;
      if (keep && draw === nextDraw && opened) return;
      draw = nextDraw;
      reset();
    },
  };
}
