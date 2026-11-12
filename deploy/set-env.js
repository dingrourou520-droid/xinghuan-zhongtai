// 远程更新服务器 .env 里的白名单键（AMAP_KEY / AMAP_SECRET），改完自动重启生效
// 用法：node deploy/set-env.js AMAP_KEY=你的Key AMAP_SECRET=你的私钥
//   本地跑：从 server/.env 读 RELEASE_TOKEN；CI 跑：从环境变量读
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), API = 'http://8.134.60.49:8787';
const token = process.env.RELEASE_TOKEN
  || ((fs.readFileSync(path.join(ROOT, 'server/.env'), 'utf8').match(/^RELEASE_TOKEN=(.+)$/m) || [])[1] || '').trim();
if (!token) throw new Error('没有 RELEASE_TOKEN（环境变量或 server/.env）');
const body = {};
for (const a of process.argv.slice(2)) {
  const m = a.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) body[m[1]] = m[2];
}
if (!Object.keys(body).length) throw new Error('用法：node deploy/set-env.js AMAP_KEY=xxx [AMAP_SECRET=yyy]');

(async () => {
  const r = await fetch(API + '/api/env-release', {method: 'PUT', headers: {'X-Release-Token': token, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  const j = await r.json().catch(() => ({error: 'HTTP ' + r.status}));
  if (!r.ok) { console.error('更新失败：' + (j.error || JSON.stringify(j))); process.exit(1); }
  console.log(`已更新 ${j.updated.join('、')}，等服务重启…`);
  for (let i = 0; i < 20; i++) {
    await new Promise(ok => setTimeout(ok, 1000));
    try { const h = await (await fetch(API + '/api/health')).json(); if (h.ok) { console.log('服务已重启，配置生效'); return; } } catch (e) {}
  }
  console.error('20 秒内服务没起来，请检查服务器日志：journalctl -u nexus-ring -n 50'); process.exit(1);
})().catch(e => { console.error('更新失败：' + e.message); process.exit(1); });
