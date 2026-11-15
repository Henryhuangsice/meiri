import { CloudView } from './cloud.js';
import { estimateDepth } from './depth.js';
import { decode, readInfo, palette, toBlob, renderChips } from './photo.js';
import * as store from './store.js';
import * as api from './api.js';
import { demoEntries } from './demo.js';
import { createBox } from './blindbox.js';
import { visionAvailable, describePhoto } from './vision.js';
import { autoTags, toneTags } from './tags.js';

const $ = (s) => document.querySelector(s);
const screens = { auth: $('#auth'), home: $('#home'), viewer: $('#viewer'), box: $('#box'), terms: $('#terms') };
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;

export const fmtDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${y}.${m}.${d}`;
};
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// 服务器上的记录用 photoUrl；示例记录是本机生成的 Blob
const blobUrls = new Map();
const urlOf = (entry) => {
  if (entry.photoUrl) return entry.photoUrl;
  if (!blobUrls.has(entry.id)) blobUrls.set(entry.id, URL.createObjectURL(entry.photo));
  return blobUrls.get(entry.id);
};

let user = null; // { username, displayName }
let mine = []; // 我的记录（列表，不含景深）
const full = new Map(); // id -> 含景深的完整记录
let demos = [];
let cloud = null;
let current = null;
let cameFrom = 'home';
let importNote = '';
let cfg = { inviteRequired: false, reportReasons: {} };
let termsReturn = '#/';

// 体验链接可以带上邀请码：https://…/?invite=XXXX
const inviteFromUrl = new URLSearchParams(location.search).get('invite') || '';
if (inviteFromUrl) sessionStorage.setItem('meiri-invite', inviteFromUrl);

function show(name) {
  for (const [k, el] of Object.entries(screens)) el.hidden = k !== name;
  if (name !== 'viewer') cloud?.stop();
}

/** 登录过期或被退出时，回到登录页 */
function onError(err, fallback = '出错了') {
  if (err?.status === 401) {
    user = null;
    mine = [];
    route();
    return;
  }
  console.error(err);
  alert(err?.message || fallback);
}

// ---------- 路由：#/u/用户名 是别人来访的盲盒，其余是自己的首页 ----------
function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

function route() {
  if (location.hash === '#/terms') return show('terms');
  const m = location.hash.match(/^#\/u\/([^/?#]+)/);
  if (m) return openBox(decodeURIComponent(m[1]));
  if (!user) return showAuth();
  show('home');
  renderHome();
}
addEventListener('hashchange', (e) => {
  if (location.hash === '#/terms') termsReturn = new URL(e.oldURL).hash || '#/';
  route();
});
$('#terms-back').addEventListener('click', () => go(termsReturn === '#/terms' ? '#/' : termsReturn));

// ---------- 登录 / 注册 ----------
let authMode = 'login';

function setAuthMode(mode) {
  authMode = mode;
  const reg = mode === 'register';
  $('#tab-login').setAttribute('aria-selected', String(!reg));
  $('#tab-register').setAttribute('aria-selected', String(reg));
  $('#auth-display-field').hidden = !reg;
  $('#auth-invite-field').hidden = !(reg && cfg.inviteRequired);
  $('#auth-agree-field').hidden = !reg;
  if (reg && !$('#auth-invite').value) $('#auth-invite').value = sessionStorage.getItem('meiri-invite') || '';
  $('#auth-submit').textContent = reg ? '注册' : '登录';
  $('#auth-password').autocomplete = reg ? 'new-password' : 'current-password';
  $('#auth-password-label').textContent = reg ? '密码 · 至少 8 位' : '密码';
  $('#auth-username').placeholder = reg ? '3–20 位字母、数字或下划线，注册后不能改' : '';
  $('#auth-status').textContent = '';
}

function showAuth(message = '') {
  show('auth');
  setAuthMode(authMode);
  $('#auth-status').textContent = message;
  $('#auth-username').focus();
}

$('#tab-login').addEventListener('click', () => setAuthMode('login'));
$('#tab-register').addEventListener('click', () => setAuthMode('register'));

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const status = $('#auth-status');
  const username = $('#auth-username').value.trim();
  const password = $('#auth-password').value;
  if (authMode === 'register') {
    if (!USERNAME_RE.test(username)) return void (status.textContent = '用户名需要 3–20 位字母、数字或下划线');
    if (password.length < 8) return void (status.textContent = '密码至少 8 位');
    if (cfg.inviteRequired && !$('#auth-invite').value.trim()) return void (status.textContent = '请填写邀请码');
    if (!$('#auth-agree').checked) return void (status.textContent = '请先阅读并同意用户协议与隐私说明');
  } else if (!username || !password) {
    return void (status.textContent = '请填写用户名和密码');
  }
  const submit = $('#auth-submit');
  submit.disabled = true;
  status.textContent = '';
  try {
    user = authMode === 'register'
      ? await api.register({
        username, password,
        displayName: $('#auth-display').value.trim(),
        invite: $('#auth-invite').value.trim(),
        agree: $('#auth-agree').checked,
      })
      : await api.login(username, password);
    $('#auth-password').value = '';
    await afterLogin();
    const back = sessionStorage.getItem('meiri-return');
    sessionStorage.removeItem('meiri-return');
    if (back) go(back);
    else route();
  } catch (err) {
    status.textContent = err.message;
  } finally {
    submit.disabled = false;
  }
});

async function loadMine() {
  mine = await api.listEntries();
}

/** 登录前存在这台设备上的记录，登录后搬到账号里（设为仅自己可见），搬完从本机删掉 */
async function importLocal() {
  let local = [];
  try { local = await store.all(); } catch { return; }
  if (!local.length) return;
  let moved = 0;
  for (const e of local) {
    try {
      await api.createEntry({ ...e, isPublic: false });
      await store.remove(e.id);
      moved++;
    } catch (err) {
      console.warn('搬运本机记录失败', err);
    }
  }
  if (moved) importNote = `已把这台设备上的 ${moved} 条旧记录存进你的账号，默认仅自己可见。`;
  if (moved < local.length) importNote += ` 还有 ${local.length - moved} 条没搬成功，下次登录会再试。`;
}

async function afterLogin() {
  await importLocal();
  await loadMine();
}

// ---------- 首页 ----------
function tag(text) {
  const t = document.createElement('span');
  t.className = 'tag mono';
  t.textContent = text;
  return t;
}

function renderHome() {
  $('#home-today').textContent = `${user.displayName} · @${user.username} · ${mine.length} 条记录`;
  const list = mine.length ? mine : demos;
  $('#home-lead').textContent = mine.length
    ? (importNote || '点开任意一天，看它重新长出来。')
    : '还没有记录。下面是几条示例，点开看看效果，或者直接记录今天。';
  importNote = '';
  const grid = $('#home-grid');
  grid.replaceChildren();
  for (const e of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tile';
    const img = document.createElement('img');
    img.src = urlOf(e);
    img.alt = '';
    img.loading = 'lazy';
    const cap = document.createElement('span');
    cap.className = 'cap';
    const d = document.createElement('span');
    d.className = 'mono dim';
    d.textContent = fmtDate(e.date);
    const n = document.createElement('span');
    n.textContent = e.note?.split('\n')[0] || '';
    cap.append(d, n);
    b.append(img, cap);
    if (e.likeCount) {
      const l = document.createElement('span');
      l.className = 'likes mono';
      l.textContent = `♥ ${e.likeCount}`;
      l.setAttribute('aria-label', `${e.likeCount} 人喜欢`);
      b.append(l);
    }
    if (e.demo) b.append(tag('示例'));
    else if (e.hidden) b.append(tag('被举报隐藏'));
    else if (!e.isPublic) b.append(tag('仅自己'));
    b.addEventListener('click', () => openViewer(e, 'home'));
    grid.append(b);
  }
}

$('#btn-box').addEventListener('click', () => go(`#/u/${encodeURIComponent(user.username)}`));

$('#btn-share').addEventListener('click', async () => {
  const link = `${location.origin}${location.pathname}#/u/${encodeURIComponent(user.username)}`;
  const btn = $('#btn-share');
  try {
    await navigator.clipboard.writeText(link);
    btn.textContent = '已复制';
    setTimeout(() => { btn.textContent = '复制主页链接'; }, 1600);
  } catch {
    prompt('复制这个链接发给朋友：', link);
  }
});

// ---------- 设置：改昵称、改密码、注销 ----------
const settings = $('#settings');

function resetSettings() {
  for (const f of ['#set-name', '#set-pass', '#set-delete']) $(f).reset();
  for (const s of ['#set-name-status', '#set-pass-status', '#set-delete-status']) {
    $(s).textContent = '';
    $(s).classList.remove('ok');
  }
  $('#set-display').value = user.displayName;
  $('#set-username').textContent = `用户名 @${user.username}（不能修改）`;
  $('#set-pass-user').value = user.username; // 让密码管理器知道这是哪个账号
}

function setStatus(sel, text, ok = false) {
  $(sel).textContent = text;
  $(sel).classList.toggle('ok', ok);
}

/** 提交时锁住按钮，防止连点 */
async function busy(form, fn) {
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  try { await fn(); } finally { btn.disabled = false; }
}

$('#btn-settings').addEventListener('click', () => {
  resetSettings();
  settings.showModal();
});
$('#set-close').addEventListener('click', () => settings.close());

$('#set-name').addEventListener('submit', (e) => {
  e.preventDefault();
  busy(e.target, async () => {
    try {
      user = await api.updateProfile($('#set-display').value.trim());
      setStatus('#set-name-status', '已保存', true);
      renderHome();
    } catch (err) {
      if (err.status === 401) { settings.close(); return onError(err); }
      setStatus('#set-name-status', err.message);
    }
  });
});

$('#set-pass').addEventListener('submit', (e) => {
  e.preventDefault();
  const next = $('#set-next').value;
  if (next.length < 8) return setStatus('#set-pass-status', '新密码至少 8 位');
  busy(e.target, async () => {
    try {
      await api.changePassword($('#set-current').value, next);
      $('#set-pass').reset();
      setStatus('#set-pass-status', '密码已修改', true);
    } catch (err) {
      if (err.status === 401) { settings.close(); return onError(err); }
      setStatus('#set-pass-status', err.message);
    }
  });
});

$('#set-delete').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!confirm(`确定注销 @${user.username}？${mine.length} 条记录和照片都会被删除，无法恢复。`)) return;
  busy(e.target, async () => {
    try {
      await api.deleteAccount($('#set-delete-pass').value);
      settings.close();
      user = null;
      mine = [];
      full.clear();
      go('#/');
    } catch (err) {
      if (err.status === 401) { settings.close(); return onError(err); }
      setStatus('#set-delete-status', err.message);
    }
  });
});

$('#btn-logout').addEventListener('click', async () => {
  try { await api.logout(); } catch { /* 网络不通也照样退出本地状态 */ }
  user = null;
  mine = [];
  full.clear();
  go('#/');
});

// ---------- 3D 查看 ----------
async function openViewer(entry, from) {
  current = entry;
  cameFrom = from;
  if (!entry.depth) {
    try {
      const got = full.get(entry.id) || (await api.getEntry(entry.id));
      full.set(entry.id, got);
      if (current !== entry) return;
      entry = current = got;
    } catch (err) {
      current = null;
      return onError(err, '打不开这条记录');
    }
  }
  const root = screens.viewer;
  root.classList.remove('revealed');
  show('viewer');
  cloud ??= new CloudView($('#gl'));

  const img = $('#v-img');
  img.src = urlOf(entry);
  await img.decode().catch(() => {});
  if (current !== entry) return;

  $('#v-date').textContent = fmtDate(entry.date);
  $('#v-subject').textContent = entry.subject || '';
  $('#hud-date').textContent = fmtDate(entry.date);
  $('#hud-src').textContent = { model: 'DEPTH · NEURAL', heuristic: 'DEPTH · ESTIMATED', demo: 'DEPTH · SAMPLE' }[entry.depth.source] || '';
  const note = $('#v-note');
  note.replaceChildren();
  [...(entry.note || '')].forEach((ch, i) => {
    if (ch === '\n') return note.append(document.createElement('br'));
    const s = document.createElement('span');
    s.textContent = ch;
    s.style.setProperty('--i', i);
    note.append(s);
  });
  renderChips($('#v-info'), entry);
  $('#v-delete').hidden = !entry.mine;
  $('#v-public').hidden = !entry.mine;
  $('#v-report').hidden = entry.mine || entry.demo;
  paintPublic(entry);
  paintLike(entry);

  const total = cloud.setEntry(img, img.naturalWidth, img.naturalHeight, entry.depth);
  playViewer(total);
}

/** 别人的记录显示喜欢按钮；自己的只显示有多少人喜欢；示例记录都不显示 */
function paintLike(entry) {
  const b = $('#v-like');
  const count = $('#v-likes');
  b.hidden = entry.mine || entry.demo;
  count.textContent = entry.mine && entry.likeCount ? `♥ ${entry.likeCount} 人喜欢` : '';
  if (b.hidden) return;
  const n = entry.likeCount || 0;
  b.textContent = `${entry.liked ? '♥ 已喜欢' : '♡ 喜欢'}${n ? ` · ${n}` : ''}`;
  b.setAttribute('aria-pressed', String(Boolean(entry.liked)));
}

$('#v-like').addEventListener('click', async () => {
  const entry = current;
  if (!entry || entry.mine || entry.demo) return;
  if (!user) return needLogin('登录后就能点喜欢');
  const btn = $('#v-like');
  btn.disabled = true;
  try {
    const r = await api.like(entry.id, !entry.liked);
    entry.liked = r.liked;
    entry.likeCount = r.likeCount;
    paintLike(entry);
  } catch (err) {
    onError(err, '没能点上喜欢');
  } finally {
    btn.disabled = false;
  }
});

function paintPublic(entry) {
  const b = $('#v-public');
  b.textContent = entry.hidden ? '被举报，已隐藏' : entry.isPublic ? '在盲盒里' : '仅自己可见';
  b.setAttribute('aria-pressed', String(Boolean(entry.isPublic)));
  b.title = entry.isPublic ? '点一下，从盲盒里拿出来' : '点一下，放进盲盒';
}

function playViewer(total = cloud.count) {
  const root = screens.viewer;
  root.classList.remove('revealed');
  const tc = $('#hud-tc'), pts = $('#hud-points');
  let lastSec = -1;
  // 等两帧，让照片区域完成布局后再取位置
  requestAnimationFrame(() => requestAnimationFrame(() => {
    cloud.play({
      stageEl: $('#v-stage'),
      photoEl: $('#v-img'),
      instant: reducedMotion,
      onReveal: () => root.classList.add('revealed'),
      onTick: (T, grow) => {
        const s = Math.min(5999, Math.floor(T));
        if (s !== lastSec) {
          lastSec = s;
          tc.textContent = `TC 00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
        }
        pts.textContent = Math.round(total * (0.14 + 0.86 * grow)).toLocaleString('en-US');
      },
    });
  }));
}

$('#v-back').addEventListener('click', () => {
  current = null;
  if (cameFrom === 'box') show('box');
  else route();
});
$('#v-replay').addEventListener('click', () => playViewer());

/** 访客要先登录才能点喜欢、举报；登录后回到原来的盲盒 */
function needLogin(message) {
  sessionStorage.setItem('meiri-return', location.hash);
  cloud?.stop();
  showAuth(message);
}

// ---------- 举报 ----------
const reportDlg = $('#report');
$('#v-report').addEventListener('click', () => {
  const entry = current;
  if (!entry || entry.mine || entry.demo) return;
  if (!user) return needLogin('登录后才能举报');
  const box = $('#report-reasons');
  box.replaceChildren();
  for (const [value, text] of Object.entries(cfg.reportReasons)) {
    const l = document.createElement('label');
    const r = document.createElement('input');
    r.type = 'radio';
    r.name = 'reason';
    r.value = value;
    const t = document.createElement('span');
    t.textContent = text;
    l.append(r, t);
    box.append(l);
  }
  $('#report-status').textContent = '';
  $('#report-status').classList.remove('ok');
  $('#report-submit').disabled = false;
  $('#report-submit').hidden = false;
  $('#report-cancel').textContent = '取消';
  reportDlg.showModal();
});
$('#report-cancel').addEventListener('click', () => reportDlg.close());
$('#report-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const reason = new FormData(e.target).get('reason');
  if (!reason) return setStatus('#report-status', '请选择一个原因');
  const btn = $('#report-submit');
  btn.disabled = true;
  try {
    await api.report(current.id, reason);
    setStatus('#report-status', '已收到，谢谢你的反馈', true);
    btn.hidden = true;
    $('#report-cancel').textContent = '关闭';
  } catch (err) {
    if (err.status === 401) { reportDlg.close(); return onError(err); }
    setStatus('#report-status', err.message);
    btn.disabled = false;
  }
});

$('#v-public').addEventListener('click', async () => {
  const entry = current;
  if (!entry?.mine) return;
  const btn = $('#v-public');
  btn.disabled = true;
  try {
    const updated = await api.setPublic(entry.id, !entry.isPublic);
    entry.isPublic = updated.isPublic;
    const row = mine.find((e) => e.id === entry.id);
    if (row) row.isPublic = updated.isPublic;
    paintPublic(entry);
  } catch (err) {
    onError(err, '没能修改');
  } finally {
    btn.disabled = false;
  }
});

$('#v-delete').addEventListener('click', async () => {
  const entry = current;
  if (!entry?.mine) return;
  if (!confirm('删除这条记录？照片和文字都会从服务器上删掉，无法恢复。')) return;
  try {
    await api.deleteEntry(entry.id);
    mine = mine.filter((e) => e.id !== entry.id);
    full.delete(entry.id);
    current = null;
    go('#/');
  } catch (err) {
    onError(err, '删除失败');
  }
});
addEventListener('resize', () => { if (!screens.viewer.hidden) cloud?.resize(); });

// ---------- 新建 ----------
const dlg = $('#create');
let draft = null;

$('#btn-new').addEventListener('click', () => {
  draft = null;
  $('#create-form').reset();
  $('#create-preview').hidden = true;
  $('#drop-hint').hidden = false;
  $('#create-info').replaceChildren();
  resetVision();
  renderTags();
  $('#create-status').textContent = '';
  $('#create-date').value = todayISO();
  $('#create-submit').disabled = true;
  dlg.showModal();
});
$('#create-cancel').addEventListener('click', () => dlg.close());

$('#file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const status = $('#create-status');
  status.textContent = '读取照片…';
  try {
    const [{ canvas, size }, info] = await Promise.all([decode(file), readInfo(file)]);
    draft = { canvas, size, info, palette: palette(canvas), tone: toneTags(canvas), removed: new Set(), custom: [] };
    const prev = $('#create-preview');
    prev.src = canvas.toDataURL('image/jpeg', 0.7);
    prev.hidden = false;
    $('#drop-hint').hidden = true;
    renderChips($('#create-info'), draft);
    resetVision();
    $('#vision').hidden = !canDescribe; // 没配密钥时整块不显示
    if (info.takenAt) {
      const d = new Date(info.takenAt);
      $('#create-date').value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    renderTags();
    status.textContent = '';
    $('#create-submit').disabled = false;
  } catch (err) {
    draft = null;
    status.textContent = err.message || '读取失败';
    $('#create-submit').disabled = true;
  }
});

$('#create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!draft) return;
  const submit = $('#create-submit');
  const status = $('#create-status');
  submit.disabled = true;
  try {
    const depth = await estimateDepth(draft.canvas, (msg) => { status.textContent = msg; });
    status.textContent = '上传…';
    const entry = await api.createEntry({
      date: $('#create-date').value || todayISO(),
      note: $('#create-note').value.trim(),
      photo: await toBlob(draft.canvas),
      depth, info: draft.info, palette: draft.palette, size: draft.size,
      subject: $('#create-subject').value.trim(),
      tags: currentTags(),
      isPublic: $('#create-public').checked,
    });
    full.set(entry.id, entry);
    await loadMine();
    dlg.close();
    openViewer(entry, 'home');
  } catch (err) {
    if (err?.status === 401) { dlg.close(); return onError(err); }
    console.error(err);
    status.textContent = `保存失败：${err.message || err}`;
    submit.disabled = false;
  }
});

// ---------- 标签：自动生成的可以点掉，也可以自己加 ----------
const draftAuto = () => (draft ? autoTags({ date: $('#create-date').value, info: draft.info, tone: draft.tone }) : []);
const currentTags = () => [...new Set([...draftAuto().filter((t) => !draft.removed.has(t)), ...draft.custom])];

function renderTags() {
  const box = $('#create-tags');
  box.replaceChildren();
  if (!draft) return;
  const auto = draftAuto();
  for (const t of auto) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = `# ${t}`;
    b.setAttribute('aria-pressed', String(!draft.removed.has(t)));
    b.addEventListener('click', () => { draft.removed.has(t) ? draft.removed.delete(t) : draft.removed.add(t); renderTags(); });
    box.append(b);
  }
  for (const t of draft.custom) {
    if (auto.includes(t)) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = `# ${t} ×`;
    b.setAttribute('aria-label', `移除标签 ${t}`);
    b.addEventListener('click', () => { draft.custom = draft.custom.filter((x) => x !== t); renderTags(); });
    box.append(b);
  }
}

$('#create-date').addEventListener('change', renderTags);
$('#create-tag-input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault(); // 回车是加标签，不是提交表单
  const t = e.target.value.trim().replace(/^#\s*/, '');
  if (!draft || !t) return;
  if (!draft.custom.includes(t)) draft.custom.push(t);
  draft.removed.delete(t);
  e.target.value = '';
  renderTags();
});

// ---------- 识别照片内容（用户主动点击才会把照片发出去） ----------
let canDescribe = false;

function resetVision() {
  $('#vision').hidden = true;
  $('#vision-btn').hidden = !canDescribe;
  $('#vision-btn').disabled = false;
  $('#vision-btn').textContent = '识别照片内容';
  $('#vision-hint').textContent = canDescribe ? '照片会发送给 Anthropic 进行识别' : '';
  $('#vision-scene').hidden = true;
  $('#vision-use').hidden = true;
}

$('#vision-btn').addEventListener('click', async () => {
  if (!draft) return;
  const target = draft;
  const btn = $('#vision-btn');
  btn.disabled = true;
  btn.textContent = '识别中…';
  try {
    const vision = await describePhoto(target.canvas);
    if (draft !== target) return;
    draft.vision = vision;
    if (!$('#create-subject').value.trim()) $('#create-subject').value = vision.subject;
    for (const t of vision.tags) if (!draft.custom.includes(t)) draft.custom.push(t);
    renderTags();
    $('#vision-scene').textContent = `${vision.subject} — ${vision.scene}`;
    $('#vision-scene').hidden = false;
    $('#vision-use').hidden = !vision.caption;
    $('#vision-hint').textContent = '';
    btn.textContent = '重新识别';
  } catch (err) {
    if (draft !== target) return;
    $('#vision-hint').textContent = err.message || '识别失败';
    btn.textContent = '识别照片内容';
  } finally {
    btn.disabled = false;
  }
});
$('#vision-use').addEventListener('click', () => {
  if (draft?.vision?.caption) $('#create-note').value = draft.vision.caption;
});

// ---------- 盲盒：别人访问你的主页时看到的就是这里 ----------
const box = createBox({ root: screens.box, urlOf, fmtDate, onOpen: (entry) => openViewer(entry, 'box') });
const drawers = new Map(); // 用户名 -> 抽卡函数（同一个人的盲盒保持同一个，记住开过哪些）

function serverDraw(username) {
  const key = username.toLowerCase();
  if (!drawers.has(key)) {
    const state = { seen: [], last: null };
    drawers.set(key, async () => {
      const r = await api.draw(username, state.seen, state.last);
      if (!r.entry) return null;
      if (r.reset) state.seen = [];
      state.seen.push(r.entry.id);
      state.last = r.entry.id;
      full.set(r.entry.id, r.entry);
      return r;
    });
  }
  return drawers.get(key);
}

// 自己还没有公开记录时，用示例预览盲盒的样子
let demoQueue = [];
let demoLast = null;
async function demoDraw() {
  if (!demoQueue.length) {
    demoQueue = [...demos].sort(() => Math.random() - 0.5);
    if (demoQueue.length > 1 && demoQueue[0] === demoLast) demoQueue.push(demoQueue.shift());
  }
  demoLast = demoQueue.shift();
  return { entry: demoLast, remaining: demoQueue.length };
}

async function openBox(username) {
  show('box');
  $('#box-back').textContent = user ? '← 我的每日' : '登录 / 注册';
  $('#box-title').textContent = '';
  let prof;
  try {
    prof = await api.profile(username);
  } catch (err) {
    const msg = err.status === 404 ? '没有找到这个人' : err.message;
    box.show({ draw: async () => { throw new Error(msg); } });
    return;
  }
  if (prof.isMe) {
    $('#box-title').textContent = prof.total ? '访客视角 · 预览' : '访客视角 · 示例预览';
    box.show({ draw: prof.total ? serverDraw(prof.user.username) : demoDraw });
  } else {
    $('#box-title').textContent = `${prof.user.displayName} 的每日`;
    box.show({ draw: serverDraw(prof.user.username), empty: `${prof.user.displayName} 还没有放进盲盒的记录` });
  }
}

$('#box-back').addEventListener('click', () => go('#/'));

// ---------- 启动 ----------
(async () => {
  try {
    user = await api.me();
    if (user) await afterLogin();
  } catch (err) {
    console.warn('读取登录状态失败', err);
  }
  try {
    cfg = await api.config();
    document.querySelector('[data-limit="daily"]').textContent = cfg.dailyUploads;
    document.querySelector('[data-limit="max"]').textContent = cfg.maxEntries;
  } catch (err) {
    console.warn('读取配置失败', err);
  }
  if (inviteFromUrl && !user) authMode = 'register'; // 带邀请码打开的，多半是新用户
  canDescribe = await visionAvailable();
  demos = await demoEntries();
  route();
})();
