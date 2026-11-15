// 管理员命令行：处理举报、隐藏或删除记录。在服务器上运行：
//   npm run admin -- reports           列出被举报的记录
//   npm run admin -- hide <记录id>      隐藏（别人看不到，主人还能看到）
//   npm run admin -- unhide <记录id>    取消隐藏，并清空它的举报
//   npm run admin -- delete <记录id>    彻底删除这条记录和照片
//   npm run admin -- users             列出所有用户
import fs from 'node:fs';
import { db, photoPath } from '../server/db.js';

const [cmd, arg] = process.argv.slice(2);
const fmt = (t) => new Date(t).toLocaleString('zh-CN', { hour12: false });

function entry(id) {
  const row = db.prepare('SELECT e.id, e.date, e.note, e.hidden, u.username FROM entries e JOIN users u ON u.id = e.user_id WHERE e.id = ?').get(id || '');
  if (!row) { console.error(`没有这条记录：${id}`); process.exit(1); }
  return row;
}

switch (cmd) {
  case 'reports': {
    const rows = db.prepare(`
      SELECT e.id, e.date, e.note, e.hidden, u.username, COUNT(*) AS n, GROUP_CONCAT(r.reason) AS reasons, MAX(r.created_at) AS last
      FROM reports r JOIN entries e ON e.id = r.entry_id JOIN users u ON u.id = e.user_id
      GROUP BY e.id ORDER BY last DESC`).all();
    if (!rows.length) console.log('没有举报');
    for (const r of rows) {
      console.log(`${r.id}  @${r.username}  ${r.date}  举报 ${r.n} 次（${r.reasons}）${r.hidden ? '  [已隐藏]' : ''}  最近 ${fmt(r.last)}`);
      if (r.note) console.log(`    “${r.note.slice(0, 60)}”`);
      console.log(`    照片：data/photos/${r.id}.jpg`);
    }
    break;
  }
  case 'hide':
    entry(arg);
    db.prepare('UPDATE entries SET hidden = 1 WHERE id = ?').run(arg);
    console.log('已隐藏');
    break;
  case 'unhide':
    entry(arg);
    db.prepare('UPDATE entries SET hidden = 0 WHERE id = ?').run(arg);
    db.prepare('DELETE FROM reports WHERE entry_id = ?').run(arg);
    console.log('已恢复，举报已清空');
    break;
  case 'delete': {
    const e = entry(arg);
    db.prepare('DELETE FROM entries WHERE id = ?').run(arg);
    fs.rmSync(photoPath(arg), { force: true });
    console.log(`已删除 @${e.username} ${e.date} 的记录`);
    break;
  }
  case 'users':
    for (const u of db.prepare(`
      SELECT u.username, u.display_name, u.created_at, COUNT(e.id) AS n
      FROM users u LEFT JOIN entries e ON e.user_id = u.id GROUP BY u.id ORDER BY u.created_at`).all()) {
      console.log(`@${u.username}  ${u.display_name}  ${u.n} 条  注册于 ${fmt(u.created_at)}`);
    }
    break;
  default:
    console.log('用法：npm run admin -- reports | hide <id> | unhide <id> | delete <id> | users');
}
