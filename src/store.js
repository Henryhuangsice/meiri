// 本机存储（IndexedDB）。现在记录都存在服务器上；这里只用来把登录前存在本机的旧记录搬上去。
const DB = 'meiri';
const STORE = 'entries';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); res(req?.result); };
    t.onerror = t.onabort = () => { db.close(); rej(t.error); };
  });
}

export const all = async () => ((await tx('readonly', (s) => s.getAll())) || []).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt));
export const put = (entry) => tx('readwrite', (s) => s.put(entry));
export const remove = (id) => tx('readwrite', (s) => s.delete(id));
