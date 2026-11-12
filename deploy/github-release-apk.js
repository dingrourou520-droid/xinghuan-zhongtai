// 在 GitHub Actions 里跑：打好的 APK 自动发布到 App 更新通道
// 只有当 app/package.json 里的版本号大于线上版本时才发布（同一版本重复构建不重发）
// 依赖环境变量 RELEASE_TOKEN（GitHub Actions Secret）
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), API = 'http://8.134.60.49:8787';
const token = process.env.RELEASE_TOKEN;
const apkPath = path.join(ROOT, 'app/android/app/build/outputs/apk/debug/app-debug.apk');

const ver = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/package.json'), 'utf8')).version;
const [maj, min, pat] = ver.split('.').map(Number);
const code = maj * 10000 + min * 100 + pat;
const notes = (process.env.RELEASE_NOTES || '').split('\n').filter(Boolean).slice(0, 5).join('\n')
  || ('v' + ver + ' 更新');

(async () => {
  if (!token) throw new Error('缺少环境变量 RELEASE_TOKEN');
  if (!fs.existsSync(apkPath)) throw new Error('没找到打好的 APK：' + apkPath);
  /* 线上已是同版本或更新：跳过，避免重发 */
  try {
    const v = await (await fetch(API + '/api/version')).json();
    if (v.code >= code) { console.log(`线上 v${v.version} (code ${v.code}) ≥ 本次 v${ver} (code ${code})，跳过发布`); return; }
  } catch (e) { console.warn('读取线上版本失败（继续发布）：' + e.message); }
  const buf = fs.readFileSync(apkPath);
  const q = new URLSearchParams({version: ver, code: String(code), notes});
  const r = await fetch(API + '/api/release?' + q, {method: 'PUT',
    headers: {'X-Release-Token': token, 'Content-Type': 'application/vnd.android.package-archive'}, body: buf});
  const j = await r.json().catch(() => ({error: 'HTTP ' + r.status}));
  if (!r.ok) throw new Error(j.error || JSON.stringify(j));
  console.log(`✓ 已发布 v${j.version} (code ${j.code}) 到 App 更新通道，sha256 ${(j.sha256 || '').slice(0, 12)}`);
})().catch(e => { console.error('发布失败：' + e.message); process.exit(1); });
