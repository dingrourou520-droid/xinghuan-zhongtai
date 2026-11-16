// 更新下载页：把 deploy/site/nexus 下的页面文件推到服务器（不用登录服务器）
// 用法：node deploy/push-site.js
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), API = 'http://8.134.60.49:8787', DIR = path.join(__dirname, 'site/nexus');
const token = process.env.RELEASE_TOKEN
  || ((fs.readFileSync(path.join(ROOT, 'server/.env'), 'utf8').match(/^RELEASE_TOKEN=(.+)$/m) || [])[1] || '').trim();
if (!token) throw new Error('没有 RELEASE_TOKEN（环境变量或 server/.env）');

(async () => {
  for (const file of ['index.html', 'nexus.css', 'nexus.js']) {
    const r = await fetch(`${API}/api/site-release?file=${file}`, {method: 'PUT', headers: {'X-Release-Token': token}, body: fs.readFileSync(path.join(DIR, file))});
    const j = await r.json().catch(() => ({error: 'HTTP ' + r.status}));
    if (!r.ok) { console.error(`${file} 上传失败：${j.error || JSON.stringify(j)}${r.status === 404 ? '（服务器还是旧版，先 node deploy/push-server.js）' : ''}`); process.exit(1); }
    console.log(`${file} 已更新（${j.size} 字节）`);
  }
})().catch(e => { console.error('上传失败：' + e.message); process.exit(1); });
