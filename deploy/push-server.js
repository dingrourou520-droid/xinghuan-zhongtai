// 更新云端解析服务：把 server/server.js 推到服务器（不用登录服务器）。服务器做语法检查、备份旧版、自动重启
// 用法：node deploy/push-server.js
//   本地跑：从 server/.env 读 RELEASE_TOKEN
//   CI 跑：从环境变量 RELEASE_TOKEN 读（GitHub Actions Secret）
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..'), API = 'http://8.134.60.49:8787';
const code = fs.readFileSync(path.join(ROOT, 'server/server.js'));
const token = process.env.RELEASE_TOKEN
  || ((fs.readFileSync(path.join(ROOT, 'server/.env'), 'utf8').match(/^RELEASE_TOKEN=(.+)$/m) || [])[1] || '').trim();
if (!token) throw new Error('没有 RELEASE_TOKEN（环境变量或 server/.env）');
const want = crypto.createHash('sha256').update(code).digest('hex').slice(0, 12);

(async () => {
  const r = await fetch(API + '/api/server-release', {method: 'PUT', headers: {'X-Release-Token': token, 'Content-Type': 'application/javascript'}, body: code});
  const j = await r.json().catch(() => ({error: 'HTTP ' + r.status}));
  if (!r.ok) { console.error('上传失败：' + (j.error || JSON.stringify(j)) + (r.status === 404 ? '（服务器上还是旧版服务，需要先用部署包装一次）' : '')); process.exit(1); }
  console.log(`已上传 ${j.size} 字节，等服务重启…`);
  for (let i = 0; i < 20; i++) {                         // systemd 3 秒后拉起
    await new Promise(ok => setTimeout(ok, 1000));
    try { const h = await (await fetch(API + '/api/health')).json(); if (h.rev === want) { console.log(`云端已是新版本（rev ${want}）`); return; } } catch (e) {}
  }
  console.error('20 秒内没看到新版本上线，请检查服务器日志：journalctl -u nexus-ring -n 50'); process.exit(1);
})().catch(e => { console.error('上传失败：' + e.message); process.exit(1); });
