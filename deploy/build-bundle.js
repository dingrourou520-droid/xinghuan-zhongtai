// 组装部署包 deploy/bundle/：解析服务 + 下载页（含实时星环、字体、three.js）+ APK + 首页入口片段
// 用法：node deploy/build-bundle.js [APK 路径]
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), OUT = path.join(__dirname, 'bundle'), NX = path.join(OUT, 'site', 'nexus');
const apk = process.argv[2] || 'D:/dev/nexus-build/android/app/build/outputs/apk/debug/app-debug.apk';
// 本机 Node 22 的 fs.cpSync 目录→目录会无提示崩溃（文件→文件正常），改用手写递归复制
const cp = (a, b) => {
  if (fs.statSync(a).isDirectory()) {
    fs.mkdirSync(b, {recursive: true});
    for (const e of fs.readdirSync(a)) cp(path.join(a, e), path.join(b, e));
  } else {
    fs.mkdirSync(path.dirname(b), {recursive: true});
    fs.copyFileSync(a, b);
  }
};

let prevNotes = '';                                     // release.js 写进来的更新说明，重建部署包时保留
try { prevNotes = JSON.parse(fs.readFileSync(path.join(NX, 'version.json'), 'utf8')).notes || ''; } catch (e) {}
fs.rmSync(OUT, {recursive: true, force: true});
cp(path.join(__dirname, 'install.sh'), path.join(OUT, 'install.sh'));
cp(path.join(__dirname, 'entry.html'), path.join(OUT, 'entry.html'));
cp(path.join(ROOT, 'server', 'server.js'), path.join(OUT, 'server', 'server.js'));
cp(path.join(ROOT, 'server', '.env'), path.join(OUT, 'server', '.env'));
cp(path.join(__dirname, 'site', 'nexus'), NX);
cp(path.join(ROOT, 'app', 'www', 'lib'), path.join(NX, 'lib'));
cp(path.join(ROOT, 'app', 'www', 'fonts'), path.join(NX, 'fonts'));
cp(path.join(ROOT, 'app', 'www', 'ring3d.js'), path.join(NX, 'ring3d.js'));
if (fs.existsSync(apk)) {
  cp(apk, path.join(NX, 'nexus-ring.apk'));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'package.json'), 'utf8')), d = new Date();
  const [a, b, c] = pkg.version.split('.').map(Number), buf = fs.readFileSync(apk);
  // 字段与云端 /api/release 生成的一致：code 给 App 比新旧，sha256 给 App 校验下载完整
  fs.writeFileSync(path.join(NX, 'version.json'), JSON.stringify({version: pkg.version, code: a * 10000 + b * 100 + c, size: buf.length,
    sha256: require('crypto').createHash('sha256').update(buf).digest('hex'),
    date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, notes: prevNotes, url: 'nexus-ring.apk'}));
  console.log('APK  ', (fs.statSync(apk).size / 1048576).toFixed(1), 'MB');
} else console.warn('没找到 APK：', apk, '（下载页按钮会 404）');
// install.sh 必须是 LF 换行，否则 bash 会报错
const sh = path.join(OUT, 'install.sh'); fs.writeFileSync(sh, fs.readFileSync(sh, 'utf8').replace(/\r\n/g, '\n'));
console.log('部署包已生成：', OUT);
